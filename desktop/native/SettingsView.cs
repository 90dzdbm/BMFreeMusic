// ============================================================================
// SettingsView.cs — 设置（外观 / 音源 / 播放 / 数据）
// ============================================================================
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Linq;
using System.Windows.Forms;

namespace BMFreeMusic
{
    public sealed class SettingsView : ViewBase
    {
        public SettingsView(MainForm host) : base(host)
        {
            Rebuild();
        }

        protected override void Build()
        {
            int w = ContentWidth;

            /* ── 外观 ── */
            Panel ap = Block(250);
            Label ah = Text("外观", Theme.FontH1, Theme.Current.OnSurface, 24, 10, 300);
            ap.Controls.Add(ah);

            Label tl = Text("主题", Theme.FontBody, Theme.Current.OnSurfaceVariant, 24, 52, 100);
            ap.Controls.Add(tl);
            ComboBox theme = new ComboBox();
            theme.DropDownStyle = ComboBoxStyle.DropDownList;
            theme.Location = new Point(140, 48);
            theme.Size = new Size(200, 28);
            theme.Font = Theme.FontBody;
            theme.Items.AddRange(new object[] { "跟随系统", "浅色", "深色" });
            theme.SelectedIndex = Store.State.settings.theme == "dark" ? 2 : (Store.State.settings.theme == "light" ? 1 : 0);
            theme.SelectedIndexChanged += delegate
            {
                string v = theme.SelectedIndex == 2 ? "dark" : (theme.SelectedIndex == 1 ? "light" : "system");
                Store.SetSettings(delegate(Settings s) { s.theme = v; });
                Host.ApplyTheme();
            };
            ap.Controls.Add(theme);

            Label al = Text("强调色", Theme.FontBody, Theme.Current.OnSurfaceVariant, 24, 92, 100);
            ap.Controls.Add(al);
            int ax = 140;
            foreach (var key in Theme.AccentOrder)
            {
                Accent ac = Theme.AccentOf(key);
                Panel sw = new Panel();
                sw.Location = new Point(ax, 88);
                sw.Size = new Size(34, 34);
                sw.Cursor = Cursors.Hand;
                sw.Tag = key;
                sw.BackColor = ac.Strong;
                sw.Paint += delegate(object s, PaintEventArgs e)
                {
                    var g = e.Graphics;
                    g.SmoothingMode = System.Drawing.Drawing2D.SmoothingMode.AntiAlias;
                    Theme.FillRound(g, new Rectangle(0, 0, 34, 34), 17, ac.Strong);
                    if (Store.State.settings.accent == key)
                        using (var pen = new Pen(Theme.Current.OnSurface, 2))
                            g.DrawEllipse(pen, 2, 2, 30, 30);
                };
                string k = key;
                sw.Click += delegate
                {
                    Store.SetSettings(delegate(Settings s) { s.accent = k; });
                    Host.ApplyTheme();
                    Rebuild();
                };
                ap.Controls.Add(sw);
                ax += 42;
            }

            CheckBox ly = new CheckBox();
            ly.Text = "在播放条显示歌词";
            ly.Checked = Store.State.settings.showLyrics;
            ly.Font = Theme.FontBody;
            ly.ForeColor = Theme.Current.OnSurfaceVariant;
            ly.AutoSize = true;
            ly.Location = new Point(24, 140);
            ly.BackColor = Theme.Current.Surface;
            ly.CheckedChanged += delegate
            {
                bool v = ly.Checked;
                Store.SetSettings(delegate(Settings s) { s.showLyrics = v; });
            };
            ap.Controls.Add(ly);

            Label anim = Text("动画效果：" + (Store.State.settings.animations ? "开" : "关"), Theme.FontCaption,
                Theme.Current.OnSurfaceMuted, 24, 176, 300);
            ap.Controls.Add(anim);

            /* ── 音源 ── */
            Panel sp = Block(300);
            Label sh = Text("音源", Theme.FontH1, Theme.Current.OnSurface, 24, 10, 300);
            sp.Controls.Add(sh);
            Label st = Text("勾选后才会参与搜索与迁移", Theme.FontCaption, Theme.Current.OnSurfaceMuted, 140, 16, 400);
            sp.Controls.Add(st);

            int sx = 24, sy = 48;
            foreach (var kv in SourceInfo.All)
            {
                if (kv.Key == "local") continue;
                CheckBox cb = new CheckBox();
                cb.Text = kv.Value.Name;
                cb.Checked = Store.State.settings.enabledSources.Contains(kv.Key);
                cb.Font = Theme.FontBody;
                cb.ForeColor = Theme.Current.OnSurfaceVariant;
                cb.AutoSize = true;
                cb.Location = new Point(sx, sy);
                cb.BackColor = Theme.Current.Surface;
                string key = kv.Key;
                cb.CheckedChanged += delegate
                {
                    bool v = cb.Checked;
                    Store.SetSettings(delegate(Settings s)
                    {
                        if (v) { if (!s.enabledSources.Contains(key)) s.enabledSources.Add(key); }
                        else s.enabledSources.Remove(key);
                    });
                };
                sp.Controls.Add(cb);
                sx += 170;
                if (sx > w - 170) { sx = 24; sy += 30; }
            }

            /* ── 播放 ── */
            Panel pp = Block(250);
            Label ph = Text("播放", Theme.FontH1, Theme.Current.OnSurface, 24, 10, 300);
            pp.Controls.Add(ph);

            Label ql = Text("音质", Theme.FontBody, Theme.Current.OnSurfaceVariant, 24, 52, 100);
            pp.Controls.Add(ql);
            ComboBox q = new ComboBox();
            q.DropDownStyle = ComboBoxStyle.DropDownList;
            q.Location = new Point(140, 48);
            q.Size = new Size(200, 28);
            q.Font = Theme.FontBody;
            q.Items.AddRange(new object[] { "标准", "较高", "极高", "无损" });
            q.SelectedIndex = Store.State.settings.quality == "exhigh" ? 2 :
                             (Store.State.settings.quality == "lossless" ? 3 :
                             (Store.State.settings.quality == "higher" ? 1 : 0));
            q.SelectedIndexChanged += delegate
            {
                string v = q.SelectedIndex == 3 ? "lossless" : (q.SelectedIndex == 2 ? "exhigh" :
                          (q.SelectedIndex == 1 ? "higher" : "standard"));
                Store.SetSettings(delegate(Settings s) { s.quality = v; });
            };
            pp.Controls.Add(q);

            CheckBox an = new CheckBox();
            an.Text = "自动播放下一首";
            an.Checked = Store.State.settings.autoNext;
            an.Font = Theme.FontBody;
            an.ForeColor = Theme.Current.OnSurfaceVariant;
            an.AutoSize = true;
            an.Location = new Point(24, 96);
            an.BackColor = Theme.Current.Surface;
            an.CheckedChanged += delegate
            {
                bool v = an.Checked;
                Store.SetSettings(delegate(Settings s) { s.autoNext = v; });
            };
            pp.Controls.Add(an);

            CheckBox sf = new CheckBox();
            sf.Text = "随机播放";
            sf.Checked = Store.State.settings.shuffle;
            sf.Font = Theme.FontBody;
            sf.ForeColor = Theme.Current.OnSurfaceVariant;
            sf.AutoSize = true;
            sf.Location = new Point(24, 128);
            sf.BackColor = Theme.Current.Surface;
            sf.CheckedChanged += delegate
            {
                bool v = sf.Checked;
                Store.SetSettings(delegate(Settings s) { s.shuffle = v; });
                Host.ApplyPlayerPrefs();
            };
            pp.Controls.Add(sf);

            Label sl = Text("搜索结果上限", Theme.FontBody, Theme.Current.OnSurfaceVariant, 24, 166, 140);
            pp.Controls.Add(sl);
            NumericUpDown nu = new NumericUpDown();
            nu.Location = new Point(180, 162);
            nu.Size = new Size(90, 26);
            nu.Minimum = 5;
            nu.Maximum = 100;
            nu.Value = Math.Max(5, Math.Min(100, Store.State.settings.searchLimit));
            nu.Font = Theme.FontBody;
            nu.ValueChanged += delegate
            {
                int v = (int)nu.Value;
                Store.SetSettings(delegate(Settings s) { s.searchLimit = v; });
            };
            pp.Controls.Add(nu);

            /* ── 数据 ── */
            Panel dp = Block(220);
            Label dh = Text("数据", Theme.FontH1, Theme.Current.OnSurface, 24, 10, 300);
            dp.Controls.Add(dh);
            Label dp2 = Text("状态文件：" + Store.StatePath, Theme.FontCaption, Theme.Current.OnSurfaceMuted, 24, 48, w - 48);
            dp.Controls.Add(dp2);

            Button exp = Btn("导出数据", 24, 84, 120, 34, false);
            exp.Click += delegate { Export(); };
            dp.Controls.Add(exp);

            Button imp = Btn("导入数据", 160, 84, 120, 34, false);
            imp.Click += delegate { Import(); };
            dp.Controls.Add(imp);

            Button rst = Btn("重置全部数据", 296, 84, 140, 34, false);
            rst.Click += delegate
            {
                if (MessageBox.Show("确定要清空所有本地数据吗？\n收藏、歌单、搜索历史都会被删除。",
                    "重置", MessageBoxButtons.YesNo, MessageBoxIcon.Warning) != DialogResult.Yes) return;
                Store.ResetAll();
                Host.ApplyTheme();
                Rebuild();
                Toast.Show(Host, "已重置");
            };
            dp.Controls.Add(rst);

            Label about = Text("BM Free Music v1.2.2 · 原生 Windows x86 版本\nhttps://github.com/90dzdbm/BMFreeMusic",
                Theme.FontCaption, Theme.Current.OnSurfaceMuted, 24, 140, w - 48);
            about.Height = 36;
            dp.Controls.Add(about);
        }

