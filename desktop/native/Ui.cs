// ============================================================================
// Ui.cs — 自绘 UI 控件与工具
//   TrackList   可滚动的曲目列表（自绘，支持双击播放 / 右键菜单 / 悬停高亮）
//   CardPanel   圆角卡片（歌单/榜单入口）
//   ImageCache  封面图异步下载缓存
// ============================================================================
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.Net;
using System.Threading;
using System.Windows.Forms;

namespace BMFreeMusic
{
    /* ======================================================================
       图片缓存
       ====================================================================== */
    public static class ImageCache
    {
        static readonly Dictionary<string, Image> _cache = new Dictionary<string, Image>();
        static readonly HashSet<string> _pending = new HashSet<string>();
        static readonly object _lock = new object();

        public static Image Get(string url)
        {
            if (string.IsNullOrEmpty(url)) return null;
            lock (_lock)
            {
                Image img;
                if (_cache.TryGetValue(url, out img)) return img;
            }
            Queue(url);
            return null;
        }

        public static void Queue(string url)
        {
            if (string.IsNullOrEmpty(url)) return;
            lock (_lock)
            {
                if (_pending.Contains(url)) return;
                _pending.Add(url);
            }
            ThreadPool.QueueUserWorkItem(delegate(object o)
            {
                string u = (string)o;
                Image img = null;
                try
                {
                    var req = (HttpWebRequest)WebRequest.Create(u);
                    req.Method = "GET";
                    req.Timeout = 12000;
                    req.ReadWriteTimeout = 15000;
                    req.UserAgent = Gateway.UA;
                    var resp = (HttpWebResponse)req.GetResponse();
                    using (var ms = new MemoryStream())
                    {
                        Stream src = resp.GetResponseStream();
                        if (src != null)
                        {
                            var buf = new byte[16384];
                            int n;
                            while ((n = src.Read(buf, 0, buf.Length)) > 0) ms.Write(buf, 0, n);
                        }
                        ms.Position = 0;
                        using (var tmp = Image.FromStream(ms))
                            img = new Bitmap(tmp);
                    }
                }
                catch { }
                lock (_lock)
                {
                    _pending.Remove(u);
                    if (img != null) _cache[u] = img;
                }
                ImageCacheChanged?.Invoke(null, EventArgs.Empty);
            }, url);
        }

        public static event EventHandler ImageCacheChanged;

        public static void Clear() { lock (_lock) { _cache.Clear(); } }
    }

    /* ======================================================================
       曲目列表
       ====================================================================== */
    public sealed class TrackList : Control
    {
        public const int RowH = 56;
        public List<Track> Items = new List<Track>();
        public int HoverIndex = -1;
        public int SelectedIndex = -1;

        public event Action<Track> OnPlay;
        public event Action<Track> OnChanged;

        public TrackList()
        {
            SetStyle(ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer |
                     ControlStyles.UserPaint | ControlStyles.ResizeRedraw, true);
            BackColor = Theme.Current.Surface;
            ContextMenuStrip = BuildMenu();
        }

        ContextMenuStrip BuildMenu()
        {
            ContextMenuStrip menu = new ContextMenuStrip();
            menu.Items.Add("播放", null, delegate(object s, EventArgs e)
            {
                if (SelectedIndex >= 0 && SelectedIndex < Items.Count)
                { var h = OnPlay; if (h != null) h(Items[SelectedIndex]); }
            });
            menu.Items.Add("收藏", null, delegate(object s, EventArgs e)
            {
                if (SelectedIndex >= 0 && SelectedIndex < Items.Count)
                { Store.ToggleLike(Items[SelectedIndex]); var h = OnChanged; if (h != null) h(Items[SelectedIndex]); Invalidate(); }
            });
            menu.Items.Add("加入队列", null, delegate(object s, EventArgs e)
            {
                if (SelectedIndex >= 0 && SelectedIndex < Items.Count)
                { Store.Enqueue(new List<Track> { Items[SelectedIndex] }, false); }
            });
            menu.Items.Add("下一首播放", null, delegate(object s, EventArgs e)
            {
                if (SelectedIndex >= 0 && SelectedIndex < Items.Count)
                { Store.Enqueue(new List<Track> { Items[SelectedIndex] }, true); }
            });
            return menu;
        }

        public void SetItems(List<Track> items)
        {
            Items = items ?? new List<Track>();
            SelectedIndex = -1;
            Invalidate();
        }

        protected override void OnMouseMove(MouseEventArgs e)
        {
            int idx = e.Y / RowH;
            if (idx != HoverIndex) { HoverIndex = idx; Invalidate(); }
            base.OnMouseMove(e);
        }

        protected override void OnMouseLeave(EventArgs e)
        {
            HoverIndex = -1; Invalidate();
            base.OnMouseLeave(e);
        }

