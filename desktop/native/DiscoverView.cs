// ============================================================================
// DiscoverView.cs — 发现页
// ============================================================================
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Windows.Forms;

namespace BMFreeMusic
{
    public sealed class DiscoverView : ViewBase
    {
        readonly List<CardPanel> _cards = new List<CardPanel>();

        public DiscoverView(MainForm host) : base(host)
        {
            Rebuild();
        }

        protected override void Build()
        {
            _cards.Clear();
            int w = ContentWidth;

            // Hero
            Panel hero = Block(150);
            hero.Width = w;
            Label t = Text("聚合九大平台，随心搜索", Theme.FontDisplay, Theme.Current.OnSurface, 24, 26, w - 48);
            hero.Controls.Add(t);
            Label s = Text("网易云 · QQ音乐 · 酷狗 · 酷我 · 咪咕 · B站 · 歌曲宝 · 下歌宝 · 歌曲海\n支持账号绑定、外部歌单一键迁移、亮暗双主题",
                Theme.FontBody, Theme.Current.OnSurfaceMuted, 24, 66, w - 48);
            s.Height = 44;
            hero.Controls.Add(s);

            // 榜单
            Label bl = Text("音乐榜单", Theme.FontH1, Theme.Current.OnSurface, 24, 8, 400);
            Panel blk = Block(300);
            blk.Controls.Add(bl);
            int x = 24;
            foreach (var kv in Sources.TopLists)
            {
                CardPanel c = new CardPanel
                {
                    Title = kv.Value,
                    Subtitle = "网易云音乐 · 榜单",
                    Location = new Point(x, 44),
                    Size = new Size(170, 210)
                };
                c.OnClickAction = delegate { Host.OpenPlaylist("netease", kv.Key); };
                blk.Controls.Add(c);
                _cards.Add(c);
                x += 190;
                if (x > w - 190) break;
            }

            // 快速入口
            Label fl = Text("快速入口", Theme.FontH1, Theme.Current.OnSurface, 24, 8, 400);
            Panel flk = Block(190);
            flk.Controls.Add(fl);
            string[,] quick =
            {
                { "歌单迁移", "把外部歌单一键搬到本地", "迁" },
                { "音乐库", "收藏与自建歌单", "库" },
                { "账号绑定", "绑定平台 Cookie 解锁更多", "绑" },
                { "搜索", "跨平台同时搜索", "搜" }
            };
            x = 24;
            for (int i = 0; i < quick.GetLength(0); i++)
            {
                CardPanel c = new CardPanel
                {
                    Title = quick[i, 0],
                    Subtitle = quick[i, 1],
                    Location = new Point(x, 44),
                    Size = new Size(220, 120)
                };
                string key = quick[i, 0];
                c.OnClickAction = delegate { Host.Navigate(key); };
                flk.Controls.Add(c);
                _cards.Add(c);
                x += 240;
                if (x > w - 240) break;
            }

            // 最近播放
            Panel rk = Block(360);
            Label rl = Text("最近播放", Theme.FontH1, Theme.Current.OnSurface, 24, 8, 400);
            rk.Controls.Add(rl);
            TrackList tl = new TrackList();
            tl.SetBounds(24, 44, w - 48, 300);
            tl.Items = new List<Track>(Store.State.recent);
            tl.OnPlay += delegate(Track t) { Host.PlayTrack(t); };
            rk.Controls.Add(tl);
        }
    }
}
