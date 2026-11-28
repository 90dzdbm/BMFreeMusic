// ============================================================================
// Player.cs — 播放内核（NAudio）
//
// 取流策略：把音频整个读进 MemoryStream 再交给 NAudio 解码。
//   · MemoryStream 可寻址 → Mp3FileReader 能精确 seek、能拿到准确时长
//   · 不依赖临时文件，暂停/跳转都稳
//   · 代价是首播要等整段下载完（几 MB，通常 1~3 秒）
// 非 MP3（flac / m4a / aac）走 MediaFoundationReader。
// ============================================================================
using System;
using System.Collections.Generic;
using System.IO;
using System.Net;
using System.Threading;
using System.Windows.Forms;
using NAudio.Wave;

namespace BMFreeMusic
{
    public enum PlayerState { Idle, Loading, Playing, Paused, Error }

    public sealed class Player : IDisposable
    {
        public event Action<Track> OnTrackChanged;
        public event Action<PlayerState> OnStateChanged;
        public event Action<long, long> OnProgress;      // 位置 ms / 总长 ms
        public event Action<Lyrics> OnLyricLoaded;
        public event Action<string> OnError;
        public event Action OnEnded;

        readonly Control _ui;
        WaveOutEvent _out;
        IWaveProvider _reader;
        MemoryStream _mem;
        System.Windows.Forms.Timer _timer;
        Thread _worker;
        volatile bool _cancel;

        Track _track;
        PlayerState _state = PlayerState.Idle;
        long _duration;
        double _volume = 0.8;
        bool _muted;
        string _repeat = "off";
        bool _shuffle;
        bool _disposed;

        public Track Current { get { return _track; } }
        public PlayerState State { get { return _state; } }
        public long Duration { get { return _duration; } }
        public Lyrics Lyrics = new Lyrics();

        public Player(Control ui)
        {
            _ui = ui;
            _timer = new System.Windows.Forms.Timer();
            _timer.Interval = 200;
            _timer.Tick += OnTick;
        }

        public long Position
        {
            get
            {
                try
                {
                    var mp3 = _reader as Mp3FileReader;
                    if (mp3 != null) return (long)mp3.CurrentTime.TotalMilliseconds;
                    var mf = _reader as MediaFoundationReader;
                    if (mf != null) return (long)mf.CurrentTime.TotalMilliseconds;
                }
                catch { }
                return _lastPos;
            }
        }

        long _lastPos;

        public double Volume
        {
            get { return _volume; }
            set { _volume = Math.Max(0, Math.Min(1, value)); ApplyVolume(); }
        }

        public bool Muted
        {
            get { return _muted; }
            set { _muted = value; ApplyVolume(); }
        }

        public string Repeat
        {
            get { return _repeat; }
            set { _repeat = value ?? "off"; }
        }

        public bool Shuffle
        {
            get { return _shuffle; }
            set { _shuffle = value; }
        }

        void ApplyVolume()
        {
            try { if (_out != null) _out.Volume = _muted ? 0f : (float)_volume; }
            catch { }
        }

        void SetState(PlayerState s)
        {
            if (_state == s) return;
            _state = s;
            var h = OnStateChanged;
            if (h != null) h(s);
        }

        /* ======================================================================
           播放
           ====================================================================== */
        /// <summary>启动进度定时器（需在消息循环就绪后调用）</summary>
        public void StartTimer()
        {
            try { if (!_timer.Enabled) _timer.Start(); }
            catch { }
        }

        public void Play(Track track)
        {
            if (track == null || _disposed) return;
            Cancel();
            _cancel = false;
            _track = track;
            var h = OnTrackChanged;
            if (h != null) h(track);
            _lastPos = 0;
            SetState(PlayerState.Loading);

            _worker = new Thread(delegate()
            {
                try { LoadAndStart(track); }
                catch (Exception e) { PostError(e.Message); }
            });
            _worker.IsBackground = true;
            _worker.Start();
        }