        protected override void OnMouseDown(MouseEventArgs e)
        {
            int idx = e.Y / RowH;
            if (idx >= 0 && idx < Items.Count)
            {
                SelectedIndex = idx;
                Invalidate();
            }
            base.OnMouseDown(e);
        }

        protected override void OnMouseDoubleClick(MouseEventArgs e)
        {
            int idx = e.Y / RowH;
            if (idx >= 0 && idx < Items.Count)
            {
                var h = OnPlay;
                if (h != null) h(Items[idx]);
            }
            base.OnMouseDoubleClick(e);
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            Graphics g = e.Graphics;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.TextRenderingHint = System.Drawing.Text.TextRenderingHint.ClearTypeGridFit;
            Palette p = Theme.Current;

            int n = Math.Min(Items.Count, Height / RowH + 1);
            for (int i = 0; i < n; i++)
            {
                Track t = Items[i];
                int y = i * RowH;
                Rectangle row = new Rectangle(0, y, Width, RowH);

                if (i == SelectedIndex)
                {
                    Theme.FillRound(g, new Rectangle(0, y + 3, Width, RowH - 6), 10, p.Tint);
                }
                else if (i == HoverIndex)
                {
                    Theme.StateLayer(g, new Rectangle(0, y + 3, Width, RowH - 6), 10, Theme.CurrentAccent, p.Dark, 0.06f);
                }

                // 封面
                int cs = 40;
                var cover = ImageCache.Get(t.Cover);
                Rectangle cr = new Rectangle(14, y + (RowH - cs) / 2, cs, cs);
                if (cover != null)
                {
                    g.DrawImage(cover, cr);
                }
                else
                {
                    Theme.FillRound(g, cr, 8, p.Surface3);
                    using (var br = new SolidBrush(p.OnSurfaceMuted))
                        g.DrawString(SourceInfo.Of(t.Source).Logo, Theme.FontH3, br,
                            new RectangleF(cr.X, cr.Y + 9, cr.Width, cr.Height));
                }

                // 歌名 / 歌手
                float textLeft = cr.Right + 12;
                float textW = Width - textLeft - 120;
                if (textW < 80) textW = 80;
                using (var br = new SolidBrush(p.OnSurface))
                    g.DrawString(Theme.FitText(g, t.Name, Theme.FontBodyLg, textW), Theme.FontBodyLg, br,
                        new RectangleF(textLeft, y + 10, textW, 20));
                using (var br = new SolidBrush(p.OnSurfaceMuted))
                    g.DrawString(Theme.FitText(g, t.Artist + (string.IsNullOrEmpty(t.Album) ? "" : " · " + t.Album),
                        Theme.FontCaption, textW), Theme.FontCaption, br,
                        new RectangleF(textLeft, y + 30, textW, 16));

                // 音源徽标
                var si = SourceInfo.Of(t.Source);
                Size badge = TextRenderer.MeasureText(si.Short, Theme.FontCaption);
                Rectangle br2 = new Rectangle(Width - 96, y + (RowH - 18) / 2, badge.Width + 12, 18);
                Theme.FillRound(g, br2, 9, Color.FromArgb(38, si.Color.R, si.Color.G, si.Color.B));
                using (var br3 = new SolidBrush(si.Color))
                    g.DrawString(si.Short, Theme.FontCaption, br3,
                        new RectangleF(br2.X + 6, br2.Y + 2, br2.Width, br2.Height));

                // 时长
                using (var br4 = new SolidBrush(p.OnSurfaceMuted))
                {
                    string dur = FmtTime(t.Duration);
                    Size ds = TextRenderer.MeasureText(dur, Theme.FontCaption);
                    g.DrawString(dur, Theme.FontCaption, br4,
                        new RectangleF(Width - 52 - ds.Width, y + (RowH - 14) / 2, ds.Width + 4, 18));
                }
            }
        }

        public static string FmtTime(long ms)
        {
            if (ms <= 0) return "--:--";
            long total = ms / 1000;
            long m = total / 60, s = total % 60;
            return m + ":" + s.ToString("00");
        }
    }

    /* ======================================================================
       圆角卡片
       ====================================================================== */
    public sealed class CardPanel : Control
    {
        public string Title = "";
        public string Subtitle = "";
        public string Cover = "";
        public Action OnClickAction;

        public CardPanel()
        {
            SetStyle(ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer |
                     ControlStyles.UserPaint | ControlStyles.ResizeRedraw, true);
            BackColor = Theme.Current.Surface;
            Cursor = Cursors.Hand;
        }

