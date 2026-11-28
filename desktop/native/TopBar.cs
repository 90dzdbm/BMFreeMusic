// ============================================================================
// TopBar.cs — 顶部搜索栏
// ============================================================================
using System;
using System.Drawing;
using System.Windows.Forms;

namespace BMFreeMusic
{
    public sealed class TopBar : Control
    {
        readonly TextBox _box;
        readonly Button _search;
        readonly Panel _pill;
        bool _hoverSearch;

        public event Action<string> OnSearch;

        public TopBar()
        {
            SetStyle(ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer |
                     ControlStyles.UserPaint | ControlStyles.ResizeRedraw, true);
            Height = 64;

            _pill = new Panel();
            _pill.BorderStyle = BorderStyle.FixedSingle;
            _pill.BackColor = Theme.Current.Surface2;
            _pill.ForeColor = Theme.Current.Outline;
            _pill.Font = Theme.FontBodyLg;
            Controls.Add(_pill);

            _box = new TextBox();
            _box.BorderStyle = BorderStyle.None;
            _box.BackColor = Theme.Current.Surface2;
            _box.ForeColor = Theme.Current.OnSurface;
            _box.Font = Theme.FontBodyLg;
            _box.KeyDown += delegate(object s, KeyEventArgs e)
            {
                if (e.KeyCode == Keys.Enter)
                {
                    e.SuppressKeyPress = true;
                    Fire();
                }
            };
            _pill.Controls.Add(_box);

            _search = new Button();
            _search.Text = "搜索";
            _search.FlatStyle = FlatStyle.Flat;
            _search.FlatAppearance.BorderSize = 0;
            _search.Font = Theme.FontBody;
            _search.Cursor = Cursors.Hand;
            _search.BackColor = Theme.Current.Primary;
            _search.ForeColor = Theme.Current.OnPrimary;
            _search.Click += delegate { Fire(); };
            Controls.Add(_search);
        }

        void Fire()
        {
            string q = (_box.Text ?? "").Trim();
            var h = OnSearch;
            if (h != null) h(q);
        }

        public void FocusBox() { _box.Focus(); }

        protected override void OnResize(EventArgs e)
        {
            base.OnResize(e);
            Layout1();
        }

        void Layout1()
        {
            if (_pill == null || _box == null || _search == null) return;
            int w = Math.Max(220, Width - 260);
            _pill.SetBounds(20, 14, w, 36);
            _box.SetBounds(12, 9, w - 24, 22);
            _search.SetBounds(Width - 128, 14, 104, 36);
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            Graphics g = e.Graphics;
            Palette p = Theme.Current;
            using (var b = new SolidBrush(p.Surface)) g.FillRectangle(b, 0, 0, Width, Height);
            using (var pen = new Pen(p.OutlineVariant)) g.DrawLine(pen, 0, Height - 1, Width, Height - 1);

            _pill.BackColor = p.Surface2;
            _pill.ForeColor = p.Outline;
            _box.BackColor = p.Surface2;
            _box.ForeColor = p.OnSurface;
            _search.BackColor = p.Primary;
            _search.ForeColor = p.OnPrimary;
        }
    }
}
