// BM Free Music 启动器：双击入口。
// 它存在的唯一原因：部分机器上安全软件会拦住 Chromium 的沙箱进程，Electron 在读到自己的
// 配置之前就以 0x80000003 退出，任何 JS 级兜底都无效，只有进程启动参数能改变这一行为。
// 另外两个必须在这里处理的坑：
//   1) Chromium 建单实例锁要求用户数据目录已经存在，否则 requestSingleInstanceLock() 返回
//      false，主进程按「已有实例」自行退出——现象是双击后什么都没有、退出码 0。
//   2) 继承来的 ELECTRON_RUN_AS_NODE 会让主程序退化成纯 Node 进程秒退。
// 启动失败时不再静默：写日志 + 弹框说明原因，并提供兼容模式重试。
using System;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Windows.Forms;
using Microsoft.Win32;

static class Launcher
{
    const string CoreName = "BMFreeMusic-core.exe";
    const int SandboxOkCode = 42;
    const string AppDisplayName = "BM Free Music";
    const string CompatShortcutName = AppDisplayName + "（兼容模式）";

    static string AppDir()
    {
        try { return Path.GetDirectoryName(Process.GetCurrentProcess().MainModule.FileName); }
        catch { return Path.GetDirectoryName(Application.ExecutablePath); }
    }

