// BM Free Music 安装包：纯用户级安装（%LocalAppData%\BMFreeMusic），不写 ProgramData，不需要管理员权限。
// 之所以不用 Squirrel：它的交互式安装会尝试写 C:\ProgramData 并在无提权时失败，
// 而且它生成的快捷方式固定指向 Electron 本体，无法在本机 Chromium 沙箱不可用时补参数。
using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Text;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;

sealed class BoundedStream : Stream
{
    readonly Stream inner;
    long remaining;
    public BoundedStream(Stream inner, long length) { this.inner = inner; this.remaining = length; }
    public long Remaining { get { return remaining; } }
    public override bool CanRead { get { return true; } }
    public override bool CanSeek { get { return false; } }
    public override bool CanWrite { get { return false; } }
    public override long Length { get { throw new NotSupportedException(); } }
    public override long Position { get { throw new NotSupportedException(); } set { throw new NotSupportedException(); } }
    public override void Flush() { }
    public override long Seek(long offset, SeekOrigin origin) { throw new NotSupportedException(); }
    public override void SetLength(long value) { throw new NotSupportedException(); }
    public override void Write(byte[] buffer, int offset, int count) { throw new NotSupportedException(); }
    public override int Read(byte[] buffer, int offset, int count)
    {
        if (remaining <= 0) return 0;
        int want = (int)Math.Min((long)count, remaining);
        int got = inner.Read(buffer, offset, want);
        remaining -= got;
        return got;
    }
}

sealed class SetupForm : Form
{
    const string AppDisplayName = "BM Free Music";
    const string Version = "0.1.0-preview.3";
    static readonly byte[] Magic = Encoding.ASCII.GetBytes("BMFMPAY1");

    readonly Label titleLabel = new Label();
    readonly Label statusLabel = new Label();
    readonly ProgressBar bar = new ProgressBar();
    readonly bool silent;
    readonly string forcedDir;
    bool finished;
    readonly bool askUser;
    readonly Label dirLabel = new Label();
    readonly TextBox dirBox = new TextBox();
    readonly Button browseButton = new Button();
    readonly Button installButton = new Button();
    readonly Button cancelButton = new Button();
    readonly Label hintLabel = new Label();
    string selectedRoot;
    bool workerStarted;

    static void Trace(string message)
    {
        string path = Environment.GetEnvironmentVariable("BMFM_SETUP_TRACE");
        if (string.IsNullOrEmpty(path)) return;
        try
        {
            File.AppendAllText(path, DateTime.Now.ToString("HH:mm:ss.fff") + " " + message + "\r\n");
        }
        catch { /* noop */ }
    }

    public SetupForm(bool silent, string forcedDir)
    {
        this.silent = silent;
        this.forcedDir = forcedDir;
        Text = AppDisplayName + " 安装程序";
        FormBorderStyle = FormBorderStyle.FixedDialog;
        StartPosition = FormStartPosition.CenterScreen;
        MaximizeBox = false;
        MinimizeBox = false;
        ClientSize = new Size(560, 250);
        BackColor = Color.FromArgb(248, 250, 253);
        Font = new Font("Microsoft YaHei UI", 9f, FontStyle.Regular, GraphicsUnit.Point);

        titleLabel.Text = "正在安装 " + AppDisplayName + " " + Version;
        titleLabel.Font = new Font("Microsoft YaHei UI", 13f, FontStyle.Regular, GraphicsUnit.Point);
        titleLabel.ForeColor = Color.FromArgb(31, 31, 31);
        titleLabel.SetBounds(28, 26, 500, 34);

        statusLabel.Text = "准备中…";
        statusLabel.ForeColor = Color.FromArgb(68, 71, 70);
        statusLabel.SetBounds(30, 74, 500, 24);

        bar.SetBounds(30, 108, 500, 8);
        bar.Style = ProgressBarStyle.Continuous;

        Controls.Add(titleLabel);
        Controls.Add(statusLabel);
        Controls.Add(bar);

        askUser = !silent;
        FormClosing += delegate(object sender, FormClosingEventArgs e) { if (workerStarted && !finished) e.Cancel = true; };
        BuildOptionsUi();
    }

