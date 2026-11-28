// ============================================================================
// TransferView.cs — 歌单一键转移（外部歌单 → 本地歌单）
//
// 三步：粘贴链接 → 预览与设置 → 后台迁移
// ============================================================================
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Linq;
using System.Threading;
using System.Windows.Forms;

namespace BMFreeMusic
{
    public sealed class TransferView : ViewBase
    {
        // 步骤 1
        TextBox _urlBox;
        Label _parseStatus;
        // 步骤 2
        Panel _step2;
        TextBox _nameBox;
        ComboBox _modeBox;
        TrackList _preview;
        Label _previewMeta;
        // 步骤 3
        Panel _step3;
        ProgressBar _bar;
        Label _jobStatus;
        TextBox _logBox;

        RemotePlaylist _playlist;
        ParsedPlaylist _parsed;
        int _step = 1;

        public TransferView(MainForm host) : base(host)
        {
            Rebuild();
        }

        protected override void Build()
        {
            int w = ContentWidth;

            // ── 步骤 1 ──
            Panel s1 = Block(240);
            s1.Height = 250;
            Label h = Text("第 1 步 · 粘贴歌单链接", Theme.FontH1, Theme.Current.OnSurface, 24, 10, 500);
            s1.Controls.Add(h);
            Label tip = Text("支持 music.163.com、y.qq.com、kugou.com、kuwo.cn、music.migu.cn、bilibili.com；\n也可以直接粘贴分享文案或纯歌单 ID。",
                Theme.FontCaption, Theme.Current.OnSurfaceMuted, 24, 44, w - 48);
            tip.Height = 36;
            s1.Controls.Add(tip);

            _urlBox = new TextBox();
            _urlBox.Location = new Point(24, 92);
            _urlBox.Size = new Size(w - 200, 30);
            _urlBox.Font = Theme.FontBodyLg;
            _urlBox.BorderStyle = BorderStyle.FixedSingle;
            _urlBox.BackColor = Theme.Current.Surface2;
            _urlBox.ForeColor = Theme.Current.OnSurface;
            s1.Controls.Add(_urlBox);

            Button parse = Btn("读取歌单", w - 160, 90, 130, 34, true);
            parse.Click += delegate { Parse(); };
            s1.Controls.Add(parse);

            _parseStatus = Text("", Theme.FontBody, Theme.Current.OnSurfaceMuted, 24, 140, w - 48);
            s1.Controls.Add(_parseStatus);

            string[] examples = { "https://music.163.com/#/playlist?id=3778678", "https://y.qq.com/playlist/1234567890" };
            int ex = 24;
            foreach (var ex1 in examples)
            {
                Button eb = Btn(ex1, ex, 178, 300, 30, false);
                string val = ex1;
                eb.Click += delegate { _urlBox.Text = val; };
                s1.Controls.Add(eb);
                ex += 312;
            }

            // ── 步骤 2 ──
            _step2 = Block(560);
            _step2.Visible = false;
            Label h2 = Text("第 2 步 · 预览与设置", Theme.FontH1, Theme.Current.OnSurface, 24, 10, 500);
            _step2.Controls.Add(h2);
            _previewMeta = Text("", Theme.FontBody, Theme.Current.OnSurfaceMuted, 24, 44, w - 48);
            _step2.Controls.Add(_previewMeta);

            Label nl = Text("歌单名称", Theme.FontCaption, Theme.Current.OnSurfaceMuted, 24, 78, 120);
            _step2.Controls.Add(nl);
            _nameBox = new TextBox();
            _nameBox.Location = new Point(24, 98);
            _nameBox.Size = new Size(320, 28);
            _nameBox.Font = Theme.FontBody;
            _nameBox.BorderStyle = BorderStyle.FixedSingle;
            _nameBox.BackColor = Theme.Current.Surface2;
            _nameBox.ForeColor = Theme.Current.OnSurface;
            _step2.Controls.Add(_nameBox);

            Label ml = Text("处理方式", Theme.FontCaption, Theme.Current.OnSurfaceMuted, 380, 78, 120);
            _step2.Controls.Add(ml);
            _modeBox = new ComboBox();
            _modeBox.DropDownStyle = ComboBoxStyle.DropDownList;
            _modeBox.Location = new Point(380, 96);
            _modeBox.Size = new Size(300, 28);
            _modeBox.Font = Theme.FontBody;
            _modeBox.Items.Add("智能换源（保证每首都能播）");
            _modeBox.Items.Add("原样保留（最快，不改音源）");
            _modeBox.SelectedIndex = 0;
            _step2.Controls.Add(_modeBox);

            Button start = Btn("开始迁移", w - 150, 94, 130, 34, true);
            start.Click += delegate { StartJob(); };
            _step2.Controls.Add(start);

            _preview = new TrackList();
            _preview.SetBounds(24, 140, w - 48, 400);
            _preview.OnPlay += delegate(Track t) { Host.PlayTrack(t); };
            _step2.Controls.Add(_preview);

            // ── 步骤 3 ──
            _step3 = Block(560);
            _step3.Visible = false;
            Label h3 = Text("第 3 步 · 迁移中", Theme.FontH1, Theme.Current.OnSurface, 24, 10, 500);
            _step3.Controls.Add(h3);
            _bar = new ProgressBar();
            _bar.Location = new Point(24, 52);
            _bar.Size = new Size(w - 48, 20);
            _bar.Style = ProgressBarStyle.Continuous;
            _step3.Controls.Add(_bar);
            _jobStatus = Text("", Theme.FontBody, Theme.Current.OnSurfaceMuted, 24, 82, w - 48);
            _step3.Controls.Add(_jobStatus);
            _logBox = new TextBox();
            _logBox.Location = new Point(24, 112);
            _logBox.Size = new Size(w - 48, 420);
            _logBox.Multiline = true;
            _logBox.ReadOnly = true;
            _logBox.ScrollBars = ScrollBars.Vertical;
            _logBox.BackColor = Theme.Current.Surface2;
            _logBox.ForeColor = Theme.Current.OnSurface;
            _logBox.Font = Theme.FontMono;
            _logBox.BorderStyle = BorderStyle.FixedSingle;
            _step3.Controls.Add(_logBox);
        }