        void LoadAndStart(Track track)
        {
            // 1) 解析播放地址（三级降级）
            List<string> errors;
            Resolved res = Sources.ResolveTrack(track, true, out errors);
            if (_cancel) return;

            // 2) 下载到内存
            byte[] bytes = DownloadAudio(res.Url, res.Cover);
            if (bytes == null || bytes.Length < 1024) throw new Exception("音频下载失败");
            if (_cancel) return;

            // 3) 解码
            MemoryStream ms = new MemoryStream(bytes);
            IWaveProvider reader = MakeReader(ms, res.Url);
            if (reader == null)
            {
                ms.Dispose();
                throw new Exception("无法解码该音频格式");
            }

            // 4) 输出
            WaveOutEvent outp = new WaveOutEvent();
            outp.Volume = _muted ? 0f : (float)_volume;
            outp.PlaybackStopped += OnPlaybackStopped;

            Post(delegate()
            {
                try
                {
                    CancelReaderOnly();
                    _mem = ms;
                    _reader = reader;
                    _out = outp;
                    _duration = 0;
                    var mp3 = reader as Mp3FileReader;
                    if (mp3 != null) _duration = (long)mp3.TotalTime.TotalMilliseconds;
                    var mf = reader as MediaFoundationReader;
                    if (mf != null) _duration = (long)mf.TotalTime.TotalMilliseconds;
                    if (_duration <= 0) _duration = track.Duration;
                    // NAudio 的 WaveOutEvent 必须先 Init(reader) 再 Play()，
                    // 否则抛 InvalidOperationException: Must call Init first
                    try { outp.Init(reader); }
                    catch (Exception ex)
                    {
                        Program.Log("[player] outp.Init 失败：" + ex.GetType().Name + " " + ex.Message);
                        throw;
                    }
                    try { outp.Play(); }
                    catch (Exception ex)
                    {
                        Program.Log("[player] outp.Play 失败：" + ex.GetType().Name + " " + ex.Message);
                        throw;
                    }
                    SetState(PlayerState.Playing);
                    Program.Log("[player] 开始播放：" + (track == null ? "" : track.Name) +
                               " 时长=" + _duration + "ms 解码器=" + reader.GetType().Name);
                }
                catch (Exception e)
                {
                    try { outp.Dispose(); } catch { }
                    PostError("播放失败：" + e.Message);
                }
            });

            // 5) 歌词（后台并行取，不阻塞播放）
            Thread lt = new Thread(delegate()
            {
                try
                {
                    LyricResult lr = Sources.GetLyric(track);
                    Lyrics ly = new Lyrics();
                    ly.Raw = lr.Lrc;
                    ly.Tlyric = lr.Tlyric;
                    ly.Lines = Sources.ParseLrc(lr.Lrc);
                    var h = OnLyricLoaded;
                    if (h != null) h(ly);
                }
                catch { }
            });
            lt.IsBackground = true;
            lt.Start();
        }

        /// <summary>
        /// 解码器选择：
        ///   · Mp3FileReader 直接吃 Stream（NAudio 1.10 支持 ctor(Stream)）→ 可 seek、时长准
        ///   · 非 mp3（flac / m4a / aac）MediaFoundationReader 只接受文件路径 → 落到临时文件
        /// </summary>
        static IWaveProvider MakeReader(Stream ms, string url)
        {
            string ext = "";
            try
            {
                string clean = url.Split('?')[0];
                int dot = clean.LastIndexOf('.');
                if (dot >= 0) ext = clean.Substring(dot + 1).ToLowerInvariant();
            }
            catch { }

            ms.Position = 0;
            if (ext == "mp3" || ext == "" || ext == "mpeg")
            {
                try { return new Mp3FileReader(ms); } catch { }
            }

            // 非 mp3：写临时文件交给 MediaFoundationReader
            // 注意：不能用 Path.GetTempPath()——某些受限环境里 %TEMP% 不可写，
            // MediaFoundationReader 会报「对路径…的访问被拒绝」。这里写到程序目录下的 cache 子目录。
            string tmp = null;
            try
            {
                ms.Position = 0;
                tmp = TempFilePath(ext == "" ? ".mp3" : "." + ext);
                using (var fs = new FileStream(tmp, FileMode.Create, FileAccess.Write))
                {
                    ms.CopyTo(fs);
                }
                try { return new MediaFoundationReader(tmp); } catch { }
            }
            catch (Exception e) { Program.Log("[player] 解码器创建失败 " + e.Message); }
            finally
            {
                if (tmp != null && tmp.Length > 0) { /* 临时文件由 MediaFoundationReader 持有，退出时清理 */ }
            }

            // 兜底：仍按 mp3 试一次
            try { ms.Position = 0; return new Mp3FileReader(ms); } catch { }
            return null;
        }

        /// <summary>
        /// 可写的临时文件路径：优先程序目录下的 cache 文件夹，
        /// 依次回退 %TEMP% → 程序目录。返回 null 表示全都不可写。
        /// </summary>
        static string TempFilePath(string ext)
        {
            string name = "bmfm_" + Guid.NewGuid().ToString("N") + ext;
            string[] dirs =
            {
                Path.Combine(Program.AppDir(), "cache"),
                Path.GetTempPath(),
                Program.AppDir()
            };
            foreach (string d in dirs)
            {
                try
                {
                    if (string.IsNullOrEmpty(d)) continue;
                    Directory.CreateDirectory(d);
                    string p = Path.Combine(d, name);
                    // 先建一个空文件确认可写
                    using (var fs = new FileStream(p, FileMode.Create, FileAccess.Write)) { }
                    return p;
                }
                catch { }
            }
            return null;
        }

        /// <summary>供自检使用：下载音频到内存</summary>
        public static byte[] DownloadAudioForTest(string url, string referer)
        {
            return DownloadAudio(url, referer);
        }