    /**
     * 安装位置可选：默认 %LocalAppData%\\BMFreeMusic，用户也能挑别处。
     * 允许自定义的理由很实在：系统盘紧张、或想把程序放到移动硬盘/D 盘时，用户不该被默认路径绑死。
     * 用户数据（歌单、账号凭证）始终在 %APPDATA%\\BMFreeMusic，换安装位置不会丢。
     */
    void BuildOptionsUi()
    {
        ClientSize = new Size(660, 330);

        titleLabel.SetBounds(28, 22, 600, 34);
        statusLabel.SetBounds(30, 58, 600, 22);

        dirLabel.Text = "安装位置";
        dirLabel.ForeColor = Color.FromArgb(68, 71, 70);
        dirLabel.SetBounds(30, 90, 600, 20);
        Controls.Add(dirLabel);

        dirBox.Font = new Font("Microsoft YaHei UI", 9.5f, FontStyle.Regular, GraphicsUnit.Point);
        dirBox.SetBounds(30, 112, 486, 26);
        dirBox.Text = forcedDir ?? DefaultRoot();
        Controls.Add(dirBox);

        browseButton.Text = "浏览…";
        browseButton.SetBounds(526, 111, 96, 28);
        browseButton.Click += delegate { PickFolder(); };
        Controls.Add(browseButton);

        hintLabel.Text = "程序将安装到此位置的 app 子目录。请预留 300 MB。\r\n用户数据优先保存在 AppData，不可写时使用安装位置下的独立数据目录。";
        hintLabel.ForeColor = Color.FromArgb(110, 113, 112);
        hintLabel.SetBounds(30, 148, 600, 44);
        Controls.Add(hintLabel);

        bar.SetBounds(30, 206, 592, 8);

        installButton.Text = "安装";
        installButton.SetBounds(422, 250, 96, 34);
        installButton.Click += delegate { BeginInstall(); };
        Controls.Add(installButton);

        cancelButton.Text = "取消";
        cancelButton.SetBounds(526, 250, 96, 34);
        cancelButton.Click += delegate { Close(); };
        Controls.Add(cancelButton);

        if (askUser)
        {
            titleLabel.Text = AppDisplayName + " " + Version;
            statusLabel.Text = "确认安装位置后点「安装」。";
            bar.Visible = false;
        }
        else
        {
            dirLabel.Visible = false;
            dirBox.Visible = false;
            browseButton.Visible = false;
            hintLabel.Visible = false;
            installButton.Visible = false;
            cancelButton.Visible = false;
            titleLabel.SetBounds(28, 26, 500, 34);
            statusLabel.SetBounds(30, 74, 500, 24);
            bar.SetBounds(30, 108, 500, 8);
        }
    }

