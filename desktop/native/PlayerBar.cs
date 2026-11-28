// ============================================================================
// PlayerBar.cs — 底部播放条（Material 3 风格，全自绘）
//
// 布局：
//   [封面 56] [歌名/歌手]        [进度条 ────────────] [上一首][播放][下一首] [音量]
//   进度条贴在播放条最上方，鼠标可点击/拖动跳转
// ============================================================================
using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Windows.Forms;

namespace BMFreeMusic
{
    public sealed class PlayerBar : Control
    {
        public Player Player;
        public Action OnToggleLyrics;
        public Action OnToggleTheme;

        bool _dragging;
        bool _hoverVolume;
        bool _hoverPlay;

        // 命中区
        Rectangle _progressBar, _playBtn, _prevBtn, _nextBtn, _volumeBar, _lyricBtn, _themeBtn;

        public PlayerBar()
        {
            SetStyle(ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer |
                     ControlStyles.UserPaint | ControlStyles.ResizeRedraw, true);
            BackColor = Theme.Current.Surface1;
            Height = 92;
        }

        void Layout()
        {
            int pad = 16;
            int cy = Height - 44;
            _playBtn = new Rectangle(Width - 300, cy - 22, 44, 44);
            _prevBtn = new Rectangle(_playBtn.X - 52, cy - 16, 32, 32);
            _nextBtn = new Rectangle(_playBtn.Right + 8, cy - 16, 32, 32);
            _volumeBar = new Rectangle(Width - 130, cy - 4, 90, 8);
            _lyricBtn = new Rectangle(Width - 360, cy - 16, 30, 32);
            _themeBtn = new Rectangle(Width - 400, cy - 16, 30, 32);
            _progressBar = new Rectangle(pad, 0, Width - pad * 2, 4);
        }

        protected override void OnResize(EventArgs e)
        {
            base.OnResize(e);
            Layout();
        }

        protected override void OnMouseMove(MouseEventArgs e)
        {
            _hoverVolume = _volumeBar.Contains(e.Location);
            _hoverPlay = _playBtn.Contains(e.Location);
            Cursor = (_volumeBar.Contains(e.Location) || _progressBar.Contains(e.Location))
                ? Cursors.Hand : Cursors.Default;
            base.OnMouseMove(e);
        }

        protected override void OnMouseDown(MouseEventArgs e)
        {
            if (_progressBar.Contains(e.Location)) { _dragging = true; SeekTo(e.X); return; }
            if (_playBtn.Contains(e.Location)) { if (Player != null) Player.Toggle(); return; }
            if (_prevBtn.Contains(e.Location)) { MainForm.Instance.OnPrev(); return; }
            if (_nextBtn.Contains(e.Location)) { MainForm.Instance.OnNext(); return; }
            if (_volumeBar.Contains(e.Location)) { SetVolume(e.X); return; }
            if (_lyricBtn.Contains(e.Location)) { if (OnToggleLyrics != null) OnToggleLyrics(); return; }
            if (_themeBtn.Contains(e.Location)) { if (OnToggleTheme != null) OnToggleTheme(); return; }
            base.OnMouseDown(e);
        }

        protected override void OnMouseUp(MouseEventArgs e)
        {
            if (_dragging) { _dragging = false; return; }
            base.OnMouseUp(e);
        }

        void SeekTo(int x)
        {
            if (Player == null || Player.Duration <= 0) return;
            float pct = (x - _progressBar.X) / (float)_progressBar.Width;
            if (pct < 0) pct = 0; if (pct > 1) pct = 1;
            Player.Seek((long)(pct * Player.Duration));
        }

        void SetVolume(int x)
        {
            if (Player == null) return;
            float pct = (x - _volumeBar.X) / (float)_volumeBar.Width;
            if (pct < 0) pct = 0; if (pct > 1) pct = 1;
            Player.Volume = pct;
            Store.SetSettings(delegate(Settings s) { s.volume = pct; s.muted = false; });
        }

