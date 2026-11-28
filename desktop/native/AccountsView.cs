// ============================================================================
// AccountsView.cs — 账号绑定（粘贴 Cookie）
// ============================================================================
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Windows.Forms;

namespace BMFreeMusic
{
    public sealed class AccountsView : ViewBase
    {
        public AccountsView(MainForm host) : base(host)
        {
            Rebuild();
        }

        protected override void Build()
        {
            int w = ContentWidth;

            Panel head = Block(90);
            Label h = Text("账号绑定", Theme.FontDisplay, Theme.Current.OnSurface, 24, 20, 500);
            head.Controls.Add(h);
            Label tip = Text("绑定后可以读取「我喜欢的音乐」与私人歌单。Cookie 存在本机，不会上传到任何服务器。",
                Theme.FontCaption, Theme.Current.OnSurfaceMuted, 24, 58, w - 48);
            head.Controls.Add(tip);

            var bindable = new List<string>();
            foreach (var kv in SourceInfo.All)
                if (kv.Key != "local" && !kv.Value.Aggregator) bindable.Add(kv.Key);

            int y = 0;
            foreach (var key in bindable)
            {
                SourceInfo si = SourceInfo.Of(key);
                Account acc = Store.GetAccount(key);

                Panel row = Block(96);
                row.Height = 88;

                Panel dot = new Panel();
                dot.Location = new Point(24, 22);
                dot.Size = new Size(40, 40);
                dot.BackColor = si.Color;
                dot.Paint += delegate(object s, PaintEventArgs e)
                {
                    var g = e.Graphics;
                    g.SmoothingMode = System.Drawing.Drawing2D.SmoothingMode.AntiAlias;
                    Theme.FillRound(g, new Rectangle(0, 0, 40, 40), 12, si.Color);
                    TextRenderer.DrawText(g, si.Logo, Theme.FontH3, new Rectangle(0, 0, 40, 40), Color.White,
                        TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter);
                };
                row.Controls.Add(dot);

                Label name = Text(si.Name, Theme.FontH2, Theme.Current.OnSurface, 80, 20, 260);
                row.Controls.Add(name);

                if (acc != null && !string.IsNullOrEmpty(acc.Cookie))
                {
                    Label st = Text("已绑定" + (string.IsNullOrEmpty(acc.Nickname) ? "" : " · " + acc.Nickname),
                        Theme.FontBody, Theme.Current.Success, 80, 50, 300);
                    row.Controls.Add(st);
                    Label upd = Text("更新于 " + DateTimeOffset.FromUnixTimeMilliseconds(acc.UpdatedAt).ToLocalTime().ToString("yyyy-MM-dd HH:mm"),
                        Theme.FontCaption, Theme.Current.OnSurfaceMuted, 300, 52, 300);
                    row.Controls.Add(upd);

                    Button unb = Btn("解绑", w - 130, 26, 100, 32, false);
                    string k = key;
                    unb.Click += delegate
                    {
                        Store.ClearAccount(k);
                        Toast.Show(Host, "已解绑 " + si.Name);
                        Rebuild();
                    };
                    row.Controls.Add(unb);

                    Button upd2 = Btn("更新 Cookie", w - 250, 26, 110, 32, false);
                    upd2.Click += delegate { BindDialog(si); };
                    row.Controls.Add(upd2);
                }
                else
                {
                    Label st = Text("未绑定", Theme.FontBody, Theme.Current.OnSurfaceMuted, 80, 50, 300);
                    row.Controls.Add(st);

                    Button bind = Btn("绑定账号", w - 130, 26, 100, 32, true);
                    bind.Click += delegate { BindDialog(si); };
                    row.Controls.Add(bind);
                }

                y += 92;
            }
        }

        void BindDialog(SourceInfo si)
        {
            using (Form dlg = new Form())
            {
                dlg.Text = "绑定 " + si.Name;
                dlg.StartPosition = FormStartPosition.CenterParent;
                dlg.FormBorderStyle = FormBorderStyle.FixedDialog;
                dlg.MinimizeBox = false;
                dlg.MaximizeBox = false;
                dlg.ClientSize = new Size(560, 320);
                dlg.BackColor = Theme.Current.Surface;

                Label l1 = new Label();
                l1.Text = "在浏览器登录 " + si.Name + "，复制整段 Cookie 粘贴到下面：";
                l1.Font = Theme.FontBody;
                l1.ForeColor = Theme.Current.OnSurface;
                l1.Location = new Point(16, 16);
                l1.Size = new Size(520, 22);
                l1.BackColor = Theme.Current.Surface;
                dlg.Controls.Add(l1);

                Label l2 = new Label();
                l2.Text = "获取方法：登录后按 F12 → Network → 刷新页面 → 任意请求 → Headers → 复制 request headers 里的 cookie";
                l2.Font = Theme.FontCaption;
                l2.ForeColor = Theme.Current.OnSurfaceMuted;
                l2.Location = new Point(16, 42);
                l2.Size = new Size(520, 32);
                l2.BackColor = Theme.Current.Surface;
                dlg.Controls.Add(l2);

                TextBox tb = new TextBox();
                tb.Multiline = true;
                tb.ScrollBars = ScrollBars.Vertical;
                tb.Location = new Point(16, 80);
                tb.Size = new Size(528, 160);
                tb.Font = Theme.FontMono;
                tb.BorderStyle = BorderStyle.FixedSingle;
                tb.BackColor = Theme.Current.Surface2;
                tb.ForeColor = Theme.Current.OnSurface;
                dlg.Controls.Add(tb);

                TextBox nick = new TextBox();
                nick.Location = new Point(16, 254);
                nick.Size = new Size(280, 26);
                nick.Font = Theme.FontBody;
                nick.BorderStyle = BorderStyle.FixedSingle;
                nick.BackColor = Theme.Current.Surface2;
                nick.ForeColor = Theme.Current.OnSurface;
                dlg.Controls.Add(nick);

                Button ok = new Button();
                ok.Text = "保存";
                ok.Location = new Point(430, 250);
                ok.Size = new Size(114, 32);
                ok.FlatStyle = FlatStyle.Flat;
                ok.FlatAppearance.BorderSize = 0;
                ok.BackColor = Theme.Current.Primary;
                ok.ForeColor = Theme.Current.OnPrimary;
                ok.Cursor = Cursors.Hand;
                ok.Click += delegate
                {
                    string cookie = (tb.Text ?? "").Trim();
                    if (cookie.Length == 0)
                    {
                        MessageBox.Show("请先粘贴 Cookie", si.Name, MessageBoxButtons.OK, MessageBoxIcon.Warning);
                        return;
                    }
                    Store.SetAccount(si.Key, cookie, (nick.Text ?? "").Trim());
                    dlg.Close();
                    Toast.Show(Host, si.Name + " 已绑定");
                    Rebuild();
                };
                dlg.Controls.Add(ok);

                dlg.ShowDialog(this);
            }
        }
    }
}
