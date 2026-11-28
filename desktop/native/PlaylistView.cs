// ============================================================================
// PlaylistView.cs — 歌单详情（远端歌单 / 本地歌单）
// ============================================================================
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Threading;
using System.Windows.Forms;

namespace BMFreeMusic
{
    public sealed class PlaylistView : ViewBase
    {
        TrackList _list;
        Label _title;
        Label _meta;
        List<Track> _tracks = new List<Track>();
        bool _local;
        string _localId;

        public PlaylistView(MainForm host) : base(host)
        {
            Rebuild();
        }

        protected override void Build()
        {
            int w = ContentWidth;

            Panel head = Block(120);
            _title = Text("歌单", Theme.FontDisplay, Theme.Current.OnSurface, 24, 22, w - 48);
            head.Controls.Add(_title);
            _meta = Text("", Theme.FontBody, Theme.Current.OnSurfaceMuted, 24, 62, w - 48);
            head.Controls.Add(_meta);

            Panel b = Block(520);
            _list = new TrackList();
            _list.SetBounds(24, 20, w - 48, 480);
            _list.OnPlay += delegate(Track t) { Host.PlayTrack(t, _list.Items); };
            b.Controls.Add(_list);
        }

        /// <summary>打开远端歌单（后台读取）</summary>
        public void OpenRemote(string source, string id)
        {
            _local = false;
            _title.Text = "正在读取歌单…";
            _meta.Text = "";
            _list.SetItems(new List<Track>());

            Thread th = new Thread(delegate()
            {
                try
                {
                    RemotePlaylist pl = Sources.GetPlaylist(source, id);
                    Host.BeginInvoke(new Action(delegate()
                    {
                        _tracks = pl.Tracks;
                        _title.Text = pl.Name;
                        _meta.Text = SourceInfo.Of(source).Name + " · " + pl.Tracks.Count + " 首";
                        _list.SetItems(_tracks);
                    }));
                }
                catch (Exception e)
                {
                    Host.BeginInvoke(new Action(delegate()
                    {
                        _title.Text = "读取失败";
                        _meta.Text = e.Message;
                    }));
                }
            });
            th.IsBackground = true;
            th.Start();
        }

        /// <summary>打开本地歌单</summary>
        public void OpenLocal(string id)
        {
            _local = true;
            _localId = id;
            Playlist pl = Store.GetPlaylist(id);
            if (pl == null)
            {
                _title.Text = "歌单不存在";
                _meta.Text = "";
                _list.SetItems(new List<Track>());
                return;
            }
            _tracks = pl.Tracks;
            _title.Text = pl.Name;
            _meta.Text = "本地歌单 · " + pl.Tracks.Count + " 首";
            _list.SetItems(_tracks);
        }
    }
}