        /* ---------------- 绘制 ---------------- */
        protected override void OnPaint(PaintEventArgs e)
        {
            Graphics g = e.Graphics;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.TextRenderingHint = System.Drawing.Text.TextRenderingHint.ClearTypeGridFit;
            Palette p = Theme.Current;
            Layout();

            // 背景
            using (var b = new SolidBrush(p.Surface1)) g.FillRectangle(b, 0, 0, Width, Height);
            using (var pen = new Pen(p.OutlineVariant))
                g.DrawLine(pen, 0, 0, Width, 0);

            // 进度条
            long pos = Player != null ? Player.Position : 0;
            long dur = Player != null ? Player.Duration : 0;
            float pct = dur > 0 ? Math.Min(1f, pos / (float)dur) : 0;
            Rectangle track = new Rectangle(_progressBar.X, 0, _progressBar.Width, 4);
            using (var b = new SolidBrush(p.OutlineVariant)) g.FillRectangle(b, track);
            if (pct > 0)
                using (var b = new SolidBrush(p.Primary))
                    g.FillRectangle(b, new Rectangle(track.X, 0, (int)(track.Width * pct), 4));

            // 封面
            int cs = 56;
            Rectangle cr = new Rectangle(16, 22, cs, cs);
            Track t = Player != null ? Player.Current : null;
            var cover = t != null ? ImageCache.Get(t.Cover) : null;
            if (cover != null) g.DrawImage(cover, cr);
            else
            {
                Theme.FillRound(g, cr, 10, p.Surface3);
                using (var br = new SolidBrush(p.OnSurfaceMuted))
                    g.DrawString("♪", Theme.FontDisplay, br, new RectangleF(cr.X, cr.Y + 12, cr.Width, cs));
            }

            // 歌名 / 歌手 / 当前歌词
            float tx = cr.Right + 14;
            float tw = Math.Max(120, _progressBar.Width / 2 - 40);
            string name = t != null ? t.Name : "未在播放";
            string artist = t != null ? t.Artist : "选一首歌开始吧";
            using (var br = new SolidBrush(p.OnSurface))
                g.DrawString(Theme.FitText(g, name, Theme.FontBodyLg, tw), Theme.FontBodyLg, br,
                    new RectangleF(tx, 24, tw, 20));
            using (var br = new SolidBrush(p.OnSurfaceMuted))
                g.DrawString(Theme.FitText(g, artist, Theme.FontCaption, tw), Theme.FontCaption, br,
                    new RectangleF(tx, 45, tw, 16));

            if (Player != null && Store.State.settings.showLyrics && Player.Lyrics.Lines.Count > 0)
            {
                string line = Player.Lyrics.CurrentLine(pos);
                if (!string.IsNullOrEmpty(line))
                    using (var br = new SolidBrush(p.Primary))
                        g.DrawString(Theme.FitText(g, line, Theme.FontCaption, tw), Theme.FontCaption, br,
                            new RectangleF(tx, 62, tw, 16));
            }

            // 时间
            string timeStr = Fmt(pos) + " / " + Fmt(dur);
            using (var br = new SolidBrush(p.OnSurfaceMuted))
            {
                SizeF sz = g.MeasureString(timeStr, Theme.FontCaption);
                g.DrawString(timeStr, Theme.FontCaption, br,
                    new RectangleF(_playBtn.X - 160, Height - 30, sz.Width + 4, 16));
            }

            // 歌词按钮
            DrawRoundIcon(g, _lyricBtn, "词", p, false);
            // 主题按钮
            DrawRoundIcon(g, _themeBtn, p.Dark ? "亮" : "暗", p, false);

            // 上一个 / 下一个
            DrawRoundIcon(g, _prevBtn, "◀", p, false);
            DrawRoundIcon(g, _nextBtn, "▶", p, false);

            // 播放按钮
            bool playing = Player != null && Player.State == PlayerState.Playing;
            Rectangle pb = new Rectangle(_playBtn.X, _playBtn.Y, _playBtn.Width, _playBtn.Height);
            if (_hoverPlay) Theme.StateLayer(g, pb, 22, Theme.CurrentAccent, p.Dark, 0.12f);
            using (var b = new SolidBrush(p.Primary)) g.FillEllipse(b, pb);
            using (var br = new SolidBrush(p.OnPrimary))
            {
                string sym = playing ? "❚❚" : "▶";
                SizeF sz = g.MeasureString(sym, Theme.FontH3);
                g.DrawString(sym, Theme.FontH3, br,
                    new RectangleF(pb.X + (pb.Width - sz.Width) / 2, pb.Y + (pb.Height - sz.Height) / 2 - 1, sz.Width, sz.Height));
            }

            // 音量
            Rectangle vr = new Rectangle(_volumeBar.X, _volumeBar.Y, _volumeBar.Width, _volumeBar.Height);
            using (var b = new SolidBrush(p.OutlineVariant)) g.FillRectangle(b, vr);
            double vol = Player != null ? Player.Volume : 0.8;
            bool muted = Player != null && Player.Muted;
            using (var b = new SolidBrush(muted ? p.OnSurfaceMuted : p.Primary))
                g.FillRectangle(b, new Rectangle(vr.X, vr.Y, (int)(vr.Width * vol), vr.Height));
            using (var br = new SolidBrush(p.OnSurfaceMuted))
                g.DrawString(muted ? "静" : "♪", Theme.FontCaption, br,
                    new RectangleF(Width - 172, Height - 30, 40, 16));
        }

        void DrawRoundIcon(Graphics g, Rectangle r, string text, Palette p, bool filled)
        {
            if (filled)
            {
                using (var b = new SolidBrush(p.Primary)) g.FillEllipse(b, r);
                using (var br = new SolidBrush(p.OnPrimary)) text = text;
            }
            else using (var br = new SolidBrush(p.OnSurfaceVariant))
            {
                SizeF sz = g.MeasureString(text, Theme.FontBodyLg);
                g.DrawString(text, Theme.FontBodyLg, br,
                    new RectangleF(r.X + (r.Width - sz.Width) / 2, r.Y + (r.Height - sz.Height) / 2 - 1, sz.Width, sz.Height));
            }
        }

        static string Fmt(long ms)
        {
            if (ms < 0) ms = 0;
            long total = ms / 1000;
            return (total / 60) + ":" + (total % 60).ToString("00");
        }
    }
}