        /* ---------------- 步骤 1 ---------------- */
        void Parse()
        {
            string raw = (_urlBox.Text ?? "").Trim();
            if (raw.Length == 0) { Msg("先粘贴一个歌单链接", true); return; }

            ParsedPlaylist p = UrlParse.Parse(raw);
            if (p == null || p.Source == "unknown")
            {
                Msg("没能从这段内容里认出受支持的歌单链接。", true);
                return;
            }
            if (p.Type == "song")
            {
                Msg("这是单曲链接，迁移需要歌单链接。", true);
                return;
            }
            if (Sources.Get(p.Source) == null)
            {
                Msg("暂不支持该平台的歌单解析。", true);
                return;
            }

            _parsed = p;
            Msg("正在读取 " + SourceInfo.Of(p.Source).Name + " 歌单…", false);

            Thread th = new Thread(delegate()
            {
                try
                {
                    RemotePlaylist pl = Sources.GetPlaylist(p.Source, p.Id);
                    Host.BeginInvoke(new Action(delegate()
                    {
                        if (pl.Tracks == null || pl.Tracks.Count == 0)
                        {
                            Msg("歌单里没有曲目", true);
                            return;
                        }
                        _playlist = pl;
                        _nameBox.Text = pl.Name;
                        _previewMeta.Text = SourceInfo.Of(p.Source).Name + " · " + pl.Tracks.Count + " 首";
                        _preview.SetItems(pl.Tracks);
                        Go(2);
                    }));
                }
                catch (Exception e)
                {
                    Host.BeginInvoke(new Action(delegate() { Msg("读取失败：" + e.Message, true); }));
                }
            });
            th.IsBackground = true;
            th.Start();
        }

        void Msg(string s, bool error)
        {
            _parseStatus.Text = s;
            _parseStatus.ForeColor = error ? Theme.Current.Error : Theme.Current.OnSurfaceMuted;
        }

        void Go(int step)
        {
            _step = step;
            _parseStatus.Visible = step == 1;
            _step2.Visible = step == 2;
            _step3.Visible = step == 3;
            Invalidate();
        }

