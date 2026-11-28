// ============================================================================
// SearchView.cs — 搜索页
// ============================================================================
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Linq;
using System.Threading;
using System.Windows.Forms;

namespace BMFreeMusic
{
    public sealed class SearchView : ViewBase
    {
        TrackList _list;
        Label _status;
        ComboBox _source;
        int _gen;

        public SearchView(MainForm host) : base(host)
        {
            Rebuild();
        }

        protected override void Build()
        {
            int w = ContentWidth;

            Panel top = Block(56);
            Label l = Text("搜索范围", Theme.FontBody, Theme.Current.OnSurfaceVariant, 24, 18, 90);
            top.Controls.Add(l);

            _source = new ComboBox();
            _source.DropDownStyle = ComboBoxStyle.DropDownList;
            _source.Font = Theme.FontBody;
            _source.Location = new Point(120, 14);
            _source.Size = new Size(220, 28);
            _source.Items.Add("全部已启用音源");
            // 去重：enabledSources 历史上会重复，下拉里不能出现同一个源好几遍
            foreach (var key in EnabledSourceKeys())
                _source.Items.Add(SourceInfo.Of(key).Name);
            _source.SelectedIndex = 0;
            top.Controls.Add(_source);

            Label hint = Text("在顶部搜索框输入关键词后回车", Theme.FontCaption, Theme.Current.OnSurfaceMuted, 360, 20, 400);
            top.Controls.Add(hint);

            Panel listBlock = Block(520);
            _status = Text("还没有搜索结果", Theme.FontBody, Theme.Current.OnSurfaceMuted, 24, 8, 600);
            listBlock.Controls.Add(_status);

            _list = new TrackList();
            _list.SetBounds(24, 44, w - 48, 460);
            // 播放时把整份搜索结果作为队列，「下一首」可以连续放
            _list.OnPlay += delegate(Track t) { Host.PlayTrack(t, _list.Items); };
            listBlock.Controls.Add(_list);
        }

        /// <summary>当前启用的音源（去重、过滤非法 key）</summary>
        List<string> EnabledSourceKeys()
        {
            var valid = new HashSet<string>(Sources.AllKeyList);
            var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            var outp = new List<string>();
            foreach (var raw in Store.State.settings.enabledSources)
            {
                if (string.IsNullOrEmpty(raw)) continue;
                string key = raw.Trim().ToLowerInvariant();
                if (!valid.Contains(key)) continue;
                if (!seen.Add(key)) continue;
                outp.Add(key);
            }
            if (outp.Count == 0) outp = new List<string>(Sources.AllKeyList);
            return outp;
        }

        /// <summary>执行搜索（在后台线程里跑，UI 线程刷新）</summary>
        public void DoSearch(string keyword) { DoSearch(keyword, false); }

        /// <summary>执行搜索；autoPlay=true 时自动播放第一条结果（供自检）</summary>
        public void DoSearch(string keyword, bool autoPlay)
        {
            if (string.IsNullOrEmpty(keyword)) return;
            Store.AddSearchHistory(keyword);
            int gen = ++_gen;

            _status.Text = "正在搜索「" + keyword + "」…";
            _status.ForeColor = Theme.Current.OnSurfaceMuted;
            _list.SetItems(new List<Track>());

            Thread th = new Thread(delegate()
            {
                List<string> failures;
                List<string> srcs = EnabledSourceKeys();
                int pick = _source.SelectedIndex - 1;
                if (pick >= 0 && pick < srcs.Count) srcs = new List<string> { srcs[pick] };

                List<Track> res;
                try
                {
                    // 实时回报进度：让用户看到「正在搜 XX」而不是干等
                    Action<string, int, int> prog = delegate(string src, int done, int total)
                    {
                        try
                        {
                            Host.BeginInvoke(new Action(delegate()
                            {
                                if (gen != _gen) return;
                                _status.Text = "正在搜索「" + keyword + "」… (" + done + "/" + total +
                                               " 已完成 " + SourceInfo.Of(src).Short + ")";
                                _status.ForeColor = Theme.Current.OnSurfaceMuted;
                            }));
                        }
                        catch { }
                    };
                    res = Sources.SearchAll(keyword, srcs, Store.State.settings.searchLimit, 1, out failures, prog);
                }
                catch (Exception e)
                {
                    Host.BeginInvoke(new Action(delegate()
                    {
                        _status.Text = "搜索失败：" + e.Message;
                        _status.ForeColor = Theme.Current.Error;
                    }));
                    return;
                }

                Host.BeginInvoke(new Action(delegate()
                {
                    if (gen != _gen) return;
                    if (res.Count == 0)
                    {
                        _status.Text = "没有找到「" + keyword + "」";
                        _status.ForeColor = Theme.Current.OnSurfaceMuted;
                        return;
                    }
                    _status.Text = "找到 " + res.Count + " 首" +
                        (failures != null && failures.Count > 0 ? "（部分音源失败：" + string.Join("；", failures.ToArray()) + "）" : "");
                    _status.ForeColor = Theme.Current.OnSurfaceMuted;
                    _list.SetItems(res);
                    if (autoPlay && res.Count > 0)
                    {
                        try { Host.PlayTrack(res[0], res); } catch (Exception ex) { _status.Text = "自动播放失败：" + ex.Message; }
                    }
                }));
            });
            th.IsBackground = true;
            th.Start();
        }
    }
}