        void Export()
        {
            using (SaveFileDialog sfd = new SaveFileDialog())
            {
                sfd.Filter = "JSON 文件|*.json";
                sfd.FileName = "bmfreemusic-data-" + DateTime.Now.ToString("yyyyMMdd-HHmm") + ".json";
                if (sfd.ShowDialog(this) != DialogResult.OK) return;
                try
                {
                    System.IO.File.WriteAllText(sfd.FileName, Store.ExportJson(), System.Text.Encoding.UTF8);
                    Toast.Show(Host, "已导出到 " + sfd.FileName);
                }
                catch (Exception e) { Toast.Show(Host, "导出失败：" + e.Message); }
            }
        }

        void Import()
        {
            using (OpenFileDialog ofd = new OpenFileDialog())
            {
                ofd.Filter = "JSON 文件|*.json";
                if (ofd.ShowDialog(this) != DialogResult.OK) return;
                try
                {
                    string json = System.IO.File.ReadAllText(ofd.FileName, System.Text.Encoding.UTF8);
                    string err;
                    if (!Store.ImportJson(json, true, out err))
                    {
                        Toast.Show(Host, "导入失败：" + err);
                        return;
                    }
                    Rebuild();
                    Toast.Show(Host, "导入完成");
                }
                catch (Exception e) { Toast.Show(Host, "导入失败：" + e.Message); }
            }
        }
    }
}
