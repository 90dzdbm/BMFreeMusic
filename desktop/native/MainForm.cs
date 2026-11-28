// ============================================================================
// MainForm.cs — 主窗口
//
// 布局：
//   ┌────────┬──────────────────────────────┐
//   │ 侧栏   │ 顶栏（搜索框）                │
//   │ 导航   ├──────────────────────────────┤
//   │        │ 内容区（视图）                │
//   │        ├──────────────────────────────┤
//   │        │ 底部播放条                    │
//   └────────┴──────────────────────────────┘
// ============================================================================
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Linq;
using System.IO;
using System.Runtime.InteropServices;
using System.Windows.Forms;

namespace BMFreeMusic
{
    public sealed class MainForm : Form
    {
        public static MainForm Instance;

        readonly Sidebar _sidebar = new Sidebar();
        readonly TopBar _topbar = new TopBar();
        readonly Panel _content = new Panel();
        readonly PlayerBar _playerBar = new PlayerBar();
        readonly Player _player;

        DiscoverView _discover;
        SearchView _search;
        LibraryView _library;
        PlaylistView _playlist;
        TransferView _transfer;
        AccountsView _accounts;
        SettingsView _settings;

        readonly Dictionary<string, Control> _views = new Dictionary<string, Control>();
        string _current = "discover";

        public MainForm()
        {
            Instance = this;
            Text = "BM Free Music";
            MinimumSize = new Size(1024, 640);
            Size = new Size(1180, 760);
            StartPosition = FormStartPosition.CenterScreen;
            BackColor = Theme.Current.Surface;

            _player = new Player(this);
            _playerBar.Player = _player;
            _playerBar.OnToggleTheme = delegate { ToggleTheme(); };
            _playerBar.OnToggleLyrics = delegate
            {
                bool v = !Store.State.settings.showLyrics;
                Store.SetSettings(delegate(Settings s) { s.showLyrics = v; });
                _playerBar.Invalidate();
            };

            _player.OnTrackChanged += delegate(Track t) { _playerBar.Invalidate(); };
            _player.OnStateChanged += delegate(PlayerState s) { _playerBar.Invalidate(); };
            _player.OnProgress += delegate(long a, long b) { _playerBar.Invalidate(); };
            _player.OnLyricLoaded += delegate(Lyrics l) { _playerBar.Invalidate(); };
            _player.OnEnded += delegate { OnNext(); };
            _player.OnError += delegate(string msg) { Toast.Show(this, msg); };

            BuildViews();
            BuildLayout();

            _sidebar.Add("discover", "发现", "◆", delegate { Navigate("discover"); });
            _sidebar.Add("search", "搜索", "搜", delegate { Navigate("search"); });
            _sidebar.Add("library", "音乐库", "库", delegate { Navigate("library"); });
            _sidebar.Add("transfer", "歌单迁移", "迁", delegate { Navigate("transfer"); });
            _sidebar.Add("accounts", "账号", "绑", delegate { Navigate("accounts"); });
            _sidebar.Add("settings", "设置", "⚙", delegate { Navigate("settings"); });

            _topbar.OnSearch += delegate(string q)
            {
                Navigate("search");
                if (_search != null) _search.DoSearch(q);
            };

            ApplyTheme();
            Navigate("discover");
        }

        /* ---------------- 布局 ---------------- */
        void BuildLayout()
        {
            _sidebar.Dock = DockStyle.Left;
            _topbar.Dock = DockStyle.Top;
            _playerBar.Dock = DockStyle.Bottom;
            _content.Dock = DockStyle.Fill;
            _content.BackColor = Theme.Current.Surface;

            Controls.Add(_content);
            Controls.Add(_topbar);
            Controls.Add(_sidebar);
            Controls.Add(_playerBar);

            // Dock 布局：Fill 控件要先加、后 SetChildIndex 到最底层，
            // 否则 Top/Bottom/Left 控件会把 Fill 挤没。
            Controls.SetChildIndex(_content, 0);
            Controls.SetChildIndex(_playerBar, 1);
            Controls.SetChildIndex(_topbar, 2);
            Controls.SetChildIndex(_sidebar, 3);
        }

        void BuildViews()
        {
            _discover = new DiscoverView(this);
            _search = new SearchView(this);
            _library = new LibraryView(this);
            _playlist = new PlaylistView(this);
            _transfer = new TransferView(this);
            _accounts = new AccountsView(this);
            _settings = new SettingsView(this);

            _views["discover"] = _discover;
            _views["search"] = _search;
            _views["library"] = _library;
            _views["playlist"] = _playlist;
            _views["transfer"] = _transfer;
            _views["accounts"] = _accounts;
            _views["settings"] = _settings;

            // 关键：视图必须 Dock=Fill，否则视图尺寸停留在默认 200x100，子控件会溢出错乱
            foreach (var v in _views.Values)
            {
                v.Dock = DockStyle.Fill;
                v.Visible = false;
                _content.Controls.Add(v);
            }
        }

