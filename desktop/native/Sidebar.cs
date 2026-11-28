// ============================================================================
// Sidebar.cs — 左侧导航栏（自绘）
// ============================================================================
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Windows.Forms;

namespace BMFreeMusic
{
    public sealed class Sidebar : Control
    {
        public readonly List<NavItem> Items = new List<NavItem>();
        public int Selected = 0;

        public sealed class NavItem
        {
            public string Key, Title, Glyph;
            public Action OnSelect;
        }

        public Sidebar()
        {
            SetStyle(ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer |
                     ControlStyles.UserPaint | ControlStyles.ResizeRedraw, true);
            Width = 196;
        }

        public NavItem Add(string key, string title, string glyph, Action onSelect)
        {
            NavItem it = new NavItem { Key = key, Title = title, Glyph = glyph, OnSelect = onSelect };
            Items.Add(it);
            return it;
        }

        const int RowH = 44;
        const int PadTop = 92;

        protected override void OnMouseMove(MouseEventArgs e)
        {
            int idx = IndexAt(e.Y);
            Cursor = idx >= 0 ? Cursors.Hand : Cursors.Default;
            base.OnMouseMove(e);
        }

        int IndexAt(int y)
        {
            if (y < PadTop) return -1;
            int idx = (y - PadTop) / RowH;
            return idx >= 0 && idx < Items.Count ? idx : -1;
        }

        protected override void OnMouseDown(MouseEventArgs e)
        {
            int idx = IndexAt(e.Y);
            if (idx >= 0 && idx != Selected)
            {
                Selected = idx;
                Invalidate();
                var h = Items[idx].OnSelect;
                if (h != null) h();
            }
            base.OnMouseDown(e);
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            Graphics g = e.Graphics;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.TextRenderingHint = System.Drawing.Text.TextRenderingHint.ClearTypeGridFit;
            Palette p = Theme.Current;

            using (var b = new SolidBrush(p.Surface1)) g.FillRectangle(b, 0, 0, Width, Height);
            using (var pen = new Pen(p.OutlineVariant)) g.DrawLine(pen, Width - 1, 0, Width - 1, Height);

            // Logo
            using (var br = new SolidBrush(Theme.CurrentAccent.Strong))
                g.DrawString("BM", Theme.FontH2, br, new PointF(18, 26));
            using (var br = new SolidBrush(p.OnSurface))
                g.DrawString("BM Free Music", Theme.FontBodyLg, br, new PointF(56, 30));
            using (var br = new SolidBrush(p.OnSurfaceMuted))
                g.DrawString("自由音乐播放器", Theme.FontCaption, br, new PointF(56, 48));

            // 导航项
            for (int i = 0; i < Items.Count; i++)
            {
                NavItem it = Items[i];
                int y = PadTop + i * RowH;
                Rectangle row = new Rectangle(10, y, Width - 20, RowH - 6);
                bool active = i == Selected;
                if (active)
                {
                    Theme.FillRound(g, row, 12, Theme.CurrentAccent.ContainerFor(p.Dark));
                }
                Color fg = active ? Theme.CurrentAccent.OnContainerFor(p.Dark) : p.OnSurfaceVariant;
                using (var br = new SolidBrush(fg))
                {
                    SizeF sz = g.MeasureString(it.Glyph, Theme.FontBodyLg);
                    g.DrawString(it.Glyph, Theme.FontBodyLg, br,
                        new RectangleF(row.X + 12, row.Y + (row.Height - sz.Height) / 2, sz.Width, sz.Height));
                    g.DrawString(it.Title, Theme.FontBodyLg, br,
                        new RectangleF(row.X + 40, row.Y + (row.Height - sz.Height) / 2, row.Width - 48, sz.Height));
                }
            }

            // 底部：仓库地址
            using (var br = new SolidBrush(p.OnSurfaceMuted))
                g.DrawString("github.com/90dzdbm", Theme.FontCaption, br, new PointF(18, Height - 40));
            using (var br = new SolidBrush(p.OnSurfaceMuted))
                g.DrawString("BMFreeMusic", Theme.FontCaption, br, new PointF(18, Height - 24));
        }
    }
}