    // ---------------- 日志 ----------------
    // 默认写在 %LocalAppData%\BMFreeMusic\launcher.log，用户可以把这个文件直接发回来定位问题。
    static string LogPath()
    {
        string overridePath = Environment.GetEnvironmentVariable("BMFM_LAUNCHER_TRACE");
        if (!string.IsNullOrEmpty(overridePath)) return overridePath;
        try
        {
            string dir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "BMFreeMusic");
            Directory.CreateDirectory(dir);
            return Path.Combine(dir, "launcher.log");
        }
        catch
        {
            try { return Path.Combine(ProfileBase(), "bmfm-launcher.log"); }
            catch { return null; }
        }
    }

    static void Log(string message)
    {
        string path = LogPath();
        if (string.IsNullOrEmpty(path)) return;
        try
        {
            FileInfo fi = new FileInfo(path);
            if (fi.Exists && fi.Length > 256 * 1024) File.Delete(path);
            File.AppendAllText(path, DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss.fff") + "  " + message + "\r\n");
        }
        catch { /* 日志写不进去不能影响启动 */ }
    }

    // ---------------- 沙箱策略缓存 ----------------
    static string CachePath()
    {
        string dir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "BMFreeMusic");
        try { Directory.CreateDirectory(dir); } catch { /* noop */ }
        return Path.Combine(dir, "launch-mode.txt");
    }

    static string ReadMode()
    {
        try
        {
            string p = CachePath();
            if (!File.Exists(p)) return null;
            string m = File.ReadAllText(p).Trim();
            return (m == "sandbox" || m == "nosandbox") ? m : null;
        }
        catch { return null; }
    }

    static void WriteMode(string mode)
    {
        try
        {
            File.WriteAllText(CachePath(), mode);
            Log("cache: " + mode);
        }
        catch (Exception ex)
        {
            Log("cache write failed: " + ex.GetType().Name + " " + ex.Message);
        }
    }

    static void ClearMode()
    {
        try { File.Delete(CachePath()); } catch { /* noop */ }
    }

    static bool HasArg(string[] argv, string name)
    {
        for (int i = 0; i < argv.Length; i++)
        {
            if (string.Equals(argv[i], name, StringComparison.OrdinalIgnoreCase)) return true;
        }
        return false;
    }

    // ---------------- 沙箱探针 ----------------
    // 主程序带 --bmfm-sandbox-probe 时不建窗口，初始化完成就以 42 退出；被拦则是 0x80000003。
    static string Probe(string core, string dir)
    {
        string mode = "sandbox";
        try
        {
            ProcessStartInfo psi = new ProcessStartInfo(core, "--bmfm-sandbox-probe");
            psi.UseShellExecute = false;
            psi.WorkingDirectory = dir;
            psi.CreateNoWindow = true;
            ScrubEnvironment(psi);
            using (Process p = Process.Start(psi))
            {
                bool exited = p.WaitForExit(15000);
                Log("probe: exited=" + exited + " code=" + (exited ? p.ExitCode.ToString() : "(timeout)"));
                if (!exited) { p.Kill(); return mode; }
                if (p.ExitCode == unchecked((int)0x80000003)) mode = "nosandbox";
                else if (p.ExitCode != SandboxOkCode) return mode;
            }
        }
        catch (Exception ex)
        {
            Log("probe failed: " + ex.GetType().Name + " " + ex.Message);
            return mode;
        }
        WriteMode(mode);
        return mode;
    }

    // ---------------- 用户数据目录 ----------------
    // 必须在 Chromium 建单实例锁之前就存在，并且由命令行告知它。
    static string ProfileBase() { return Path.GetDirectoryName(AppDir()); }

    static string Writable(string data)
    {
        data = Path.GetFullPath(data);
        Directory.CreateDirectory(data);
        using (FileStream test = new FileStream(Path.Combine(data, Path.GetRandomFileName()), FileMode.CreateNew, FileAccess.Write, FileShare.None, 1, FileOptions.DeleteOnClose)) test.WriteByte(1);
        Log("userData ready: " + data);
        return data;
    }

    static string ResolveUserDataDir()
    {
        string fromEnv = Environment.GetEnvironmentVariable("BMFM_USER_DATA");
        if (!string.IsNullOrEmpty(fromEnv)) return Writable(fromEnv);
        string data = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "BMFreeMusic");
        string fallback = Path.Combine(ProfileBase(), "BMFreeMusic-Data-" + System.Security.Principal.WindowsIdentity.GetCurrent().User.Value);
        if (Directory.Exists(fallback) && !Directory.Exists(data)) return Writable(fallback);
        try { return Writable(data); }
        catch (Exception ex)
        {
            Log("AppData unavailable: " + ex.Message);
            try { return Writable(fallback); }
            catch (Exception err) { throw new IOException("无法写入用户数据。请将程序安装到可写目录。\n" + ex.Message + "\n" + err.Message); }
        }
    }

    static bool HasUserDataDirArg(string[] argv)
    {
        for (int i = 0; i < argv.Length; i++)
        {
            if (argv[i].StartsWith("--user-data-dir", StringComparison.OrdinalIgnoreCase)) return true;
        }
        return false;
    }

    static bool NeedsEnvScrub()
    {
        string[] names = new string[] { "ELECTRON_RUN_AS_NODE", "ELECTRON_NO_ATTACH_CONSOLE" };
        for (int i = 0; i < names.Length; i++)
        {
            string v = Environment.GetEnvironmentVariable(names[i]);
            if (!string.IsNullOrEmpty(v)) return true;
        }
        return false;
    }

    static void ScrubEnvironment(ProcessStartInfo psi)
    {
        string[] drop = new string[] { "ELECTRON_RUN_AS_NODE", "ELECTRON_NO_ATTACH_CONSOLE" };
        for (int i = 0; i < drop.Length; i++)
        {
            try { psi.EnvironmentVariables.Remove(drop[i]); } catch { /* noop */ }
        }
    }

    // ---------------- 启动 ----------------
    static Process Launch(string core, string dir, string[] argv, string mode, bool waitForExit, bool compatGpu)
    {
        StringBuilder args = new StringBuilder();
        if (mode == "nosandbox") args.Append("--no-sandbox");
        if (compatGpu)
        {
            if (args.Length > 0) args.Append(' ');
            args.Append("--disable-gpu");
        }
        string profile = ResolveUserDataDir();
        if (!HasUserDataDirArg(argv))
        {
            if (args.Length > 0) args.Append(' ');
            args.Append("--user-data-dir=\"").Append(profile).Append('"');
        }
        for (int i = 0; i < argv.Length; i++)
        {
            if (args.Length > 0) args.Append(' ');
            args.Append('"').Append(argv[i].Replace("\"", "\\\"")).Append('"');
        }

        string argText = args.ToString();
        ProcessStartInfo psi = new ProcessStartInfo(core, argText);
        psi.WorkingDirectory = dir;
        psi.UseShellExecute = false;
        ScrubEnvironment(psi);
        psi.EnvironmentVariables["BMFM_USER_DATA"] = profile;
        Log("launch mode=" + mode + " cwd=" + dir);
        Process p = Process.Start(psi);
        if (waitForExit) p.WaitForExit();
        return p;
    }

    static bool AnyCoreWindow()
    {
        try
        {
            Process[] ps = Process.GetProcessesByName("BMFreeMusic-core");
            for (int i = 0; i < ps.Length; i++)
            {
                try
                {
                    ps[i].Refresh();
                    if (ps[i].MainWindowHandle != IntPtr.Zero) return true;
                }
                catch { /* noop */ }
                finally { try { ps[i].Dispose(); } catch { /* noop */ } }
            }
        }
        catch { /* noop */ }
        return false;
    }

    static string ExplainExit(int code)
    {
        uint u = (uint)code;
        if (u == 0x80000003u) return code + "（0x80000003，Chromium 沙箱被拦截）";
        if (u == 0xC0000005u) return code + "（0xC0000005，访问冲突，通常也是安全软件拦截）";
        if (u == 0xC0000135u) return code + "（0xC0000135，缺少运行库 DLL）";
        return code.ToString();
    }

    /** 0 = 窗口已出现；-2 = 进程立刻退出；-3 = 25 秒内没窗口 */
    static int WatchStartup(Process p)
    {
        DateTime deadline = DateTime.UtcNow.AddSeconds(25);
        while (DateTime.UtcNow < deadline)
        {
            bool exited = false;
            try { exited = p.HasExited; } catch { exited = true; }
            if (exited)
            {
                int code = 0;
                try { code = p.ExitCode; } catch { code = -1; }
                Log("core exited early code=" + code);
                // 退出码 0 且已有别的实例开着窗口 —— 那是单实例转发，不是失败
                if (code == 0 && AnyCoreWindow()) { Log("another instance is running"); return 0; }
                return code == 0 ? -2 : code;
            }
            try
            {
                p.Refresh();
                if (p.MainWindowHandle != IntPtr.Zero)
                {
                    Log("window up hwnd=" + p.MainWindowHandle);
                    return 0;
                }
            }
            catch { /* noop */ }
            System.Threading.Thread.Sleep(400);
        }
        Log("no window within 25s; alive=" + (!p.HasExited));
        return -3;
    }

    static int ReportFailure(string core, string dir, string[] argv, int code)
    {
        string what;
        if (code == -3) what = "主程序已经启动，但 25 秒内没有出现窗口。";
        else if (code == -2) what = "主程序启动后立刻退出。";
        else what = "主程序启动失败，退出码 " + ExplainExit(code) + "。";

        string logPath = LogPath();
        string text = what + "\r\n\r\n" +
            "兼容模式会降低安全隔离，仅建议临时排查启动问题。\r\n\r\n" +
            "日志：" + (string.IsNullOrEmpty(logPath) ? "（写不进去）" : logPath);

        DialogResult r = MessageBox.Show(text + "\r\n\r\n现在用兼容模式（关闭沙箱与 GPU 加速）重试吗？",
            AppDisplayName + " 启动失败", MessageBoxButtons.YesNo, MessageBoxIcon.Warning);
        if (r != DialogResult.Yes) return 8;

        Log("compat retry");
        try
        {
            Process p2 = Launch(core, dir, argv, "nosandbox", false, true);
            int second = WatchStartup(p2);
            if (second == 0)
            {
                WriteMode("nosandbox");
                return 0;
            }
            MessageBox.Show(
                "兼容模式仍然没能打开窗口，退出码 " + ExplainExit(second) + "。\r\n\r\n" +
                "请把这个文件发给开发者：" + (logPath ?? "（无）"),
                AppDisplayName + " 启动失败", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 9;
        }
        catch (Exception ex)
        {
            MessageBox.Show("兼容模式启动失败：" + ex.Message + "\r\n\r\n日志：" + logPath,
                AppDisplayName + " 启动失败", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 10;
        }
    }

    [STAThread]
    static int Main(string[] argv)
    {
        string dir = AppDir();
        Log("---- start dir=" + dir);

        if (HasArg(argv, "--uninstall")) return UninstallStart(dir);
        if (HasArg(argv, "--uninstall-final"))
        {
            if (argv.Length != 2 || argv[0] != "--uninstall-final") return 4;
            string root = argv[1];
            return UninstallFinal(root);
        }

        string core = Path.Combine(dir, CoreName);
        if (!File.Exists(core))
        {
            MessageBox.Show(
                "找不到主程序 " + CoreName + "。\r\n\r\n程序目录：" + dir + "\r\n\r\n请重新安装 " + AppDisplayName + "。",
                AppDisplayName + " 启动失败", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 2;
        }

        bool explicitPolicy = HasArg(argv, "--no-sandbox");
        bool waitForExit = HasArg(argv, "--wait") || !string.IsNullOrEmpty(Environment.GetEnvironmentVariable("BMFM_E2E"));
        string cached = ReadMode();
        string mode = explicitPolicy ? "passthrough" : (cached ?? Probe(core, dir));
        Log("mode=" + mode + " cached=" + (cached ?? "none") + " wait=" + waitForExit);

        try
        {
            Process p = Launch(core, dir, argv, mode, waitForExit, false);
            Log("launched pid=" + p.Id);
            if (waitForExit)
            {
                Log("wait done exit=" + p.ExitCode);
                return p.ExitCode;
            }
            int code = WatchStartup(p);
            if (code == 0) return 0;
            ClearMode();
            return ReportFailure(core, dir, argv, code);
        }
        catch (Exception ex)
        {
            Log("launch threw: " + ex.GetType().Name + " " + ex.Message);
            MessageBox.Show(
                "启动失败：" + ex.Message + "\r\n\r\n程序目录：" + dir + "\r\n日志：" + LogPath(),
                AppDisplayName + " 启动失败", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 3;
        }
    }

    // ---------------- 卸载 ----------------
    static int UninstallStart(string appDir)
    {
        string root = Path.GetDirectoryName(appDir);
        DialogResult r = MessageBox.Show(
            "确定要卸载 " + AppDisplayName + " 吗？\r\n\r\n" +
            "程序文件与快捷方式会被删除。\r\n" +
            "你的歌单、喜欢、下载与账号凭证保存在用户数据目录，不会被删除。",
            "卸载 " + AppDisplayName,
            MessageBoxButtons.OKCancel, MessageBoxIcon.Question, MessageBoxDefaultButton.Button2);
        if (r != DialogResult.OK) return 1;

        try
        {
            string self = Process.GetCurrentProcess().MainModule.FileName;
            string tmp = Path.Combine(Path.GetTempPath(), "bmfm-uninstall-" + Guid.NewGuid().ToString("N").Substring(0, 8) + ".exe");
            File.Copy(self, tmp, true);
            ProcessStartInfo psi = new ProcessStartInfo(tmp, "--uninstall-final \"" + root + "\"");
            psi.UseShellExecute = false;
            Process.Start(psi);
            return 0;
        }
        catch (Exception ex)
        {
            MessageBox.Show("卸载启动失败：" + ex.Message, AppDisplayName, MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 4;
        }
    }

    static int UninstallFinal(string root)
    {
        try
        {
            string appDir = Path.Combine(Path.GetFullPath(root), "app");
            if (!File.Exists(Path.Combine(appDir, CoreName)) || !File.Exists(Path.Combine(appDir, "BMFreeMusic.exe")) ||
                !File.Exists(Path.Combine(appDir, "version.txt")) || (File.GetAttributes(appDir) & FileAttributes.ReparsePoint) != 0) return 4;
            string[] killNames = new string[] { "BMFreeMusic-core", "BMFreeMusic" };
            for (int i = 0; i < killNames.Length; i++)
            {
                try
                {
                    Process[] ps = Process.GetProcessesByName(killNames[i]);
                    for (int j = 0; j < ps.Length; j++)
                    {
                        try { if (string.Equals(Path.GetDirectoryName(ps[j].MainModule.FileName), appDir, StringComparison.OrdinalIgnoreCase)) { ps[j].Kill(); ps[j].WaitForExit(3000); } } catch { /* noop */ }
                    }
                }
                catch { /* noop */ }
            }

            string[] lnkNames = new string[] { AppDisplayName + ".lnk", CompatShortcutName + ".lnk" };
            string[] lnkDirs = new string[]
            {
                Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory),
                Environment.GetFolderPath(Environment.SpecialFolder.Programs),
            };
            for (int i = 0; i < lnkDirs.Length; i++)
            {
                for (int j = 0; j < lnkNames.Length; j++)
                {
                    try
                    {
                        string lnk = Path.Combine(lnkDirs[i], lnkNames[j]);
                        if (File.Exists(lnk)) File.Delete(lnk);
                    }
                    catch { /* noop */ }
                }
            }

            try
            {
                Registry.CurrentUser.DeleteSubKeyTree(@"Software\Microsoft\Windows\CurrentVersion\Uninstall\BMFreeMusic", false);
            }
            catch { /* noop */ }

            for (int i = 0; i < 25; i++)
            {
                try
                {
                    if (Directory.Exists(appDir)) Directory.Delete(appDir, true);
                    if (!Directory.Exists(appDir)) break;
                }
                catch { /* 文件仍被占用时重试 */ }
                System.Threading.Thread.Sleep(200);
            }

            try
            {
                string self = Process.GetCurrentProcess().MainModule.FileName;
                ProcessStartInfo psi = new ProcessStartInfo("cmd.exe", "/c ping -n 2 127.0.0.1 >nul & del /f /q \"" + self + "\"");
                psi.UseShellExecute = false;
                psi.CreateNoWindow = true;
                psi.WindowStyle = ProcessWindowStyle.Hidden;
                Process.Start(psi);
            }
            catch { /* noop */ }

            bool gone = !Directory.Exists(appDir);
            MessageBox.Show(
                gone ? "已卸载 " + AppDisplayName + "。\r\n\r\n歌单与账号数据仍保留在原用户数据目录。"
                     : "程序目录未能完全删除：\r\n" + root + "\r\n\r\n重启后重试一次即可。",
                "卸载 " + AppDisplayName,
                MessageBoxButtons.OK, gone ? MessageBoxIcon.Information : MessageBoxIcon.Warning);
            return gone ? 0 : 5;
        }
        catch (Exception ex)
        {
            MessageBox.Show("卸载失败：" + ex.Message, AppDisplayName, MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 6;
        }
    }
}
