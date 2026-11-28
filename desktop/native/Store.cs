// ============================================================================
// Store.cs — 全局状态 + 持久化（移植自 src/js/core/store.js）
//
// 持久化目标：%APPDATA%\BMFreeMusic\state.json
// 优先用浏览器/APP 版导出的数据做迁移，字段名保持一致。
// ============================================================================
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace BMFreeMusic
{
    public sealed class Settings
    {
        // Newtonsoft 默认会复用对象里已经 new 好的集合，导致反序列化时把 JSON 里的项
        // 追加到默认列表后面（enabledSources 每次存读就多 9 个）。集合属性必须显式 Replace。
        public string theme = "system";                 // light | dark | system
        public string accent = "blue";
        public string quality = "standard";             // standard | higher | exhigh | lossless
        public double volume = 0.8;
        public bool muted = false;
        public string repeat = "off";                   // off | all | one
        public bool shuffle = false;
        [JsonProperty(ObjectCreationHandling = ObjectCreationHandling.Replace)]
        public List<string> enabledSources = new List<string>
        {
            "netease","qq","kugou","kuwo","migu","bilibili","gequbao","xiagebao","gequhai"
        };
        public bool autoNext = true;
        public int searchLimit = 30;
        public bool showLyrics = true;
        public bool animations = true;
        [JsonProperty(ObjectCreationHandling = ObjectCreationHandling.Replace)]
        public List<string> prefSources = new List<string>();
        [JsonProperty(ObjectCreationHandling = ObjectCreationHandling.Replace)]
        public List<string> prefGenres = new List<string>();
        public string npStyle = "blur";
        public int npFontSize = 16;
        public bool deskLyrics = false;
        public string deskLyricsColor = "#ffffff";
        public double deskLyricsAlpha = 0.9;
        public bool deskLyricsDraggable = false;
        public string playerStyle = "classic";
    }

    public sealed class AppState
    {
        public int version = 1;
        public Settings settings = new Settings();
        [JsonProperty(ObjectCreationHandling = ObjectCreationHandling.Replace)]
        public Dictionary<string, Account> accounts = new Dictionary<string, Account>();
        [JsonProperty(ObjectCreationHandling = ObjectCreationHandling.Replace)]
        public List<Track> liked = new List<Track>();
        [JsonProperty(ObjectCreationHandling = ObjectCreationHandling.Replace)]
        public List<Playlist> playlists = new List<Playlist>();
        [JsonProperty(ObjectCreationHandling = ObjectCreationHandling.Replace)]
        public List<Track> queue = new List<Track>();
        public int queueIndex = -1;
        [JsonProperty(ObjectCreationHandling = ObjectCreationHandling.Replace)]
        public List<Track> recent = new List<Track>();
        [JsonProperty(ObjectCreationHandling = ObjectCreationHandling.Replace)]
        public List<string> recentSearches = new List<string>();
        public Stats stats = new Stats();
        [JsonProperty("_savedAt")]
        public long _savedAt;

        public sealed class Stats
        {
            public long plays = 0;
            public long since = DateTimeOffset.Now.ToUnixTimeMilliseconds();
        }
    }

    /// <summary>轻量事件总线</summary>
    public sealed class Emitter
    {
        readonly Dictionary<string, List<Action<object>>> _map =
            new Dictionary<string, List<Action<object>>>();

        public void On(string evt, Action<object> fn)
        {
            List<Action<object>> list;
            if (!_map.TryGetValue(evt, out list)) { list = new List<Action<object>>(); _map[evt] = list; }
            list.Add(fn);
        }

        public void Emit(string evt, object payload)
        {
            List<Action<object>> list;
            if (!_map.TryGetValue(evt, out list)) return;
            foreach (var fn in list.ToArray())
            {
                try { fn(payload); } catch (Exception e) { Program.Log("[store] " + evt + " 处理异常 " + e.Message); }
            }
        }
    }

    public static class Store
    {
        public static AppState State = new AppState();
        public static readonly Emitter Events = new Emitter();

        static string _statePath;
        static bool _saving;
        static System.Windows.Forms.Timer _timer;

        /// <summary>
        /// 状态文件路径：三级回退（%APPDATA% → %LOCALAPPDATA% → 程序目录\data），
        /// 取第一个真正可写的目录。某些受限环境（企业策略 / 沙箱）不允许写 Roaming。
        /// </summary>
        public static string StatePath
        {
            get
            {
                if (_statePath != null) return _statePath;
                string[] dirs = new string[]
                {
                    Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "BMFreeMusic"),
                    Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "BMFreeMusic"),
                    Path.Combine(Program.AppDir(), "data")
                };
                foreach (string d in dirs)
                {
                    if (string.IsNullOrEmpty(d)) continue;
                    try
                    {
                        Directory.CreateDirectory(d);
                        string probe = Path.Combine(d, ".wtest");
                        File.WriteAllText(probe, "1");
                        File.Delete(probe);
                        _statePath = Path.Combine(d, "state.json");
                        Program.Log("[store] 状态目录：" + d);
                        return _statePath;
                    }
                    catch (Exception e)
                    {
                        Program.Log("[store] 目录不可写，跳过 " + d + "：" + e.Message);
                    }
                }
                // 都不可写 → 退到临时目录，保证程序仍能跑
                string tmp = Path.Combine(Path.GetTempPath(), "BMFreeMusic");
                try { Directory.CreateDirectory(tmp); } catch { }
                _statePath = Path.Combine(tmp, "state.json");
                return _statePath;
            }
        }

        public static void Load()
        {
            try
            {
                string path = StatePath;
                if (!File.Exists(path)) return;
                string json = File.ReadAllText(path, Encoding.UTF8);
                if (string.IsNullOrEmpty(json)) return;
                AppState st = JsonConvert.DeserializeObject<AppState>(json);
                if (st == null) return;
                State = st;
                if (State.settings == null) State.settings = new Settings();
                if (State.accounts == null) State.accounts = new Dictionary<string, Account>();
                if (State.liked == null) State.liked = new List<Track>();
                if (State.playlists == null) State.playlists = new List<Playlist>();
                if (State.queue == null) State.queue = new List<Track>();
                if (State.recent == null) State.recent = new List<Track>();
                if (State.recentSearches == null) State.recentSearches = new List<string>();
                if (State.stats == null) State.stats = new AppState.Stats();
                if (State.settings.enabledSources == null || State.settings.enabledSources.Count == 0)
                    State.settings.enabledSources = new Settings().enabledSources;
                Sanitize();
            }
            catch (Exception e)
            {
                Program.Log("[store] 读取状态失败：" + e.Message);
            }
        }

        /// <summary>
        /// 净化状态：去重 + 过滤非法值。
        /// 历史上因为 Newtonsoft 复用默认集合，enabledSources 曾膨胀到 351 项，
        /// 导致搜索时对同一个音源发 39 次请求、永远搜不出来。这里一次性纠正。
        /// </summary>
        public static void Sanitize()
        {
            try
            {
                var valid = new HashSet<string>(Sources.AllKeys);
                var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                var clean = new List<string>();
                foreach (var raw in State.settings.enabledSources)
                {
                    if (string.IsNullOrEmpty(raw)) continue;
                    string key = raw.Trim().ToLowerInvariant();
                    if (!valid.Contains(key)) continue;
                    if (!seen.Add(key)) continue;
                    clean.Add(key);
                }
                if (clean.Count == 0) clean = new Settings().enabledSources;
                if (clean.Count != State.settings.enabledSources.Count)
                    Program.Log("[store] enabledSources 已净化：" +
                        State.settings.enabledSources.Count + " → " + clean.Count);
                State.settings.enabledSources = clean;

                // 收藏/队列/最近播放里也可能有重复 key
                State.liked = DistinctTracks(State.liked);
                State.queue = DistinctTracks(State.queue);
                State.recent = DistinctTracks(State.recent);
                foreach (var pl in State.playlists) pl.Tracks = DistinctTracks(pl.Tracks);
            }
            catch (Exception e)
            {
                Program.Log("[store] 净化失败：" + e.Message);
            }
        }

        static List<Track> DistinctTracks(List<Track> list)
        {
            if (list == null) return new List<Track>();
            var seen = new HashSet<string>();
            var outp = new List<Track>();
            foreach (var t in list)
            {
                if (t == null) continue;
                if (!seen.Add(t.KeyOf())) continue;
                outp.Add(t);
            }
            return outp;
        }

        /// <summary>合并式写入（保留未知字段，避免老版本数据被抹掉）</summary>
        public static void Save()
        {
            if (_saving) return;
            _saving = true;
            try
            {
                Sanitize();
                State._savedAt = DateTimeOffset.Now.ToUnixTimeMilliseconds();
                string json = JsonConvert.SerializeObject(State, Formatting.Indented);
                string path = StatePath;
                string dir = System.IO.Path.GetDirectoryName(path);
                if (!string.IsNullOrEmpty(dir) && !Directory.Exists(dir)) Directory.CreateDirectory(dir);
                string tmp = path + ".tmp";
                File.WriteAllText(tmp, json, Encoding.UTF8);
                if (File.Exists(path)) File.Delete(path);
                File.Move(tmp, path);
            }
            catch (Exception e)
            {
                Program.Log("[store] 写入状态失败：" + e.Message);
            }
            finally { _saving = false; }
        }

        /// <summary>防抖保存</summary>
        public static void SaveSoon()
        {
            if (_timer == null)
            {
                _timer = new System.Windows.Forms.Timer();
                _timer.Interval = 600;
                _timer.Tick += (s, e) => { _timer.Stop(); Save(); };
            }
            _timer.Stop();
            _timer.Start();
        }

        /* ---------------- 设置 ---------------- */
        public static void SetSettings(Action<Settings> patch)
        {
            patch(State.settings);
            SaveSoon();
            Events.Emit("settings", State.settings);
        }

        /* ---------------- 账号 ---------------- */
        public static Account GetAccount(string source)
        {
            Account a;
            return State.accounts.TryGetValue(source ?? "", out a) ? a : null;
        }

        public static void SetAccount(string source, string cookie, string nickname)
        {
            State.accounts[source] = new Account
            {
                Cookie = cookie ?? "",
                Nickname = nickname ?? "",
                UpdatedAt = DateTimeOffset.Now.ToUnixTimeMilliseconds()
            };
            Save();
            Events.Emit("accounts", State.accounts);
        }

        public static void ClearAccount(string source)
        {
            State.accounts.Remove(source ?? "");
            Save();
            Events.Emit("accounts", State.accounts);
        }

        /* ---------------- 喜欢 ---------------- */
        public static bool IsLiked(Track t)
        {
            if (t == null) return false;
            return State.liked.Any(x => x.KeyOf() == t.KeyOf());
        }

        public static bool ToggleLike(Track t)
        {
            if (t == null) return false;
            string k = t.KeyOf();
            int idx = State.liked.FindIndex(x => x.KeyOf() == k);
            bool liked;
            if (idx >= 0) { State.liked.RemoveAt(idx); liked = false; }
            else
            {
                t.LikedAt = DateTimeOffset.Now.ToUnixTimeMilliseconds();
                State.liked.Insert(0, t);
                liked = true;
            }
            Save();
            Events.Emit("liked", State.liked);
            return liked;
        }

        /* ---------------- 本地歌单 ---------------- */
        public static Playlist CreatePlaylist(string name, string desc)
        {
            Playlist pl = new Playlist();
            pl.Id = "pl_" + DateTimeOffset.Now.ToUnixTimeMilliseconds().ToString("x36");
            pl.Name = string.IsNullOrEmpty(name) ? "新建歌单" : name;
            pl.Desc = desc ?? "";
            pl.CreatedAt = DateTimeOffset.Now.ToUnixTimeMilliseconds();
            State.playlists.Insert(0, pl);
            Save();
            Events.Emit("playlists", State.playlists);
            return pl;
        }

        public static Playlist GetPlaylist(string id)
        {
            return State.playlists.FirstOrDefault(p => p.Id == id);
        }

        public static void DeletePlaylist(string id)
        {
            State.playlists.RemoveAll(p => p.Id == id);
            Save();
            Events.Emit("playlists", State.playlists);
        }

        public static int AddTracksToPlaylist(string id, IEnumerable<Track> tracks)
        {
            Playlist pl = GetPlaylist(id);
            if (pl == null) return 0;
            var have = new HashSet<string>(pl.Tracks.Select(t => t.KeyOf()));
            int added = 0;
            foreach (var t in tracks ?? Enumerable.Empty<Track>())
            {
                if (t == null) continue;
                string k = t.KeyOf();
                if (have.Contains(k)) continue;
                have.Add(k);
                pl.Tracks.Add(t);
                added++;
            }
            if (string.IsNullOrEmpty(pl.Cover) && pl.Tracks.Count > 0) pl.Cover = pl.Tracks[0].Cover;
            Save();
            Events.Emit("playlists", State.playlists);
            return added;
        }

        /* ---------------- 最近播放 / 搜索历史 ---------------- */
        public static void RecordPlay(Track t)
        {
            if (t == null) return;
            string k = t.KeyOf();
            State.recent.RemoveAll(x => x.KeyOf() == k);
            State.recent.Insert(0, t);
            if (State.recent.Count > 100) State.recent.RemoveRange(100, State.recent.Count - 100);
            State.stats.plays++;
            Save();
            Events.Emit("recent", State.recent);
        }

        public static void AddSearchHistory(string q)
        {
            if (string.IsNullOrEmpty(q)) return;
            q = q.Trim();
            State.recentSearches.RemoveAll(x => x == q);
            State.recentSearches.Insert(0, q);
            if (State.recentSearches.Count > 12) State.recentSearches.RemoveRange(12, State.recentSearches.Count - 12);
            Save();
        }

        /* ---------------- 队列 ---------------- */
        public static void SetQueue(List<Track> tracks, int index)
        {
            State.queue = tracks == null ? new List<Track>() : new List<Track>(tracks);
            State.queueIndex = index;
            Save();
            Events.Emit("queue", State.queue);
        }

        public static void Enqueue(IEnumerable<Track> tracks, bool next)
        {
            var list = tracks == null ? Enumerable.Empty<Track>() : tracks.ToList();
            if (next && State.queue.Count > 0)
                State.queue.InsertRange(Math.Min(State.queueIndex + 1, State.queue.Count), list);
            else State.queue.AddRange(list);
            Save();
            Events.Emit("queue", State.queue);
        }

        public static void ClearQueue()
        {
            State.queue.Clear();
            State.queueIndex = -1;
            Save();
            Events.Emit("queue", State.queue);
        }

        /* ---------------- 数据导入导出 ---------------- */
        public static string ExportJson()
        {
            JObject o = JObject.Parse(JsonConvert.SerializeObject(State));
            o["exportedAt"] = DateTime.UtcNow.ToString("o");
            o["app"] = "BM Free Music";
            return o.ToString(Formatting.Indented);
        }

        public static bool ImportJson(string json, bool merge, out string error)
        {
            error = "";
            try
            {
                JObject o = JObject.Parse(json);
                if (merge)
                {
                    var pls = o["playlists"] as JArray;
                    if (pls != null)
                    {
                        var ids = new HashSet<string>(State.playlists.Select(p => p.Id));
                        foreach (var it in pls)
                        {
                            Playlist pl = it.ToObject<Playlist>();
                            if (pl != null && pl.Id != null && !ids.Contains(pl.Id))
                                State.playlists.Add(pl);
                        }
                    }
                    var liked = o["liked"] as JArray;
                    if (liked != null)
                    {
                        var keys = new HashSet<string>(State.liked.Select(t => t.KeyOf()));
                        foreach (var it in liked)
                        {
                            Track t = it.ToObject<Track>();
                            if (t != null && !keys.Contains(t.KeyOf())) State.liked.Add(t);
                        }
                    }
                }
                else
                {
                    AppState st = o.ToObject<AppState>();
                    if (st == null) { error = "数据格式无效"; return false; }
                    State = st;
                }
                Save();
                Events.Emit("imported", State);
                return true;
            }
            catch (Exception e)
            {
                error = e.Message;
                return false;
            }
        }

        public static void ResetAll()
        {
            State = new AppState();
            Save();
            Events.Emit("reset", State);
        }
    }
}