        /* ---------------- 导航 ---------------- */
        public void Navigate(string key)
        {
            string navKey = key;
            if (key == "歌单迁移") navKey = "transfer";
            else if (key == "音乐库") navKey = "library";
            else if (key == "账号绑定") navKey = "accounts";
            else if (key == "搜索") navKey = "search";

            Control target;
            if (!_views.TryGetValue(navKey, out target)) return;

            foreach (var kv in _views) kv.Value.Visible = false;
            target.Visible = true;
            _current = navKey;

            int idx = navKey == "discover" ? 0 : navKey == "search" ? 1 : navKey == "library" ? 2
                    : navKey == "transfer" ? 3 : navKey == "accounts" ? 4 : 5;
            _sidebar.Selected = idx;
            _sidebar.Invalidate();

            if (target is ViewBase) ((ViewBase)target).Rebuild();
            _content.Invalidate();
        }

        /// <summary>供自检用：搜索并直接播放第一条结果（走完整 UI 链路）</summary>
        public void SearchAndPlayFirst(string keyword)
        {
            Navigate("search");
            if (_search != null) _search.DoSearch(keyword, true);
        }

        /// <summary>供自检用：模拟顶栏搜索（走 UI 完整链路）</summary>
        public void SearchFromTop(string keyword)
        {
            Navigate("search");
            if (_search != null) _search.DoSearch(keyword);
        }

        public void OpenPlaylist(string source, string id)
        {
            Navigate("playlist");
            _playlist.OpenRemote(source, id);
        }

        public void OpenLocalPlaylist(string id)
        {
            Navigate("playlist");
            _playlist.OpenLocal(id);
        }

        public void CreatePlaylist()
        {
            using (var dlg = new Form())
            {
                dlg.Text = "新建歌单";
                dlg.FormBorderStyle = FormBorderStyle.FixedDialog;
                dlg.StartPosition = FormStartPosition.CenterParent;
                dlg.ClientSize = new Size(420, 170);
                dlg.BackColor = Theme.Current.Surface;

                TextBox tb = new TextBox();
                tb.Text = "新建歌单";
                tb.Location = new Point(16, 24);
                tb.Size = new Size(388, 26);
                tb.Font = Theme.FontBody;
                tb.BorderStyle = BorderStyle.FixedSingle;
                tb.BackColor = Theme.Current.Surface2;
                tb.ForeColor = Theme.Current.OnSurface;
                dlg.Controls.Add(tb);

                Button ok = new Button();
                ok.Text = "创建";
                ok.Location = new Point(290, 100);
                ok.Size = new Size(114, 32);
                ok.FlatStyle = FlatStyle.Flat;
                ok.FlatAppearance.BorderSize = 0;
                ok.BackColor = Theme.Current.Primary;
                ok.ForeColor = Theme.Current.OnPrimary;
                ok.Click += delegate
                {
                    Playlist pl = Store.CreatePlaylist((tb.Text ?? "").Trim(), "");
                    dlg.Close();
                    Navigate("library");
                    OpenLocalPlaylist(pl.Id);
                };
                dlg.Controls.Add(ok);

                dlg.ShowDialog(this);
            }
        }

        /* ---------------- 播放 ---------------- */
        public void PlayTrack(Track t)
        {
            PlayTrack(t, null);
        }

        /// <summary>
        /// 播放一首歌。queue 非空时把整份队列放进去，这样「下一首/上一首」能连续播放
        /// （搜索结果、榜单、歌单都靠这个串起来）。
        /// </summary>
        public void PlayTrack(Track t, List<Track> queue)
        {
            if (t == null) return;
            Store.RecordPlay(t);
            if (queue != null && queue.Count > 0)
            {
                int idx = queue.IndexOf(t);
                Store.SetQueue(queue, idx < 0 ? 0 : idx);
            }
            else
            {
                Store.SetQueue(new List<Track> { t }, 0);
            }
            _player.Play(t);
        }

        public void OnNext()
        {
            var q = Store.State.queue;
            if (q == null || q.Count == 0) return;
            int idx = Store.State.queueIndex;
            if (Store.State.settings.shuffle)
            {
                Random rnd = new Random();
                idx = rnd.Next(q.Count);
            }
            else
            {
                idx = idx + 1;
                if (idx >= q.Count)
                {
                    if (Store.State.settings.repeat == "off") { _player.Stop(); return; }
                    idx = 0;
                }
            }
            Store.State.queueIndex = idx;
            _player.Play(q[idx]);
        }