        /* ---------------- 步骤 3 ---------------- */
        void StartJob()
        {
            if (_playlist == null) return;
            string targetName = (_nameBox.Text ?? "").Trim();
            if (targetName.Length == 0) targetName = _playlist.Name;
            bool rematch = _modeBox.SelectedIndex == 0;

            Go(3);
            _logBox.Clear();
            Log("开始迁移「" + targetName + "」，共 " + _playlist.Tracks.Count + " 首");
            Log(rematch ? "处理方式：智能换源" : "处理方式：原样保留");

            Thread th = new Thread(delegate() { RunJob(targetName, rematch); });
            th.IsBackground = true;
            th.Start();
        }

        void RunJob(string targetName, bool rematch)
        {
            List<Track> tracks = _playlist.Tracks;
            var sources = PickSources();
            var results = new List<Track>();

            for (int i = 0; i < tracks.Count; i++)
            {
                Track src = tracks[i];
                Track outTrack = src;
                bool replaced = false;

                if (rematch)
                {
                    Track best = FindBestMatch(src, sources);
                    if (best != null) { outTrack = best; replaced = true; }
                }

                results.Add(outTrack);

                string line = replaced
                    ? "✔ " + src.Name + " → " + SourceInfo.Of(outTrack.Source).Short
                    : (rematch ? "· " + src.Name + " — 未找到更合适的音源，保留原样" : "· " + src.Name);
                Log(line);

                int done = i + 1;
                Host.BeginInvoke(new Action(delegate()
                {
                    _bar.Maximum = tracks.Count;
                    _bar.Value = Math.Min(done, tracks.Count);
                    _jobStatus.Text = done + " / " + tracks.Count;
                }));
            }

            // 写入本地歌单
            string err;
            Playlist created = Store.State.playlists.FirstOrDefault(p => p.Name == targetName);
            int added;
            if (created != null)
            {
                added = Store.AddTracksToPlaylist(created.Id, results);
                Log("已合并进「" + created.Name + "」，新增 " + added + " 首");
            }
            else
            {
                created = Store.CreatePlaylist(targetName, "");
                added = Store.AddTracksToPlaylist(created.Id, results);
                Log("已创建「" + created.Name + "」，写入 " + added + " 首");
            }

            Host.BeginInvoke(new Action(delegate()
            {
                Toast.Show(Host, "迁移完成：" + added + " 首已写入「" + created.Name + "」");
                _jobStatus.Text = "完成：" + added + " 首";
            }));
        }

        /// <summary>聚合站优先，最多 4 个源</summary>
        List<string> PickSources()
        {
            var enabled = Store.State.settings.enabledSources ?? new List<string>();
            var aggs = enabled.Where(k => Sources.AggKeys.Contains(k)).ToList();
            var normal = enabled.Where(k => !Sources.AggKeys.Contains(k) && Sources.Get(k) != null).ToList();
            return aggs.Concat(normal).Take(4).ToList();
        }

        /// <summary>找最佳匹配：歌名 0.65 + 歌手 0.35</summary>
        Track FindBestMatch(Track track, List<string> sources)
        {
            string query = (track.Name + " " + Sources.FirstArtist(track.Artist)).Trim();
            Track best = null;
            double bestScore = 0;

            foreach (var src in sources)
            {
                try
                {
                    List<Track> list = Sources.SearchOne(src, query, 6, 1);
                    foreach (var cand in list)
                    {
                        double score = Sources.Similarity(cand.Name, track.Name) * 0.65
                                     + Sources.Similarity(cand.Artist, track.Artist) * 0.35;
                        if (score > bestScore) { bestScore = score; best = cand; }
                    }
                    if (bestScore >= 0.9) break;
                }
                catch { }
            }
            return bestScore >= 0.62 ? best : null;
        }

        void Log(string s)
        {
            Host.BeginInvoke(new Action(delegate()
            {
                _logBox.AppendText(s + Environment.NewLine);
                _logBox.SelectionStart = _logBox.TextLength;
                _logBox.ScrollToCaret();
            }));
        }
    }
}