    static string DefaultRoot()
    {
        return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "BMFreeMusic");
    }

    string ResolveRoot()
    {
        if (!string.IsNullOrEmpty(selectedRoot)) return selectedRoot;
        if (!string.IsNullOrEmpty(forcedDir)) return Path.GetFullPath(forcedDir);
        return DefaultRoot();
    }

    void PickFolder()
    {
        using (FolderBrowserDialog dlg = new FolderBrowserDialog())
        {
            dlg.Description = "选择 " + AppDisplayName + " 的安装位置";
            dlg.ShowNewFolderButton = true;
            string current = dirBox.Text.Trim();
            if (current.Length > 0) dlg.SelectedPath = current;
            if (dlg.ShowDialog(this) != DialogResult.OK) return;
            string picked = dlg.SelectedPath;
            // 用户选的通常是父目录：安装目录固定落在其下的 BMFreeMusic 子目录，避免文件散落在用户选的地方
            if (!string.Equals(Path.GetFileName(picked), "BMFreeMusic", StringComparison.OrdinalIgnoreCase))
            {
                picked = Path.Combine(picked, "BMFreeMusic");
            }
            dirBox.Text = picked;
        }
    }

    void BeginInstall()
    {
        string root;
        try
        {
            root = ValidatePath(dirBox.Text.Trim().Trim('"'));
        }
        catch (Exception ex)
        {
            MessageBox.Show("安装位置不是有效路径：\r\n" + ex.Message, AppDisplayName + " 安装程序", MessageBoxButtons.OK, MessageBoxIcon.Warning);
            return;
        }

        if (root.TrimEnd('\\').Length <= 3)
        {
            MessageBox.Show("请不要直接装到磁盘根目录，选一个子目录更好管理。", AppDisplayName + " 安装程序", MessageBoxButtons.OK, MessageBoxIcon.Warning);
            return;
        }

        string problem = CheckWritableRoot(root);
        if (problem != null)
        {
            MessageBox.Show(problem + "\r\n\r\n请换一个位置。", AppDisplayName + " 安装程序", MessageBoxButtons.OK, MessageBoxIcon.Warning);
            return;
        }

        selectedRoot = root;
        Trace("user chose root=" + root);

        dirLabel.Visible = false;
        dirBox.Visible = false;
        browseButton.Visible = false;
        hintLabel.Visible = false;
        installButton.Visible = false;
        cancelButton.Visible = false;
        titleLabel.SetBounds(28, 26, 600, 34);
        statusLabel.SetBounds(30, 74, 600, 24);
        bar.SetBounds(30, 108, 592, 8);
        bar.Visible = true;
        titleLabel.Text = "正在安装 " + AppDisplayName + " " + Version;
        statusLabel.Text = "准备中…";

        StartWorker();
    }

    static string ValidatePath(string value)
    {
        if (string.IsNullOrWhiteSpace(value) || value.Length < 4 || value[1] != ':' || (value[2] != '\\' && value[2] != '/'))
            throw new IOException("请输入完整的本地目录路径，例如 D:\\Apps\\BMFreeMusic。");
        string root = Path.GetFullPath(value).TrimEnd('\\');
        if (root.Length <= 3) throw new IOException("请选择磁盘下的子目录。");
        string app = Path.Combine(root, "app");
        if (Directory.Exists(app) && ((File.GetAttributes(app) & FileAttributes.ReparsePoint) != 0 ||
            !File.Exists(Path.Combine(app, "BMFreeMusic.exe")) || !File.Exists(Path.Combine(app, "BMFreeMusic-core.exe")) ||
            !File.Exists(Path.Combine(app, "version.txt"))))
            throw new IOException("此处已有其他 app 文件夹，请另选安装位置。");
        return root;
    }

    static string CheckWritableRoot(string root)
    {
        string forbidden = ForbiddenRoot(root);
        if (forbidden != null) return forbidden;
        try
        {
            Directory.CreateDirectory(root);
            using (FileStream probe = new FileStream(Path.Combine(root, Path.GetRandomFileName()), FileMode.CreateNew, FileAccess.Write, FileShare.None, 1, FileOptions.DeleteOnClose)) probe.WriteByte(1);
            return null;
        }
        catch (UnauthorizedAccessException)
        {
            return "这个位置没有写入权限（可能属于其他用户，或需要管理员权限）。";
        }
        catch (Exception ex)
        {
            return "这个位置不可写：" + ex.Message;
        }
    }

    static string ForbiddenRoot(string root)
    {
        string[] guarded = new string[]
        {
            Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),
            Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86),
            Environment.GetFolderPath(Environment.SpecialFolder.Windows),
            Environment.GetFolderPath(Environment.SpecialFolder.System),
        };
        string trimmed = root.TrimEnd('\\');
        for (int i = 0; i < guarded.Length; i++)
        {
            string g = guarded[i];
            if (string.IsNullOrEmpty(g)) continue;
            string gt = g.TrimEnd('\\');
            if (string.Equals(trimmed, gt, StringComparison.OrdinalIgnoreCase) ||
                trimmed.StartsWith(gt + "\\", StringComparison.OrdinalIgnoreCase))
            {
                return "该位置需要管理员权限，本安装包只做用户级安装。请换一个自己能写的目录，例如 D:\\Apps 或默认位置。";
            }
        }
        if (trimmed.StartsWith("C:\\ProgramData", StringComparison.OrdinalIgnoreCase))
        {
            return "ProgramData 需要管理员权限，之前安装失败就是卡在这里，请换一个目录。";
        }
        return null;
    }

    void StartWorker()
    {
        if (workerStarted) return;
        workerStarted = true;
        Thread t = new Thread(new ThreadStart(worker));
        t.IsBackground = true;
        t.Start();
    }

    protected override void OnShown(EventArgs e)
    {
        base.OnShown(e);
        Trace("form shown silent=" + silent + " dir=" + (forcedDir ?? "(default)"));
        if (!askUser) StartWorker();
    }

    void ui(string status, int percent)
    {
        try
        {
            BeginInvoke((MethodInvoker)delegate
            {
                statusLabel.Text = status;
                if (percent >= 0)
                {
                    bar.Style = ProgressBarStyle.Continuous;
                    bar.Value = Math.Min(100, Math.Max(0, percent));
                }
                else { bar.Style = ProgressBarStyle.Marquee; }
            });
        }
        catch { /* 窗口已关闭 */ }
    }

    void worker()
    {
        try
        {
            string root = ValidatePath(selectedRoot ?? forcedDir ?? DefaultRoot());
            string problem = CheckWritableRoot(root);
            if (problem != null) throw new IOException(problem);
            string appDir = Path.Combine(root, "app");

            Trace("worker enter root=" + root);
            string stage = Path.Combine(root, ".bmfm-install-" + Guid.NewGuid().ToString("N"));
            string old = stage + "-previous";
            Directory.CreateDirectory(stage);
            try
            {
                ExtractPayload(stage);
                if (Directory.Exists(appDir))
                {
                    ValidatePath(root);
                    KillRunning(appDir);
                    Directory.Move(appDir, old);
                }
                try { Directory.Move(stage, appDir); }
                catch { if (Directory.Exists(old)) Directory.Move(old, appDir); throw; }
                try { if (Directory.Exists(old)) Directory.Delete(old, true); } catch (Exception ex) { Trace(ex.Message); }
            }
            finally { if (Directory.Exists(stage)) Directory.Delete(stage, true); }
            Trace("payload extracted");

            ui("创建快捷方式…", 96);
            string launcherPath = Path.Combine(appDir, "BMFreeMusic.exe");
            string iconPath = Path.Combine(appDir, "bmfm.ico");
            if (!File.Exists(iconPath)) iconPath = launcherPath;
            StringBuilder warnings = new StringBuilder();
            if (Environment.GetEnvironmentVariable("BMFM_SETUP_TEST") != "1") {
            TryStep(warnings, "创建桌面快捷方式", delegate
            {
                CreateShortcut(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), AppDisplayName + ".lnk"), launcherPath, appDir, iconPath);
            });
            TryStep(warnings, "创建开始菜单快捷方式", delegate
            {
                CreateShortcut(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs), AppDisplayName + ".lnk"), launcherPath, appDir, iconPath);
            });

            ui("登记卸载信息…", 98);
            TryStep(warnings, "登记卸载信息", delegate { RegisterUninstall(root, launcherPath, iconPath); });
            }

            ui("安装完成", 100);
            finished = true;
            string warnText = warnings.ToString();

            BeginInvoke((MethodInvoker)delegate
            {
                if (silent) { Close(); return; }
                titleLabel.Text = "安装完成";
                statusLabel.Text = "已装到 " + root + "，正在启动…";
                if (warnText.Length > 0)
                {
                    MessageBox.Show(
                        "程序文件已装好，但下面这些步骤没有成功（不影响随后运行）：\n\n" + warnText +
                        "\n可以直接运行：\n" + launcherPath,
                        AppDisplayName + " 安装程序", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                }
                System.Windows.Forms.Timer t = new System.Windows.Forms.Timer();
                t.Interval = 900;
                t.Tick += delegate
                {
                    t.Stop();
                    try { Process.Start(new ProcessStartInfo(launcherPath) { UseShellExecute = true, WorkingDirectory = appDir }); }
                    catch (Exception ex) { MessageBox.Show("安装成功，但启动失败：" + ex.Message + "\n" + launcherPath); }
                    Close();
                };
                t.Start();
            });
        }
        catch (Exception ex)
        {
            finished = true;
            Trace("FAILED: " + ex.GetType().Name + " " + ex.Message);
            try
            {
                BeginInvoke((MethodInvoker)delegate
                {
                    // 静默安装不能弹框卡住调用方，失败原因写进痕迹日志并以非零码退出
                    if (silent)
                    {
                        Environment.ExitCode = 6;
                        Close();
                        return;
                    }
                    MessageBox.Show(
                        "安装失败。\n\n" + ex.Message + "\n\n" + DescribeLocation(),
                        AppDisplayName + " 安装程序",
                        MessageBoxButtons.OK, MessageBoxIcon.Error);
                    Close();
                });
            }
            catch { /* noop */ }
        }
    }

    string DescribeLocation()
    {
        return "安装位置：" + (selectedRoot ?? forcedDir ?? DefaultRoot());
    }

    static void TryStep(StringBuilder warnings, string label, MethodInvoker action)
    {
        try { action(); }
        catch (Exception ex) { warnings.Append("· ").Append(label).Append("：").Append(ex.Message).AppendLine(); }
    }

    static void KillRunning(string appDir)
    {
        string[] names = new string[] { "BMFreeMusic-core", "BMFreeMusic" };
        for (int i = 0; i < names.Length; i++)
        {
            try
            {
                Process[] ps = Process.GetProcessesByName(names[i]);
                for (int j = 0; j < ps.Length; j++)
                {
                    try { if (string.Equals(Path.GetDirectoryName(ps[j].MainModule.FileName), appDir, StringComparison.OrdinalIgnoreCase)) { ps[j].Kill(); ps[j].WaitForExit(4000); } } catch { /* noop */ }
                }
            }
            catch { /* noop */ }
        }
    }

    void ExtractPayload(string appDir)
    {
        string self = Process.GetCurrentProcess().MainModule.FileName;
        Trace("extract self=" + self);
        using (FileStream fs = new FileStream(self, FileMode.Open, FileAccess.Read, FileShare.Read))
        {
            Trace("opened self length=" + fs.Length);
            if (fs.Length < 24) throw new Exception("安装包已被破坏（体积异常）");
            fs.Seek(-8, SeekOrigin.End);
            BinaryReader tail = new BinaryReader(fs, Encoding.ASCII, true);
            uint payloadLength = tail.ReadUInt32();
            uint marker = tail.ReadUInt32();
            long payloadStart = fs.Length - 8 - payloadLength;
            Trace("payloadLength=" + payloadLength + " start=" + payloadStart);
            if (marker != 0x424d4642u) throw new Exception("安装包校验失败（尾部标志不正确，可能已损坏）");
            if (payloadStart < 8) throw new Exception("安装包头部已被破坏");

            fs.Seek(payloadStart, SeekOrigin.Begin);

            // 载荷整条是 deflate 流，魔数也在压缩后的流里，必须先解压再校验
            BoundedStream region = new BoundedStream(fs, payloadLength);
            byte[] header = new byte[4];
            int count = 0;
            using (DeflateStream inflate = new DeflateStream(region, CompressionMode.Decompress))
            {
                byte[] magic = new byte[8];
                if (ReadExactly(inflate, magic, 8) != 8) throw new Exception("安装包载荷缺失");
                for (int i = 0; i < 8; i++)
                {
                    if (magic[i] != Magic[i]) throw new Exception("安装包载荷校验失败（不是本程序的安装包？）");
                }

                while (true)
                {
                    if (ReadExactly(inflate, header, 4) != 4) throw new Exception("载荷结构损坏（缺少条目头）");
                    uint nameLen = BitConverter.ToUInt32(header, 0);
                    if (nameLen == 0xFFFFFFFFu) break;
                    if (nameLen == 0 || nameLen > 4096) throw new Exception("载荷结构损坏（名称长度异常：" + nameLen + "）");

                    byte[] nameBytes = new byte[nameLen];
                    if (ReadExactly(inflate, nameBytes, (int)nameLen) != (int)nameLen) throw new Exception("载荷结构损坏（名称被截断）");
                    if (ReadExactly(inflate, header, 4) != 4) throw new Exception("载荷结构损坏（缺少长度字段）");
                    uint rawLen = BitConverter.ToUInt32(header, 0);

                    string rel = Encoding.UTF8.GetString(nameBytes).Replace('/', Path.DirectorySeparatorChar);
                    string target = Path.GetFullPath(Path.Combine(appDir, rel));
                    if (!target.StartsWith(Path.GetFullPath(appDir), StringComparison.OrdinalIgnoreCase))
                        throw new Exception("安装包包含非法路径：" + rel);

                    string parent = Path.GetDirectoryName(target);
                    if (!string.IsNullOrEmpty(parent)) Directory.CreateDirectory(parent);

                    using (FileStream outFs = new FileStream(target, FileMode.Create, FileAccess.Write, FileShare.None))
                    {
                        byte[] buffer = new byte[256 * 1024];
                        long left = rawLen;
                        while (left > 0)
                        {
                            int want = (int)Math.Min((long)buffer.Length, left);
                            int got = inflate.Read(buffer, 0, want);
                            if (got <= 0) throw new Exception("载荷数据在 " + rel + " 处提前结束");
                            outFs.Write(buffer, 0, got);
                            left -= got;
                        }
                    }

                    count++;
                    if (count % 8 == 0) ui("正在展开文件… 已解出 " + count + " 个（" + rel + "）", 2 + Math.Min(90, count));
                }
            }
            Trace("entries extracted=" + count);

            File.WriteAllText(Path.Combine(appDir, "version.txt"), Version + "\r\n" + DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss") + "\r\n", Encoding.UTF8);
        }
    }

    static int ReadExactly(Stream s, byte[] buffer, int count)
    {
        int total = 0;
        while (total < count)
        {
            int got = s.Read(buffer, total, count - total);
            if (got <= 0) break;
            total += got;
        }
        return total;
    }

    static void CreateShortcut(string lnkPath, string target, string workDir, string iconPath)
    {
        Type t = Type.GetTypeFromProgID("WScript.Shell");
        if (t == null) throw new Exception("系统缺少 WScript.Shell，无法创建快捷方式");
        object shell = Activator.CreateInstance(t);
        object lnk = t.InvokeMember("CreateShortcut", BindingFlags.InvokeMethod, null, shell, new object[] { lnkPath });
        Type lt = lnk.GetType();
        lt.InvokeMember("TargetPath", BindingFlags.SetProperty, null, lnk, new object[] { target });
        lt.InvokeMember("WorkingDirectory", BindingFlags.SetProperty, null, lnk, new object[] { workDir });
        lt.InvokeMember("IconLocation", BindingFlags.SetProperty, null, lnk, new object[] { iconPath + ",0" });
        lt.InvokeMember("Description", BindingFlags.SetProperty, null, lnk, new object[] { AppDisplayName });
        lt.InvokeMember("Save", BindingFlags.InvokeMethod, null, lnk, new object[] { });
    }

    static void RegisterUninstall(string root, string launcherPath, string iconPath)
    {
        try
        {
            using (RegistryKey key = Registry.CurrentUser.CreateSubKey(@"Software\Microsoft\Windows\CurrentVersion\Uninstall\BMFreeMusic"))
            {
                key.SetValue("DisplayName", AppDisplayName);
                key.SetValue("DisplayVersion", Version);
                key.SetValue("Publisher", AppDisplayName);
                key.SetValue("DisplayIcon", iconPath + ",0");
                key.SetValue("InstallLocation", root);
                key.SetValue("UninstallString", "\"" + launcherPath + "\" --uninstall");
                key.SetValue("QuietUninstallString", "\"" + launcherPath + "\" --uninstall");
                key.SetValue("NoModify", 1, RegistryValueKind.DWord);
                key.SetValue("NoRepair", 1, RegistryValueKind.DWord);
                long size = DirectorySize(Path.Combine(root, "app"));
                key.SetValue("EstimatedSize", (int)Math.Max(1, size / 1024), RegistryValueKind.DWord);
            }
        }
        catch { /* 卸载登记失败不影响使用 */ }
    }

    static long DirectorySize(string dir)
    {
        long total = 0;
        try
        {
            string[] files = Directory.GetFiles(dir, "*", SearchOption.AllDirectories);
            for (int i = 0; i < files.Length; i++)
            {
                try { total += new FileInfo(files[i]).Length; } catch { /* noop */ }
            }
        }
        catch { /* noop */ }
        return total;
    }

    [STAThread]
    static void Main(string[] argv)
    {
        bool silent = false;
        string dir = null;
        for (int i = 0; i < argv.Length; i++)
        {
            string a = argv[i];
            if (a == "/S" || a == "/s" || a == "--silent" || a == "-silent") silent = true;
            else if (a.StartsWith("--dir=", StringComparison.OrdinalIgnoreCase)) dir = a.Substring(6).Trim('"');
        }
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        using (SetupForm form = new SetupForm(silent, dir))
        {
            if (silent)
            {
                form.ShowInTaskbar = false;
                form.Opacity = 0;
                form.WindowState = FormWindowState.Minimized;
            }
            Application.Run(form);
        }
    }
}