        bool _hover;
        protected override void OnMouseEnter(EventArgs e) { _hover = true; Invalidate(); base.OnMouseEnter(e); }
        protected override void OnMouseLeave(EventArgs e) { _hover = false; Invalidate(); base.OnMouseLeave(e); }
        protected override void OnMouseDown(MouseEventArgs e)
        {
            if (OnClickAction != null) OnClickAction();
            base.OnMouseDown(e);
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            Graphics g = e.Graphics;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            Palette p = Theme.Current;

            Rectangle card = new Rectangle(0, 0, Width - 2, Height - 2);
            Theme.FillRound(g, card, 14, _hover ? p.Surface3 : p.Surface2);
            if (_hover) Theme.DrawRound(g, card, 14, p.OutlineVariant);

            // 封面
            int pad = 12;
            int coverH = Math.Max(40, Height - 96);
            Rectangle cr = new Rectangle(pad, pad, Width - pad * 2 - 2, coverH);
            var img = ImageCache.Get(Cover);
            if (img != null)
            {
                var path = Theme.RoundRect(cr, 10);
                var state = g.Save();
                g.SetClip(path);
                g.DrawImage(img, cr);
                g.Restore(state);
                path.Dispose();
            }
            else
            {
                Theme.FillRound(g, cr, 10, p.Surface3);
                using (var br = new SolidBrush(p.OnSurfaceMuted))
                {
                    string txt = Title.Length > 0 ? Title.Substring(0, 1) : "♪";
                    SizeF sz = g.MeasureString(txt, Theme.FontDisplay);
                    g.DrawString(txt, Theme.FontDisplay, br,
                        new RectangleF(cr.X, cr.Y + (cr.Height - sz.Height) / 2, cr.Width, sz.Height),
                        new StringFormat { Alignment = StringAlignment.Center });
                }
            }

            using (var br = new SolidBrush(p.OnSurface))
                g.DrawString(Theme.FitText(g, Title, Theme.FontH3, Width - pad * 2 - 4), Theme.FontH3, br,
                    new RectangleF(pad, cr.Bottom + 8, Width - pad * 2 - 4, 20));
            using (var br = new SolidBrush(p.OnSurfaceMuted))
                g.DrawString(Theme.FitText(g, Subtitle, Theme.FontCaption, Width - pad * 2 - 4), Theme.FontCaption, br,
                    new RectangleF(pad, cr.Bottom + 28, Width - pad * 2 - 4, 16));
        }
    }

    /* ======================================================================
       轻提示
       ====================================================================== */
    public static class Toast
    {
        public static void Show(Form owner, string message)
        {
            if (owner == null || owner.IsDisposed) return;
            try { owner.BeginInvoke(new Action<string>(m => ShowInternal(owner, m)), message); }
            catch { }
        }

        static void ShowInternal(Form owner, string message)
        {
            ToastForm f = new ToastForm(owner, message);
            f.Show();
        }
    }

    sealed class ToastForm : Form
    {
        readonly Form _owner;
        readonly string _msg;

        public ToastForm(Form owner, string msg)
        {
            _owner = owner; _msg = msg;
            FormBorderStyle = FormBorderStyle.None;
            ShowInTaskbar = false;
            TopMost = true;
            FormBorderStyle = FormBorderStyle.None;
            BackColor = Color.FromArgb(48, 48, 52);
            Size = new Size(340, 48);
            DoubleBuffered = true;
            Opacity = 0;
            var timer = new System.Windows.Forms.Timer();
            timer.Interval = 30;
            int step = 0;
            timer.Tick += delegate
            {
                step++;
                if (step <= 10) { Opacity = step / 10.0; return; }
                if (step >= 40) { Opacity = Math.Max(0, 1 - (step - 40) / 10.0); }
                if (step >= 52) { timer.Stop(); timer.Dispose(); Close(); }
            };
            timer.Start();
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            Graphics g = e.Graphics;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            Theme.FillRound(g, new Rectangle(0, 0, Width, Height), 12, Color.FromArgb(232, 48, 48, 52));
            using (var br = new SolidBrush(Color.White))
                g.DrawString(Theme.FitText(g, _msg, Theme.FontBody, Width - 30), Theme.FontBody, br,
                    new RectangleF(16, 14, Width - 30, 20));
        }

        protected override void OnShown(EventArgs e)
        {
            base.OnShown(e);
            if (_owner != null && !_owner.IsDisposed)
                Location = new Point(_owner.Left + (_owner.Width - Width) / 2, _owner.Top + 60);
            TopMost = true;
        }

        protected override bool ShowWithoutActivation { get { return true; } }
        protected override CreateParams CreateParams
        {
            get
            {
                CreateParams cp = base.CreateParams;
                cp.ExStyle |= 0x08000000; // WS_EX_NOACTIVATE
                return cp;
            }
        }
    }
}