        public void OnPrev()
        {
            var q = Store.State.queue;
            if (q == null || q.Count == 0) return;
            int idx = Store.State.queueIndex - 1;
            if (idx < 0) idx = q.Count - 1;
            Store.State.queueIndex = idx;
            _player.Play(q[idx]);
        }

        public void ApplyPlayerPrefs()
        {
            _player.Repeat = Store.State.settings.repeat;
            _player.Shuffle = Store.State.settings.shuffle;
            _player.Volume = Store.State.settings.volume;
            _player.Muted = Store.State.settings.muted;
        }

        protected override void OnShown(EventArgs e)
        {
            // 注意顺序：base.OnShown(e) 会触发 Shown 事件（外部挂的回调在这里跑），
            // 所以进度定时器必须在 base 之前启动，否则回调里会看不到进度更新。
            try { _player.StartTimer(); } catch (Exception ex) { Program.Log("[form] StartTimer 异常 " + ex.Message); }
            base.OnShown(e);
        }

        protected override void OnResize(EventArgs e)
        {
            base.OnResize(e);
            if (_views != null)
            {
                foreach (var v in _views.Values)
                {
                    if (v is ViewBase) ((ViewBase)v).SyncHeight();
                }
            }
        }

        /// <summary>开发辅助：把当前窗口渲染成 PNG（供 --shot 参数调用）</summary>
        public bool SaveShot(string path)
        {
            try
            {
                IntPtr h = Handle;
                Native.GetWindowRect(h, out Native.RECT r);
                int w = r.Right - r.Left, ht = r.Bottom - r.Top;
                Program.Log("[shot] 窗口尺寸=" + w + "x" + ht);
                if (w <= 0 || ht <= 0) return false;
                using (var bmp = new Bitmap(w, ht, System.Drawing.Imaging.PixelFormat.Format32bppArgb))
                {
                    using (var g = Graphics.FromImage(bmp))
                    {
                        IntPtr dc = g.GetHdc();
                        // 2 = PW_RENDERFULLCONTENT
                        bool pw = Native.PrintWindow(h, dc, 2);
                        g.ReleaseHdc(dc);
                        Program.Log("[shot] PrintWindow=" + pw);
                    }
                    string dir = Path.GetDirectoryName(path);
                    Program.Log("[shot] 目标目录=" + dir);
                    if (!string.IsNullOrEmpty(dir) && !Directory.Exists(dir)) Directory.CreateDirectory(dir);
                    bmp.Save(path, System.Drawing.Imaging.ImageFormat.Png);
                    Program.Log("[shot] Save 返回");
                }
                return true;
            }
            catch (Exception e)
            {
                Program.Log("[shot] 失败：" + e.Message);
                return false;
            }
        }

        internal static class Native
        {
            [StructLayout(LayoutKind.Sequential)]
            public struct RECT { public int Left, Top, Right, Bottom; }
            [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr dc, uint flags);
            [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
        }

        /* ---------------- 主题 ---------------- */
        public void ApplyTheme()
        {
            Theme.Apply(Store.State.settings.theme, Store.State.settings.accent);
            BackColor = Theme.Current.Surface;
            _content.BackColor = Theme.Current.Surface;
            _sidebar.Invalidate();
            _topbar.Invalidate();
            _playerBar.Invalidate();
            foreach (var v in _views.Values)
            {
                v.BackColor = Theme.Current.Surface;
                if (v is ViewBase) ((ViewBase)v).Rebuild();
            }
        }

        void ToggleTheme()
        {
            bool dark = Store.State.settings.theme == "dark"
                || (Store.State.settings.theme != "light" && Theme.IsSystemDark());
            Store.SetSettings(delegate(Settings s) { s.theme = dark ? "light" : "dark"; });
            ApplyTheme();
        }

        /* ---------------- 生命周期 ---------------- */
        protected override void OnFormClosing(FormClosingEventArgs e)
        {
            try
            {
                ApplyPlayerPrefs();
                Store.Save();
                _player.Dispose();
            }
            catch { }
            base.OnFormClosing(e);
        }

        protected override void OnKeyDown(KeyEventArgs e)
        {
            switch (e.KeyCode)
            {
                case Keys.Space:
                    _player.Toggle();
                    e.Handled = true;
                    break;
                case Keys.F5:
                    Navigate("search");
                    _topbar.FocusBox();
                    e.Handled = true;
                    break;
                case Keys.F7:
                    ToggleTheme();
                    e.Handled = true;
                    break;
            }
            base.OnKeyDown(e);
        }
    }
}
