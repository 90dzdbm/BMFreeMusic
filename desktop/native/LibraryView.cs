// ============================================================================
// LibraryView.cs — 音乐库（收藏 + 自建歌单）
// ============================================================================
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Windows.Forms;

namespace BMFreeMusic
{
    public sealed class LibraryView : ViewBase
    {
        TrackList _liked;
        Label _status;

        public LibraryView(MainForm host) : base(host)
        {
            Rebuild();
        }

        protected override void Build()
        {
            int w = ContentWidth;

            // 我的歌单
            Panel pl = Block(240);
            Label pll = Text("我的歌单", Theme.FontH1, Theme.Current.OnSurface, 24, 8, 400);
            pl.Controls.Add(pll);
            Button nb = Btn("+ 新建歌单", 24, 44, 120, 34, true);
            nb.Click += delegate { Host.CreatePlaylist(); };
            pl.Controls.Add(nb);

            int x = 160;
            var playlists = Store.State.playlists;
            for (int i = 0; i < playlists.Count && x < w - 180; i++)
            {
                Playlist p = playlists[i];
                CardPanel c = new CardPanel
                {
                    Title = p.Name,
                    Subtitle = p.Tracks.Count + " 首",
                    Cover = p.Cover,
                    Location = new Point(x, 40),
                    Size = new Size(160, 170)
                };
                string pid = p.Id;
                c.OnClickAction = delegate { Host.OpenLocalPlaylist(pid); };
                pl.Controls.Add(c);
                x += 176;
            }

            // 收藏
            Panel fp = Block(460);
            Label fl = Text("我喜欢的音乐", Theme.FontH1, Theme.Current.OnSurface, 24, 8, 400);
            fp.Controls.Add(fl);
            _status = Text("共 " + Store.State.liked.Count + " 首", Theme.FontCaption, Theme.Current.OnSurfaceMuted, 240, 16, 300);
            fp.Controls.Add(_status);

            _liked = new TrackList();
            _liked.SetBounds(24, 44, w - 48, 400);
            _liked.Items = new List<Track>(Store.State.liked);
            _liked.OnPlay += delegate(Track t) { Host.PlayTrack(t, _liked.Items); };
            fp.Controls.Add(_liked);
        }
    }
}
