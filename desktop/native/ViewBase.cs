// ============================================================================
// ViewBase.cs — 视图基类
// ============================================================================
using System;
using System.Drawing;
using System.Windows.Forms;

namespace BMFreeMusic
{
    /// <summary>所有内容视图的基类：自带滚动容器与统一背景</summary>
    public abstract class ViewBase : Panel
    {
        public MainForm Host;
        protected Panel Body;

        protected ViewBase(MainForm host)
        {
            Host = host;
            SetStyle(ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer |
                     ControlStyles.UserPaint | ControlStyles.ResizeRedraw, true);
            BackColor = Theme.Current.Surface;
            AutoScroll = false;

            Body = new Panel();
            Body.Dock = DockStyle.Top;
            Body.AutoScroll = true;
            Body.BackColor = Theme.Current.Surface;
            Body.Height = 2000;
            Controls.Add(Body);
        }

        public void Rebuild()
        {
            Body.Controls.Clear();
            SyncHeight();
            Build();
            Body.PerformLayout();
        }

        /// <summary>内容区可用宽度（窗口宽 - 侧栏 196 - 左右留白 48）</summary>
        protected int ContentWidth
        {
            get
            {
                int w = 900;
                try { if (Host != null && Host.ClientSize.Width > 0) w = Host.ClientSize.Width - 196 - 48; }
                catch { }
                if (w < 360) w = 360;
                return w;
            }
        }

        /// <summary>让内容区高度跟随窗口（减去顶栏与播放条）</summary>
        public void SyncHeight()
        {
            int h = 300;
            try
            {
                if (Host != null && Host.ClientSize.Height > 0)
                    h = Host.ClientSize.Height - 64 /*顶栏*/ - 92 /*播放条*/;
            }
            catch { }
            if (h < 200) h = 200;
            Body.Height = h;
        }

        protected abstract void Build();

        /// <summary>添加一个固定高度的区块</summary>
        protected Panel Block(int height)
        {
            Panel p = new Panel();
            p.Dock = DockStyle.Top;
            p.Height = height;
            p.BackColor = Theme.Current.Surface;
            p.AutoScroll = false;
            Body.Controls.Add(p);
            Body.Controls.SetChildIndex(p, 0);
            return p;
        }

        protected Label Text(string s, Font font, Color color, int x, int y, int w)
        {
            Label l = new Label();
            l.Text = s;
            l.Font = font;
            l.ForeColor = color;
            l.Location = new Point(x, y);
            l.Width = w;
            l.Height = (int)(font.Size + 10);
            l.BackColor = Theme.Current.Surface;
            l.AutoSize = false;
            return l;
        }

        protected Panel Surface(int x, int y, int w, int h)
        {
            Panel p = new Panel();
            p.Location = new Point(x, y);
            p.Size = new Size(w, h);
            p.BackColor = Theme.Current.Surface2;
            p.Paint += delegate(object s, PaintEventArgs e)
            {
                var g = e.Graphics;
                g.SmoothingMode = System.Drawing.Drawing2D.SmoothingMode.AntiAlias;
                Theme.FillRound(g, new Rectangle(0, 0, p.Width - 2, p.Height - 2), 14, Theme.Current.Surface2);
                Theme.DrawRound(g, new Rectangle(0, 0, p.Width - 2, p.Height - 2), 14, Theme.Current.OutlineVariant);
            };
            return p;
        }

        protected Button Btn(string caption, int x, int y, int w, int h, bool filled)
        {
            Button b = new Button();
            b.Text = caption;
            b.Location = new Point(x, y);
            b.Size = new Size(w, h);
            b.FlatStyle = FlatStyle.Flat;
            b.FlatAppearance.BorderSize = 0;
            b.Font = Theme.FontBody;
            b.Cursor = Cursors.Hand;
            b.BackColor = filled ? Theme.Current.Primary : Theme.Current.Surface3;
            b.ForeColor = filled ? Theme.Current.OnPrimary : Theme.Current.OnSurfaceVariant;
            b.Paint += delegate(object s, PaintEventArgs e)
            {
                var g = e.Graphics;
                g.SmoothingMode = System.Drawing.Drawing2D.SmoothingMode.AntiAlias;
                Rectangle r = new Rectangle(0, 0, b.Width, b.Height);
                Theme.FillRound(g, r, 10, b.BackColor);
                TextRenderer.DrawText(g, b.Text, b.Font, r, b.ForeColor,
                    TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter);
            };
            return b;
        }
    }
}