        /// <summary>供自检使用：创建解码器</summary>
        public static NAudio.Wave.IWaveProvider MakeReaderForTest(System.IO.Stream ms, string url)
        {
            return MakeReader(ms, url);
        }

        /// <summary>下载音频到内存（带 Referer，失败重试一次不带）</summary>
        static byte[] DownloadAudio(string url, string referer)
        {
            byte[] data = Fetch(url, referer);
            if (data == null || data.Length < 1024) data = Fetch(url, null);
            return data;
        }

        static byte[] Fetch(string url, string referer)
        {
            HttpWebResponse conn = null;
            try
            {
                var req = (HttpWebRequest)WebRequest.Create(url);
                req.Method = "GET";
                req.AllowAutoRedirect = true;
                req.Timeout = 20000;
                req.ReadWriteTimeout = 30000;
                req.UserAgent = Gateway.UA;
                req.Accept = "*/*";
                if (!string.IsNullOrEmpty(referer)) req.Referer = referer;
                conn = (HttpWebResponse)req.GetResponse();
                using (var ms = new MemoryStream())
                {
                    Stream src = conn.GetResponseStream();
                    if (src != null)
                    {
                        var buf = new byte[65536];
                        int n;
                        while ((n = src.Read(buf, 0, buf.Length)) > 0) ms.Write(buf, 0, n);
                    }
                    return ms.ToArray();
                }
            }
            catch (Exception e)
            {
                Program.Log("[player] 下载失败 " + e.Message + " " + url);
                return null;
            }
            finally { if (conn != null) { try { conn.Close(); } catch { } } }
        }

        /* ======================================================================
           控制
           ====================================================================== */
        public void Toggle()
        {
            if (_state == PlayerState.Playing) Pause();
            else if (_state == PlayerState.Paused) Resume();
        }

        public void Pause()
        {
            try
            {
                if (_out != null && _out.PlaybackState == PlaybackState.Playing)
                { _out.Pause(); SetState(PlayerState.Paused); }
            }
            catch { }
        }

        public void Resume()
        {
            try
            {
                if (_out != null && _out.PlaybackState == PlaybackState.Paused)
                { _out.Play(); SetState(PlayerState.Playing); }
            }
            catch { }
        }

        public void Stop()
        {
            Cancel();
            SetState(PlayerState.Idle);
        }

        public void Cancel()
        {
            _cancel = true;
            CancelReaderOnly();
        }

        void CancelReaderOnly()
        {
            try { if (_out != null) { _out.PlaybackStopped -= OnPlaybackStopped; _out.Stop(); } } catch { }
            try { if (_out != null) { _out.Dispose(); _out = null; } } catch { }
            try
            {
                var r = _reader as IDisposable;
                if (r != null) r.Dispose();
            }
            catch { }
            _reader = null;
            try { if (_mem != null) { _mem.Dispose(); _mem = null; } } catch { }
        }

        public void Seek(long posMs)
        {
            try
            {
                var mp3 = _reader as Mp3FileReader;
                if (mp3 != null) { mp3.CurrentTime = TimeSpan.FromMilliseconds(Math.Max(0, posMs)); return; }
                var mf = _reader as MediaFoundationReader;
                if (mf != null) { mf.CurrentTime = TimeSpan.FromMilliseconds(Math.Max(0, posMs)); }
            }
            catch (Exception e) { Program.Log("[player] seek 失败 " + e.Message); }
        }

        void OnPlaybackStopped(object sender, StoppedEventArgs e)
        {
            if (_disposed) return;
            // 自然播完
            Post(delegate()
            {
                if (_state == PlayerState.Playing)
                {
                    SetState(PlayerState.Idle);
                    var h = OnEnded;
                    if (h != null) h();
                }
            });
        }

        void OnTick(object sender, EventArgs e)
        {
            long pos = Position;
            if (pos > 0) _lastPos = pos;
            else if (_state == PlayerState.Playing) pos = _lastPos;
            var h = OnProgress;
            if (h != null) h(pos, _duration);
        }

        /* ======================================================================
           线程 marshalling
           ====================================================================== */
        void Post(Action a)
        {
            try
            {
                if (_ui != null && !_ui.IsDisposed && _ui.InvokeRequired)
                { _ui.BeginInvoke(a); return; }
                a();
            }
            catch (Exception e) { Program.Log("[player] UI 回调异常 " + e.Message); }
        }

        void PostError(string msg)
        {
            Program.Log("[player] 错误：" + msg);
            Post(delegate()
            {
                SetState(PlayerState.Error);
                var h = OnError;
                if (h != null) h(msg);
            });
        }

        public void Dispose()
        {
            if (_disposed) return;
            _disposed = true;
            try { _timer.Stop(); _timer.Dispose(); } catch { }
            CancelReaderOnly();
        }
    }
}
