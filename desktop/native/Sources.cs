// ============================================================================
// Sources.cs — 各音乐平台适配层（C# 移植自 src/js/api/sources.js）
//
// 统一 Track 模型：key / id / source / name / artist / album / duration(ms) / cover / extra
// 与前端保持一致的行为：
//   · getPlaylist 返回歌单对象（不是数组）—— v1.3.0 在这栽过
//   · resolveTrack 三级降级：原源 → 聚合站 → 其它常规音源，每级都要验音频
//   · 相似度 = 0.65×歌名 + 0.35×歌手，≥0.62 采用，≥0.88 提前收手
// ============================================================================
using System;
using System.Collections.Generic;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace BMFreeMusic
{
    public sealed class LyricResult
    {
        public string Lrc = "";
        public string Tlyric = "";
    }

    /// <summary>单个音源实现</summary>
    public interface ISourceImpl
    {
        string Key { get; }
        List<Track> Search(string kw, int limit, int page);
        RemotePlaylist Playlist(string id);
        Resolved Resolve(Track track, string quality);
        LyricResult Lyric(Track track);
    }

    public static class Sources
    {
        public const string NetEaseRef = "https://music.163.com/";
        public const string QqRef = "https://y.qq.com/";
        public const string KgRef = "https://www.kugou.com/";
        public const string KwRef = "https://www.kuwo.cn/";
        public const string MgRef = "https://music.migu.cn/";
        public const string BiliRef = "https://www.bilibili.com/";
        public const string BiliSearchRef = "https://search.bilibili.com/";

        public static readonly string[] AggKeys = { "gequbao", "xiagebao", "gequhai" };

        static readonly Dictionary<string, ISourceImpl> _impls = new Dictionary<string, ISourceImpl>();

        public static void Init()
        {
            _impls["netease"] = new NetEaseImpl();
            _impls["qq"] = new QqImpl();
            _impls["kugou"] = new KugouImpl();
            _impls["kuwo"] = new KuwoImpl();
            _impls["migu"] = new MiguImpl();
            _impls["bilibili"] = new BiliImpl();
            _impls["gequbao"] = new AggImpl("gequbao");
            _impls["xiagebao"] = new AggImpl("xiagebao");
            _impls["gequhai"] = new AggImpl("gequhai");
        }

        public static ISourceImpl Get(string key)
        {
            if (_impls.Count == 0) Init();
            ISourceImpl impl;
            return _impls.TryGetValue(key ?? "", out impl) ? impl : null;
        }

        /// <summary>全部合法音源 key（不依赖 Init 是否已调用）</summary>
        public static readonly string[] AllKeyList =
        {
            "netease","qq","kugou","kuwo","migu","bilibili","gequbao","xiagebao","gequhai"
        };

        public static IEnumerable<string> AllKeys { get { return AllKeyList; } }

        /* ======================================================================
           工具
           ====================================================================== */
        public static string ArtistsOf(JToken arr)
        {
            if (arr == null || arr.Type == JTokenType.Null) return "";
            if (!(arr is JArray)) return arr.ToString();
            List<string> names = new List<string>();
            foreach (var it in (JArray)arr)
            {
                if (it == null || it.Type == JTokenType.Null) continue;
                if (it.Type == JTokenType.Object)
                {
                    var n = it["name"];
                    if (n != null && !string.IsNullOrEmpty(n.ToString())) names.Add(n.ToString());
                }
                else if (!string.IsNullOrEmpty(it.ToString())) names.Add(it.ToString());
            }
            return string.Join(" / ", names.ToArray());
        }

        public static string ArtistsOfNames(JToken arr)
        {
            if (arr == null || !(arr is JArray)) return "";
            List<string> names = new List<string>();
            foreach (var it in (JArray)arr)
            {
                if (it == null) continue;
                string n = it.Type == JTokenType.Object ? (it["name"] != null ? it["name"].ToString() : "") : it.ToString();
                if (!string.IsNullOrEmpty(n)) names.Add(n);
            }
            return string.Join(" / ", names.ToArray());
        }

        public static string Uuid()
        {
            return Guid.NewGuid().ToString("N");
        }

        public static string Normalize(string s)
        {
            if (string.IsNullOrEmpty(s)) return "";
            s = s.ToLowerInvariant();
            s = Regex.Replace(s, @"[\s　]+", "");
            s = Regex.Replace(s, @"[()\[\]【】「」《》<>~～!！?？,，.。·'""`]", "");
            s = s.Replace("&", "and");
            return s;
        }

        /// <summary>相似度（0~1），与前端 util.js 一致</summary>
        public static double Similarity(string a, string b)
        {
            string x = Normalize(a), y = Normalize(b);
            if (string.IsNullOrEmpty(x) || string.IsNullOrEmpty(y)) return 0;
            if (x == y) return 1;
            if (x.Contains(y) || y.Contains(x)) return 0.9;
            var gx = new HashSet<string>();
            var gy = new HashSet<string>();
            for (int i = 0; i + 1 < x.Length; i++) gx.Add(x.Substring(i, 2));
            for (int i = 0; i + 1 < y.Length; i++) gy.Add(y.Substring(i, 2));
            if (gx.Count == 0 || gy.Count == 0) return 0;
            int inter = gx.Count(g => gy.Contains(g));
            return (2.0 * inter) / (gx.Count + gy.Count);
        }

        public static string StripHtml(string s)
        {
            if (string.IsNullOrEmpty(s)) return "";
            s = Regex.Replace(s, "<[^>]*>", "");
            s = s.Replace("&nbsp;", " ").Replace("&quot;", "\"").Replace("&#39;", "'")
                 .Replace("&apos;", "'").Replace("&lt;", "<").Replace("&gt;", ">").Replace("&amp;", "&");
            return s.Trim();
        }

        public static string FirstArtist(string artist)
        {
            if (string.IsNullOrEmpty(artist)) return "";
            string[] parts = artist.Split('/');
            return parts[0].Trim();
        }

        static JToken AsJ(object o)
        {
            if (o == null) return null;
            if (o is JToken) return (JToken)o;
            try { return JToken.Parse(o.ToString()); } catch { return null; }
        }

        static string Str(JToken t, string key)
        {
            if (t == null) return "";
            var v = t[key];
            if (v == null || v.Type == JTokenType.Null) return "";
            if (v.Type == JTokenType.Object || v.Type == JTokenType.Array) return v.ToString(Formatting.None);
            return Unescape(v.ToString());
        }

        /// <summary>
        /// 解码 \uXXXX 转义与 HTML 实体。
        /// 酷狗的 singername 会返回 "周杰伦\u0026五月天"，酷我会返回 "花海&nbsp;(DJ&nbsp;阿若版)"，
        /// 不处理的话界面上就是乱码似的转义符。
        /// </summary>
        public static string Unescape(string s)
        {
            if (string.IsNullOrEmpty(s)) return s;
            if (s.IndexOf('\\') >= 0)
            {
                s = Regex.Replace(s, @"\\u([0-9a-fA-F]{4})",
                    m => ((char)Convert.ToInt32(m.Groups[1].Value, 16)).ToString());
            }
            if (s.IndexOf('&') >= 0)
            {
                s = s.Replace("&nbsp;", " ").Replace("&quot;", "\"").Replace("&#39;", "'")
                     .Replace("&apos;", "'").Replace("&lt;", "<").Replace("&gt;", ">")
                     .Replace("&amp;", "&");
            }
            return s;
        }

        static long Num(JToken t, string key)
        {
            if (t == null) return 0;
            var v = t[key];
            if (v == null || v.Type == JTokenType.Null) return 0;
            try { return Convert.ToInt64(Convert.ToDouble(v.ToString())); } catch { return 0; }
        }

        /* ======================================================================
           1. 网易云音乐
           ====================================================================== */
        static string NetEaseCookie()
        {
            string basestr = "appver=2.0.2; os=pc; osver=Microsoft-Windows-10; deviceId=bmfm";
            var acc = Store.GetAccount("netease");
            return (acc != null && !string.IsNullOrEmpty(acc.Cookie))
                ? basestr + "; " + acc.Cookie : basestr;
        }

        static Track NetEaseTrack(JToken s)
        {
            var al = s["al"] ?? s["album"];
            var ar = s["ar"] ?? s["artists"];
            string cover = al != null ? Str(al, "picUrl") : "";
            if (string.IsNullOrEmpty(cover)) cover = Str(s, "picUrl");
            Track t = Track.Make("netease", Str(s, "id"),
                Str(s, "name"), ArtistsOf(ar),
                al != null ? Str(al, "name") : "",
                Num(s, "dt") != 0 ? Num(s, "dt") : Num(s, "duration"),
                cover);
            t.ExtraSet("fee", Str(s, "fee"));
            t.ExtraSet("mv", Str(s, "mv"));
            return t;
        }

        sealed class NetEaseImpl : ISourceImpl
        {
            public string Key { get { return "netease"; } }

            public List<Track> Search(string kw, int limit, int page)
            {
                int offset = (page - 1) * limit;
                string body = Gateway.Qs("s", kw, "type", "1", "limit", limit.ToString(),
                                        "offset", offset.ToString(), "total", "true");
                var data = AsJ(Gateway.Json("https://music.163.com/api/cloudsearch/pc", NetEaseRef,
                    NetEaseCookie(), "POST", body,
                    new[] { "content-type", "application/x-www-form-urlencoded" }));
                var songs = data?["result"]?["songs"] as JArray;
                List<Track> outp = new List<Track>();
                if (songs != null) foreach (var s in songs) outp.Add(NetEaseTrack(s));
                return outp;
            }

            public RemotePlaylist Playlist(string id)
            {
                var data = AsJ(Gateway.Json(
                    "https://music.163.com/api/v6/playlist/detail?id=" + Gateway.Encode(id) + "&n=1000&s=8",
                    NetEaseRef, NetEaseCookie(), "GET", null, null));
                var pl = data?["playlist"];
                if (pl == null) throw new Exception("歌单不存在或不可访问");
                RemotePlaylist rp = new RemotePlaylist();
                rp.Id = Str(pl, "id");
                rp.Source = "netease";
                rp.Name = Str(pl, "name");
                rp.Desc = Str(pl, "description");
                rp.Cover = Str(pl, "coverImgUrl");
                var creator = pl["creator"];
                rp.Creator = creator != null ? Str(creator, "nickname") : "";

                var tracks = pl["tracks"] as JArray;
                Dictionary<string, Track> map = new Dictionary<string, Track>();
                List<string> order = new List<string>();
                if (tracks != null)
                {
                    foreach (var s in tracks)
                    {
                        Track t = NetEaseTrack(s);
                        if (string.IsNullOrEmpty(t.Id)) continue;
                        if (!map.ContainsKey(t.Id)) { map[t.Id] = t; order.Add(t.Id); }
                    }
                }

                // v6 接口有时只返回前若干首，用 trackIds 补齐
                var trackIds = pl["trackIds"] as JArray;
                if (trackIds != null && trackIds.Count > order.Count)
                {
                    List<string> missing = new List<string>();
                    foreach (var it in trackIds)
                    {
                        string sid = Str(it, "id");
                        if (!string.IsNullOrEmpty(sid) && !map.ContainsKey(sid)) missing.Add(sid);
                    }
                    for (int i = 0; i < missing.Count; i += 400)
                    {
                        var chunk = missing.Skip(i).Take(400).ToList();
                        try
                        {
                            var d = AsJ(Gateway.Json(
                                "https://music.163.com/api/song/detail?ids=[" + string.Join(",", chunk.ToArray()) + "]",
                                NetEaseRef, NetEaseCookie(), "GET", null, null));
                            var songs = d?["songs"] as JArray;
                            if (songs == null) continue;
                            foreach (var s in songs)
                            {
                                Track t = NetEaseTrack(s);
                                if (string.IsNullOrEmpty(t.Id) || map.ContainsKey(t.Id)) continue;
                                map[t.Id] = t;
                            }
                        }
                        catch { }
                    }
                    // 保持原顺序
                    order.Clear();
                    foreach (var it in trackIds) order.Add(Str(it, "id"));
                    order.RemoveAll(x => !map.ContainsKey(x));
                }

                foreach (var k in order) rp.Tracks.Add(map[k]);
                rp.TrackCount = rp.Tracks.Count;
                return rp;
            }

            public Resolved Resolve(Track track, string quality)
            {
                string level = quality;
                if (string.IsNullOrEmpty(level)) level = "standard";
                try
                {
                    string body = Gateway.Qs("ids", "[" + track.Id + "]", "level", level, "encodeType", "flac");
                    var data = AsJ(Gateway.Json(
                        "https://music.163.com/api/song/enhance/player/url/v1?ids=[" + track.Id + "]&level=" + level + "&encodeType=flac",
                        NetEaseRef, NetEaseCookie(), "POST", body,
                        new[] { "content-type", "application/x-www-form-urlencoded" }));
                    var arr = data?["data"] as JArray;
                    string url = arr != null && arr.Count > 0 ? Str(arr[0], "url") : "";
                    if (!string.IsNullOrEmpty(url))
                    {
                        Resolved r = new Resolved();
                        r.Url = url; r.RawUrl = url;
                        return r;
                    }
                }
                catch { /* 走外链兜底 */ }

                string fallback = "https://music.163.com/song/media/outer/url?id=" + track.Id + ".mp3";
                // outer url 对下架/付费曲目会返回一个 HTML 提示页，必须探测 content-type
                var probe = Gateway.Request(fallback, NetEaseRef, null, "GET", null,
                    new[] { "Range", "bytes=0-1" }, 8000);
                string ct = (probe.ContentType ?? "").ToLowerInvariant();
                if (!Regex.IsMatch(ct, @"audio|octet-stream|mpegurl"))
                    throw new Exception("该曲目在网易云需要会员或已下架");
                Resolved res = new Resolved();
                res.Url = fallback; res.RawUrl = fallback;
                return res;
            }

            public LyricResult Lyric(Track track)
            {
                var data = AsJ(Gateway.Json(
                    "https://music.163.com/api/song/lyric?id=" + track.Id + "&lv=1&kv=1&tv=-1",
                    NetEaseRef, NetEaseCookie(), "GET", null, null));
                LyricResult lr = new LyricResult();
                lr.Lrc = data?["lrc"]?["lyric"] != null ? data["lrc"]["lyric"].ToString() : "";
                lr.Tlyric = data?["tlyric"]?["lyric"] != null ? data["tlyric"]["lyric"].ToString() : "";
                return lr;
            }
        }

        /* ======================================================================
           2. QQ 音乐
           ====================================================================== */
        static string QqCookie()
        {
            var acc = Store.GetAccount("qq");
            return (acc != null && !string.IsNullOrEmpty(acc.Cookie)) ? acc.Cookie : "uin=; qqmusic_key=";
        }

        static string QqCover(string albummid)
        {
            if (string.IsNullOrEmpty(albummid)) return "";
            return "https://y.gtimg.cn/music/photo_new/T002R300x300M000" + albummid + ".jpg";
        }

        static Track QqTrack(JToken s)
        {
            string id = Str(s, "songmid");
            if (string.IsNullOrEmpty(id)) id = Str(s, "mid");
            if (string.IsNullOrEmpty(id)) id = Str(s, "id");
            string albumName = Str(s, "albumname");
            var albumObj = s["album"];
            if (string.IsNullOrEmpty(albumName) && albumObj != null) albumName = Str(albumObj, "name");
            string albummid = Str(s, "albummid");
            if (string.IsNullOrEmpty(albummid) && albumObj != null) albummid = Str(albumObj, "mid");
            Track t = Track.Make("qq", id, Str(s, "songname") != "" ? Str(s, "songname") :
                (Str(s, "name") != "" ? Str(s, "name") : Str(s, "title")),
                ArtistsOf(s["singer"]), albumName, Num(s, "interval") * 1000, QqCover(albummid));
            t.ExtraSet("songmid", id);
            t.ExtraSet("albummid", albummid);
            return t;
        }

        sealed class QqImpl : ISourceImpl
        {
            public string Key { get { return "qq"; } }

            public List<Track> Search(string kw, int limit, int page)
            {
                // 注意：u.y.qq.com 的 musicu.fcg 只接受 GET + data= 形式（POST 会静默返回空列表）
                var payload = new JObject(
                    new JProperty("comm", new JObject(
                        new JProperty("ct", "19"), new JProperty("cv", "1859"), new JProperty("uin", "0"))),
                    new JProperty("req", new JObject(
                        new JProperty("method", "DoSearchForQQMusicDesktop"),
                        new JProperty("module", "music.search.SearchCgiService"),
                        new JProperty("param", new JObject(
                            new JProperty("grp", 1),
                            new JProperty("num_per_page", limit),
                            new JProperty("page_num", page),
                            new JProperty("query", kw),
                            new JProperty("search_type", 0))))));
                string url = "https://u.y.qq.com/cgi-bin/musicu.fcg?format=json&data=" + Gateway.Encode(payload.ToString(Formatting.None));
                var data = AsJ(Gateway.Json(url, QqRef, QqCookie(), "GET", null, null));
                var list = data?["req"]?["data"]?["body"]?["song"]?["list"] as JArray;
                List<Track> outp = new List<Track>();
                if (list != null) foreach (var s in list)
                {
                    Track t = QqTrack(s);
                    if (!string.IsNullOrEmpty(t.Id)) outp.Add(t);
                }
                return outp;
            }

            public RemotePlaylist Playlist(string id)
            {
                string url = "https://c.y.qq.com/qzone/fcg-bin/fcg_ucc_getcdinfo_byids_cp.fcg?" + Gateway.Qs(
                    "type", "1", "json", "1", "utf8", "1", "onlysong", "0", "disstid", id,
                    "format", "json", "g_tk", "5381", "loginUin", "0", "hostUin", "0",
                    "inCharset", "utf8", "outCharset", "utf-8", "notice", "0",
                    "platform", "yqq.json", "needNewCode", "0");
                var data = AsJ(Gateway.Json(url, QqRef, QqCookie(), "GET", null, null));
                var cdlist = data?["cdlist"] as JArray;
                if (cdlist == null || cdlist.Count == 0) throw new Exception("歌单不存在或需要登录");
                var cd = cdlist[0];
                RemotePlaylist rp = new RemotePlaylist();
                rp.Id = id; rp.Source = "qq";
                rp.Name = Str(cd, "dissname");
                if (string.IsNullOrEmpty(rp.Name)) rp.Name = Str(cd, "dissname_zh");
                if (string.IsNullOrEmpty(rp.Name)) rp.Name = "QQ 歌单";
                rp.Desc = Str(cd, "desc");
                rp.Cover = Str(cd, "logo");
                rp.Creator = Str(cd, "nickname");
                var songlist = cd["songlist"] as JArray;
                if (songlist != null) foreach (var s in songlist) rp.Tracks.Add(QqTrack(s));
                rp.TrackCount = rp.Tracks.Count;
                return rp;
            }

            public Resolved Resolve(Track track, string quality)
            {
                string mid = track.ExtraGet("songmid");
                if (string.IsNullOrEmpty(mid)) mid = track.Id;
                var payload = new JObject(
                    new JProperty("req_0", new JObject(
                        new JProperty("module", "vkey.GetVkeyServer"),
                        new JProperty("method", "CgiGetVkey"),
                        new JProperty("param", new JObject(
                            new JProperty("guid", Uuid()),
                            new JProperty("songmid", new JArray(mid)),
                            new JProperty("songtype", new JArray(0)),
                            new JProperty("uin", "0"),
                            new JProperty("loginflag", 1),
                            new JProperty("platform", "20"))))),
                    new JProperty("comm", new JObject(
                        new JProperty("uin", 0), new JProperty("format", "json"),
                        new JProperty("ct", 24), new JProperty("cv", 0))));
                string url = "https://u.y.qq.com/cgi-bin/musicu.fcg?format=json&data=" + Gateway.Encode(payload.ToString(Formatting.None));
                var data = AsJ(Gateway.Json(url, QqRef, QqCookie(), "GET", null, null));
                var infos = data?["req_0"]?["data"]?["midurlinfo"] as JArray;
                if (infos == null || infos.Count == 0) throw new Exception("QQ 音乐未返回播放地址（付费或版权受限曲目）");
                string purl = Str(infos[0], "purl");
                if (string.IsNullOrEmpty(purl)) throw new Exception("QQ 音乐未返回播放地址（付费或版权受限曲目）");
                var sips = data?["req_0"]?["data"]?["sip"] as JArray;
                string sip = sips != null && sips.Count > 0 ? sips[0].ToString() : "https://ws.stream.qqmusic.qq.com/";
                string raw = sip.TrimEnd('/') + "/" + purl.TrimStart('/');
                Resolved r = new Resolved();
                r.Url = raw; r.RawUrl = raw;
                return r;
            }

            public LyricResult Lyric(Track track)
            {
                string mid = track.ExtraGet("songmid");
                if (string.IsNullOrEmpty(mid)) mid = track.Id;
                string url = "https://c.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg?songmid=" + mid +
                             "&format=json&nobase64=1&g_tk=5381";
                var data = AsJ(Gateway.Json(url, QqRef, QqCookie(), "GET", null, null));
                LyricResult lr = new LyricResult();
                lr.Lrc = Str(data, "lyric");
                lr.Tlyric = Str(data, "trans");
                return lr;
            }
        }

        /* ======================================================================
           3. 酷狗音乐
           ====================================================================== */
        static Track KgTrack(JToken s)
        {
            string filename = Str(s, "filename");
            string name = Str(s, "songname");
            if (string.IsNullOrEmpty(name)) name = Regex.Replace(filename, @"\.\w+$", "");
            string hash = Str(s, "hash");
            if (string.IsNullOrEmpty(hash)) hash = Str(s, "HASH");
            if (string.IsNullOrEmpty(hash)) hash = Str(s, "audio_id");
            string albumId = Str(s, "album_id");
            Track t = Track.Make("kugou", hash, name, Str(s, "singername") != "" ? Str(s, "singername") : Str(s, "author_name"),
                Str(s, "album_name"), Num(s, "duration") * 1000,
                string.IsNullOrEmpty(albumId) ? "" : "https://imge.kugou.com/stdmusic/240/" + albumId + ".jpg");
            t.ExtraSet("hash", hash);
            t.ExtraSet("albumId", albumId);
            t.ExtraSet("albumAudioId", Str(s, "album_audio_id"));
            return t;
        }

        sealed class KugouImpl : ISourceImpl
        {
            public string Key { get { return "kugou"; } }

            public List<Track> Search(string kw, int limit, int page)
            {
                // mobilecdn.kugou.com 的 HTTPS 端点在部分网络下握手失败，统一走 HTTP
                string url = "http://mobilecdn.kugou.com/api/v3/search/song?format=json&keyword=" +
                    Gateway.Encode(kw) + "&page=" + page + "&pagesize=" + limit + "&showtype=1";
                var data = AsJ(Gateway.Json(url, KgRef, null, "GET", null, null));
                var info = data?["data"]?["info"] as JArray;
                List<Track> outp = new List<Track>();
                if (info != null) foreach (var s in info)
                {
                    Track t = KgTrack(s);
                    if (!string.IsNullOrEmpty(t.Id)) outp.Add(t);
                }
                return outp;
            }

            public RemotePlaylist Playlist(string id)
            {
                string url = "http://mobilecdn.kugou.com/api/v3/special/song?specialid=" + id +
                    "&page=1&pagesize=200&version=9108&plat=0&area_code=1";
                var data = AsJ(Gateway.Json(url, KgRef, null, "GET", null, null));
                var info = data?["data"]?["info"] as JArray;
                RemotePlaylist rp = new RemotePlaylist();
                rp.Id = id; rp.Source = "kugou";
                rp.Name = "酷狗歌单 " + id;
                if (info != null) foreach (var s in info)
                {
                    Track t = KgTrack(s);
                    if (!string.IsNullOrEmpty(t.Id)) rp.Tracks.Add(t);
                }
                rp.TrackCount = rp.Tracks.Count;
                if (rp.Tracks.Count > 0) rp.Cover = rp.Tracks[0].Cover;
                return rp;
            }

            public Resolved Resolve(Track track, string quality)
            {
                string hash = track.ExtraGet("hash");
                if (string.IsNullOrEmpty(hash)) hash = track.Id;
                var data = AsJ(Gateway.Json(
                    "https://m.kugou.com/app/i/getSongInfo.php?cmd=playInfo&hash=" + hash,
                    "https://m.kugou.com/", null, "GET", null,
                    new[] { "User-Agent", "Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148" }));
                string play = Str(data, "url");
                if (string.IsNullOrEmpty(play))
                {
                    var backup = data?["backup_url"];
                    if (backup is JArray && ((JArray)backup).Count > 0) play = backup[0].ToString();
                    else if (backup != null && backup.Type != JTokenType.Null) play = backup.ToString();
                }
                if (string.IsNullOrEmpty(play))
                {
                    var priv = data?["privilege"] ?? data?["sqprivilege"];
                    throw new Exception(priv != null ? "酷狗该曲目需要 VIP 或已下架" : "酷狗未返回播放地址");
                }
                Resolved r = new Resolved();
                r.Url = play; r.RawUrl = play;
                string img = Str(data, "imgUrl");
                if (!string.IsNullOrEmpty(img)) r.Cover = img.Replace("{size}", "240");
                return r;
            }

            public LyricResult Lyric(Track track)
            {
                LyricResult lr = new LyricResult();
                try
                {
                    string hash = track.ExtraGet("hash");
                    if (string.IsNullOrEmpty(hash)) hash = track.Id;
                    var search = AsJ(Gateway.Json(
                        "https://krcs.kugou.com/search?ver=1&man=yes&client=mobi&keyword=&duration=&hash=" + hash,
                        KgRef, null, "GET", null, null));
                    var cands = search?["candidates"] as JArray;
                    if (cands == null || cands.Count == 0) return lr;
                    var cand = cands[0];
                    var dl = AsJ(Gateway.Json(
                        "https://lyrics.kugou.com/download?ver=1&client=pc&id=" + Str(cand, "id") +
                        "&accesskey=" + Str(cand, "accesskey") + "&fmt=lrc&charset=utf8",
                        KgRef, null, "GET", null, null));
                    string content = Str(dl, "content");
                    if (!string.IsNullOrEmpty(content))
                    {
                        try { lr.Lrc = Encoding.UTF8.GetString(Convert.FromBase64String(content)); }
                        catch { lr.Lrc = content; }
                    }
                }
                catch { }
                return lr;
            }
        }

        /* ======================================================================
           4. 酷我音乐
           ====================================================================== */
        static Track KwTrack(JToken s)
        {
            string ridRaw = Str(s, "MUSICRID");
            if (string.IsNullOrEmpty(ridRaw)) ridRaw = Str(s, "rid");
            string rid = ridRaw.Replace("MUSIC_", "");
            string shortPic = Str(s, "web_albumpic_short");
            string cover = !string.IsNullOrEmpty(shortPic)
                ? "https://img1.kuwo.cn/star/albumcover/" + shortPic
                : (Str(s, "albumpic") != "" ? Str(s, "albumpic") : Str(s, "pic"));
            Track t = Track.Make("kuwo", rid,
                Unescape(Str(s, "SONGNAME") != "" ? Str(s, "SONGNAME") : Str(s, "name")),
                Unescape(Str(s, "ARTIST") != "" ? Str(s, "ARTIST") : Str(s, "artist")),
                Unescape(Str(s, "ALBUM") != "" ? Str(s, "ALBUM") : Str(s, "album")),
                Num(s, "DURATION") * 1000, cover);
            t.ExtraSet("rid", rid);
            return t;
        }

        sealed class KuwoImpl : ISourceImpl
        {
            public string Key { get { return "kuwo"; } }

            public List<Track> Search(string kw, int limit, int page)
            {
                string url = "http://search.kuwo.cn/r.s?all=" + Gateway.Encode(kw) +
                    "&ft=music&itemset=web_2013&client=kt&pn=" + (page - 1) + "&rn=" + limit +
                    "&rformat=json&encoding=utf8";
                var r = Gateway.Request(url, KwRef, null, "GET", null, null, 15000);
                var data = AsJ(Gateway.LooseJson(r.Text));
                var list = data?["abslist"] as JArray;
                List<Track> outp = new List<Track>();
                if (list != null) foreach (var s in list)
                {
                    Track t = KwTrack(s);
                    if (!string.IsNullOrEmpty(t.Id)) outp.Add(t);
                }
                return outp;
            }

            public RemotePlaylist Playlist(string id)
            {
                string url = "http://nplserver.kuwo.cn/pl.svc?op=getlistinfo&pid=" + id +
                    "&pn=0&rn=200&encode=utf8&keyset=pl2012&identity=kuwo&pcmp4=1&vipver=MUSIC_9.0.3.0_W1&newver=1";
                var r = Gateway.Request(url, KwRef, null, "GET", null, null, 15000);
                var data = AsJ(Gateway.LooseJson(r.Text));
                var list = data?["musiclist"] as JArray;
                if (list == null) list = data?["abslist"] as JArray;
                RemotePlaylist rp = new RemotePlaylist();
                rp.Id = id; rp.Source = "kuwo";
                rp.Name = Str(data, "title");
                if (string.IsNullOrEmpty(rp.Name)) rp.Name = "酷我歌单 " + id;
                rp.Desc = Str(data, "info");
                rp.Cover = Str(data, "pic");
                rp.Creator = Str(data, "uname");
                if (list != null) foreach (var s in list)
                {
                    Track t = KwTrack(s);
                    if (!string.IsNullOrEmpty(t.Id)) rp.Tracks.Add(t);
                }
                rp.TrackCount = rp.Tracks.Count;
                if (string.IsNullOrEmpty(rp.Cover) && rp.Tracks.Count > 0) rp.Cover = rp.Tracks[0].Cover;
                return rp;
            }

            public Resolved Resolve(Track track, string quality)
            {
                string rid = track.ExtraGet("rid");
                if (string.IsNullOrEmpty(rid)) rid = track.Id;
                string url = "https://antiserver.kuwo.cn/anti.s?type=convert_url&format=mp3&response=url&rid=MUSIC_" + rid;
                var r = Gateway.Request(url, KwRef, null, "GET", null, null, 15000);
                string play = (r.Text ?? "").Trim();
                if (!play.StartsWith("http")) throw new Exception("酷我未返回可用播放地址");
                Resolved res = new Resolved();
                res.Url = play; res.RawUrl = play;
                return res;
            }

            public LyricResult Lyric(Track track)
            {
                LyricResult lr = new LyricResult();
                try
                {
                    string rid = track.ExtraGet("rid");
                    if (string.IsNullOrEmpty(rid)) rid = track.Id;
                    var data = AsJ(Gateway.Json(
                        "https://m.kuwo.cn/newh5/singles/songinfoandlrc?musicId=" + rid,
                        "https://m.kuwo.cn/", null, "GET", null, null));
                    var lrclist = data?["data"]?["lrclist"] as JArray;
                    if (lrclist == null) return lr;
                    StringBuilder sb = new StringBuilder();
                    foreach (var l in lrclist)
                    {
                        long ms = Num(l, "time");
                        long min = ms / 60000, sec = (ms % 60000) / 1000, frac = ms % 1000;
                        sb.Append("[").Append(min.ToString("00")).Append(":")
                          .Append(sec.ToString("00")).Append(".")
                          .Append(frac.ToString("00")).Append("]").Append(Str(l, "lineLyric"))
                          .Append('\n');
                    }
                    lr.Lrc = sb.ToString();
                }
                catch { }
                return lr;
            }
        }

        /* ======================================================================
           5. 咪咕音乐
           ====================================================================== */
        /// <summary>
        /// 咪咕搜索结果里没有时长字段，但 rateFormats 给出了各音质文件大小。
        /// PQ 码率固定 128kbps ≈ 16 字节/毫秒，实测反推误差 &lt; 1%。
        /// （精确时长可再查 resourceinfo.do?copyrightId=X&amp;resourceType=2 的 length 字段）
        /// </summary>
        static long MiguDurationFromSize(JToken s)
        {
            var rf = s["rateFormats"] as JArray;
            if (rf == null) rf = s["newRateFormats"] as JArray;
            if (rf == null) return 0;
            foreach (var f in rf)
            {
                string type = Str(f, "formatType");
                if (type != "PQ" && type != "LQ" && type != "HQ") continue;
                long size = Num(f, "size");
                if (size <= 0) continue;
                // PQ=128kbps → 16 B/ms；LQ=64kbps → 8 B/ms；HQ=320kbps → 40 B/ms
                double perMs = type == "PQ" ? 16.0 : type == "LQ" ? 8.0 : 40.0;
                long ms = (long)(size / perMs);
                if (ms > 1000) return ms;
            }
            return 0;
        }

        static string MiguCover(JToken s)
        {
            var items = s["imgItems"] as JArray;
            if (items != null && items.Count > 0)
            {
                JToken pick = null;
                foreach (var i in items) if (Str(i, "imgSizeType") == "03") { pick = i; break; }
                if (pick == null)
                    foreach (var i in items) if (Str(i, "imgSizeType") == "02") { pick = i; break; }
                if (pick == null) pick = items[0];
                string v = Str(pick, "img");
                if (!string.IsNullOrEmpty(v)) return v;
            }
            foreach (var k in new[] { "img3", "img2", "img1", "albumImg" })
            {
                string v = Str(s, k);
                if (!string.IsNullOrEmpty(v)) return v;
            }
            return "";
        }

        sealed class MiguImpl : ISourceImpl
        {
            public string Key { get { return "migu"; } }

            public List<Track> Search(string kw, int limit, int page)
            {
                string sw = Gateway.Encode("{\"song\":1,\"album\":0,\"singer\":0,\"tag\":0,\"playlist\":0}");
                // channel 参数缺失时接口会返回空结果，必须带上
                string url = "https://app.c.nf.migu.cn/MIGUM2.0/v1.0/content/search_all.do?isCorrect=1&text=" +
                    Gateway.Encode(kw) + "&pageNo=" + page + "&pageSize=" + limit +
                    "&channel=014000D&searchSwitch=" + sw;
                var data = AsJ(Gateway.Json(url, MgRef, null, "GET", null,
                    new[] { "channel", "014000D" }));
                var list = data?["songResultData"]?["result"] as JArray;
                if (list == null) list = data?["songResultData"]?["resultList"] as JArray;
                List<Track> outp = new List<Track>();
                // 接口一页固定返回 20 条且可能重复出现同一首歌，这里按 id 去重并截断到 limit
                var seen = new HashSet<string>();
                if (list != null) foreach (var s in list)
                {
                    string id = Str(s, "id");
                    if (string.IsNullOrEmpty(id)) id = Str(s, "copyrightId");
                    if (string.IsNullOrEmpty(id)) continue;
                    if (!seen.Add(id)) continue;
                    var singerArr = s["singers"] ?? s["singerList"];
                    string artist = "";
                    if (singerArr is JArray)
                        artist = string.Join(" / ", ((JArray)singerArr).Select(x => Str(x, "name")).Where(x => x != "").ToArray());
                    string album = "";
                    var albums = s["albums"] as JArray;
                    if (albums != null && albums.Count > 0) album = Str(albums[0], "name");
                    if (string.IsNullOrEmpty(album)) album = Str(s, "albumName");
                    long dur = Num(s, "duration");
                    if (dur == 0) dur = Num(s, "length");
                    // 咪咕搜索结果不带时长字段，用 PQ 码率文件大小反推（实测误差 < 1%）
                    if (dur <= 0) dur = MiguDurationFromSize(s);
                    string name = Str(s, "name");
                    if (string.IsNullOrEmpty(name)) name = Str(s, "songName");
                    Track t = Track.Make("migu", id, StripHtml(name),
                        StripHtml(artist), StripHtml(album), dur, MiguCover(s));
                    t.ExtraSet("copyrightId", Str(s, "copyrightId"));
                    t.ExtraSet("contentId", Str(s, "contentId"));
                    outp.Add(t);
                    if (outp.Count >= limit) break;
                }
                return outp;
            }

            public RemotePlaylist Playlist(string id)
            {
                string url = "https://app.c.nf.migu.cn/MIGUM2.0/v1.0/content/query_playlist_detail.do?playlistId=" + id;
                var data = AsJ(Gateway.Json(url, MgRef, null, "GET", null, null));
                var list = data?["data"]?["songList"] as JArray;
                RemotePlaylist rp = new RemotePlaylist();
                rp.Id = id; rp.Source = "migu";
                rp.Name = Str(data?["data"], "playListName");
                if (string.IsNullOrEmpty(rp.Name)) rp.Name = "咪咕歌单 " + id;
                rp.Desc = Str(data?["data"], "summary");
                rp.Cover = Str(data?["data"], "img3");
                var seen = new HashSet<string>();
                if (list != null) foreach (var s in list)
                {
                    string sid = Str(s, "copyrightId");
                    if (string.IsNullOrEmpty(sid)) sid = Str(s, "id");
                    if (string.IsNullOrEmpty(sid)) continue;
                    if (!seen.Add(sid)) continue;
                    var singerArr = s["singerList"] ?? s["singers"];
                    string artist = "";
                    if (singerArr is JArray)
                        artist = string.Join(" / ", ((JArray)singerArr).Select(x => Str(x, "name")).Where(x => x != "").ToArray());
                    long dur = Num(s, "duration");
                    if (dur <= 0) dur = MiguDurationFromSize(s);
                    string sname = Str(s, "songName");
                    if (string.IsNullOrEmpty(sname)) sname = Str(s, "name");
                    Track t = Track.Make("migu", sid, StripHtml(sname),
                        StripHtml(artist), StripHtml(Str(s, "albumName")), dur, MiguCover(s));
                    rp.Tracks.Add(t);
                }
                rp.TrackCount = rp.Tracks.Count;
                if (string.IsNullOrEmpty(rp.Cover) && rp.Tracks.Count > 0) rp.Cover = rp.Tracks[0].Cover;
                return rp;
            }

            public Resolved Resolve(Track track, string quality)
            {
                throw new Exception("咪咕音频地址需要鉴权，已自动尝试其它音源");
            }

            public LyricResult Lyric(Track track) { return new LyricResult(); }
        }

        /* ======================================================================
           6. 哔哩哔哩
           ====================================================================== */
        static string BiliCookie()
        {
            var acc = Store.GetAccount("bilibili");
            return (acc != null && !string.IsNullOrEmpty(acc.Cookie))
                ? acc.Cookie : "buvid3=" + Uuid() + "-infoc";
        }

        static Track BiliTrack(JToken v)
        {
            string title = StripHtml(Str(v, "title"));
            long dur = 0;
            var dv = v["duration"];
            if (dv != null && dv.Type == JTokenType.String)
            {
                string[] parts = dv.ToString().Split(':');
                foreach (var p in parts) { int n; if (int.TryParse(p, out n)) dur = dur * 60 + n; }
                dur *= 1000;
            }
            else dur = Num(v, "duration") * 1000;
            string pic = Str(v, "pic");
            if (pic.StartsWith("//")) pic = "https:" + pic;
            Track t = Track.Make("bilibili", Str(v, "bvid"), title,
                Str(v, "author") != "" ? Str(v, "author") : "B站 UP 主",
                "哔哩哔哩", dur, pic);
            t.ExtraSet("bvid", Str(v, "bvid"));
            t.ExtraSet("aid", Str(v, "aid"));
            return t;
        }

        sealed class BiliImpl : ISourceImpl
        {
            public string Key { get { return "bilibili"; } }

            public List<Track> Search(string kw, int limit, int page)
            {
                string url = "https://api.bilibili.com/x/web-interface/search/type?search_type=video&keyword=" +
                    Gateway.Encode(kw) + "&page=" + page + "&page_size=" + Math.Min(limit, 50);
                var data = AsJ(Gateway.Json(url, BiliSearchRef, BiliCookie(), "GET", null, null));
                var list = data?["data"]?["result"] as JArray;
                List<Track> outp = new List<Track>();
                if (list != null) foreach (var s in list)
                {
                    Track t = BiliTrack(s);
                    if (string.IsNullOrEmpty(t.Id)) continue;
                    // B 站搜出来的多半是「50 首精选合集」这类几十分钟的合辑，
                    // 混在单曲搜索结果里毫无意义，直接过滤掉（单集视频通常 3~8 分钟）。
                    if (t.Duration > 10 * 60 * 1000) continue;
                    outp.Add(t);
                }
                return outp;
            }

            public RemotePlaylist Playlist(string id)
            {
                throw new Exception("B 站收藏夹需要登录 Cookie，请在「平台账号」中绑定");
            }

            public Resolved Resolve(Track track, string quality)
            {
                string bvid = track.ExtraGet("bvid");
                if (string.IsNullOrEmpty(bvid)) bvid = track.Id;
                var view = AsJ(Gateway.Json("https://api.bilibili.com/x/web-interface/view?bvid=" + bvid,
                    BiliRef, BiliCookie(), "GET", null, null));
                string cid = Str(view?["data"], "cid");
                if (string.IsNullOrEmpty(cid))
                {
                    var pages = view?["data"]?["pages"] as JArray;
                    if (pages != null && pages.Count > 0) cid = Str(pages[0], "cid");
                }
                if (string.IsNullOrEmpty(cid)) throw new Exception("无法获取视频 cid");

                var play = AsJ(Gateway.Json(
                    "https://api.bilibili.com/x/player/playurl?bvid=" + bvid + "&cid=" + cid + "&fnval=16&fnver=0&fourk=1",
                    "https://www.bilibili.com/video/" + bvid, BiliCookie(), "GET", null, null));
                var dash = play?["data"]?["dash"];
                string raw = "";
                var audios = dash?["audio"] as JArray;
                if (audios != null && audios.Count > 0)
                {
                    var best = audios.OrderByDescending(a => Num(a, "bandwidth")).First();
                    raw = Str(best, "baseUrl");
                    if (string.IsNullOrEmpty(raw)) raw = Str(best, "base_url");
                }
                else
                {
                    var durl = play?["data"]?["durl"] as JArray;
                    if (durl != null && durl.Count > 0) raw = Str(durl[0], "url");
                }
                if (string.IsNullOrEmpty(raw)) throw new Exception("B 站未返回音频流");
                Resolved r = new Resolved();
                r.Url = raw; r.RawUrl = raw;
                return r;
            }

            public LyricResult Lyric(Track track) { return new LyricResult(); }
        }

        /* ======================================================================
           7~9. 第三方聚合站（歌曲宝 / 下歌宝 / 歌曲海）
           复用 desktop/src/Aggregator.cs 的实现（C# 原生移植，无 HTTP 服务）
           ====================================================================== */
        sealed class AggImpl : ISourceImpl
        {
            readonly string _key;
            public AggImpl(string key) { _key = key; }
            public string Key { get { return _key; } }

            public List<Track> Search(string kw, int limit, int page)
            {
                string json = Aggregator.Search(_key, kw, limit);
                var data = AsJ(json);
                if (data == null || !data.Value<bool>("ok")) throw new Exception("聚合站搜索失败");
                var list = data["list"] as JArray;
                List<Track> outp = new List<Track>();
                if (list != null) foreach (var s in list)
                {
                    Track t = Track.Make(_key, Str(s, "id"), Str(s, "name"), Str(s, "artist"),
                        Str(s, "album"), Num(s, "duration"), Str(s, "cover"));
                    if (!string.IsNullOrEmpty(t.Id)) outp.Add(t);
                }
                return outp;
            }

            public RemotePlaylist Playlist(string id)
            {
                throw new Exception(SourceInfo.Of(_key).Name + " 不支持歌单读取");
            }

            public Resolved Resolve(Track track, string quality)
            {
                string json = Aggregator.Resolve(_key, track.Id);
                var data = AsJ(json);
                if (data == null || !data.Value<bool>("ok"))
                    throw new Exception(Str(data, "error") != "" ? Str(data, "error") : "取址失败");
                Resolved r = new Resolved();
                r.Url = Str(data, "url");
                r.RawUrl = r.Url;
                r.Cover = Str(data, "cover");
                r.Duration = Num(data, "duration");
                return r;
            }

            public LyricResult Lyric(Track track) { return new LyricResult(); }
        }

        /* ======================================================================
           统一入口
           ====================================================================== */
        /// <summary>
        /// 并发搜索多个音源（最多 4 路并行），失败静默跳过但会记进 failures。
        ///
        /// 关键点：
        ///   · 必须并发 —— 9 个音源串行跑，一个 15 秒超时就够用户等两分半
        ///   · 必须去重 —— 历史上 enabledSources 膨胀到 351 项，直接把请求量乘了几十倍
        ///   · 结果按 source:id 去重，避免同一首歌在列表里出现多次
        /// </summary>
        public static List<Track> SearchAll(string keyword, List<string> sources, int limit, int page, out List<string> failures)
        {
            return SearchAll(keyword, sources, limit, page, out failures, null);
        }

        /// <summary>
        /// 并发搜索多个音源（最多 4 路并行）。
        /// onProgress(sourceKey, doneCount, totalCount) 用于把进度实时回报给界面。
        /// </summary>
        public static List<Track> SearchAll(string keyword, List<string> sources, int limit, int page,
                                            out List<string> failures, Action<string, int, int> onProgress)
        {
            failures = new List<string>();
            List<Track> result = new List<Track>();
            string kw = (keyword ?? "").Trim();
            if (kw.Length == 0) return result;

            var pref = new HashSet<string>(Store.State.settings.prefSources ?? new List<string>());

            // 1) 音源去重 + 过滤非法 key
            var valid = new HashSet<string>(AllKeyList);
            var seenSrc = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            var enabled = new List<string>();
            foreach (var raw in sources ?? Store.State.settings.enabledSources ?? new List<string>())
            {
                if (string.IsNullOrEmpty(raw)) continue;
                string key = raw.Trim().ToLowerInvariant();
                if (!valid.Contains(key)) continue;
                if (!seenSrc.Add(key)) continue;
                enabled.Add(key);
            }
            if (enabled.Count == 0) enabled = AllKeyList.ToList();

            // 偏好音源排到最前（先发起请求、先拿到结果）
            var ordered = enabled.OrderBy(s => pref.Contains(s) ? 0 : 1).ToList();

            // 2) 并发执行（最多 4 路），用 ManualResetEvent 限制并发度
            int maxParallel = 4;
            var buckets = new List<Track>[ordered.Count];
            var errors = new string[ordered.Count];
            int _done = 0;
            using (var gate = new System.Threading.SemaphoreSlim(maxParallel, maxParallel))
            {
                var threads = new List<Thread>();
                for (int i = 0; i < ordered.Count; i++)
                {
                    int idx = i;
                    Thread th = new Thread(delegate()
                    {
                        gate.Wait();
                        try
                        {
                            string src = ordered[idx];
                            var impl = Get(src);
                            if (impl == null) { buckets[idx] = new List<Track>(); return; }
                            try { buckets[idx] = impl.Search(kw, limit, page) ?? new List<Track>(); }
                            catch (Exception e) { errors[idx] = SourceInfo.Of(src).Name + "：" + e.Message; buckets[idx] = new List<Track>(); }
                            try
                            {
                                int done = System.Threading.Interlocked.Increment(ref _done);
                                if (onProgress != null) onProgress(src, done, ordered.Count);
                            }
                            catch { }
                        }
                        finally { gate.Release(); }
                    });
                    th.IsBackground = true;
                    threads.Add(th);
                    th.Start();
                }
                foreach (Thread th in threads) th.Join();
            }

            for (int i = 0; i < ordered.Count; i++)
                if (!string.IsNullOrEmpty(errors[i])) failures.Add(errors[i]);

            // 3) 交错合并，让各平台结果都有露面机会（与前端 searchAll 一致）
            int maxLen = 0;
            for (int i = 0; i < buckets.Length; i++)
                if (buckets[i] != null && buckets[i].Count > maxLen) maxLen = buckets[i].Count;
            var seenTrack = new HashSet<string>();
            for (int i = 0; i < maxLen; i++)
                for (int b = 0; b < buckets.Length; b++)
                {
                    if (buckets[b] == null || i >= buckets[b].Count) continue;
                    Track t = buckets[b][i];
                    if (t == null) continue;
                    if (!seenTrack.Add(t.KeyOf())) continue;
                    result.Add(t);
                }
            return result;
        }

        public static List<Track> SearchOne(string source, string keyword, int limit, int page)
        {
            var impl = Get(source);
            if (impl == null) throw new Exception("未知音源 " + source);
            return impl.Search(keyword, limit, page);
        }

        /// <summary>取歌单详情。返回的是歌单对象（不是数组）—— v1.3.0 在这栽过</summary>
        public static RemotePlaylist GetPlaylist(string source, string id)
        {
            var impl = Get(source);
            if (impl == null) throw new Exception("未知音源 " + source);
            var pl = impl.Playlist(id);
            if (pl == null) throw new Exception(SourceInfo.Of(source).Name + " 暂不支持歌单读取");
            // 同一首歌在歌单里重复出现时去掉重复项
            var seen = new HashSet<string>();
            var outp = new List<Track>();
            foreach (var t in pl.Tracks)
            {
                if (t == null) continue;
                string k = string.IsNullOrEmpty(t.Key) ? t.KeyOf() : t.Key;
                if (!seen.Add(k)) continue;
                outp.Add(t);
            }
            pl.Tracks = outp;
            if (pl.TrackCount == 0) pl.TrackCount = outp.Count;
            return pl;
        }

        /// <summary>在聚合站里找可播放的转存版本</summary>
        public static Track FindAggregatorMatch(Track track)
        {
            var enabled = Store.State.settings.enabledSources ?? new List<string>();
            var sites = AggKeys.Where(k => enabled.Contains(k) && Get(k) != null).ToList();
            if (sites.Count == 0) return null;

            string query = (track.Name + " " + FirstArtist(track.Artist)).Trim();
            Track best = null;
            double bestScore = 0;
            foreach (var site in sites)
            {
                try
                {
                    var list = Get(site).Search(query, 10, 1);
                    foreach (var cand in list)
                    {
                        double score = Similarity(cand.Name, track.Name) * 0.65 +
                                       Similarity(cand.Artist, track.Artist) * 0.35;
                        if (score > bestScore) { bestScore = score; best = cand; }
                    }
                    if (bestScore >= 0.88) break;   // 已经足够确定，不必再问下一家
                }
                catch { }
            }
            return bestScore >= 0.62 ? best : null;
        }

        /// <summary>在其它常规音源里找同名歌曲，按相似度倒序返回前若干个候选</summary>
        public static List<Track> FindAlternatives(Track track)
        {
            var pref = new HashSet<string>(Store.State.settings.prefSources ?? new List<string>());
            var enabled = (Store.State.settings.enabledSources ?? new List<string>())
                .Where(s => s != track.Source && Get(s) != null && !AggKeys.Contains(s))
                .OrderBy(s => pref.Contains(s) ? 0 : 1).ToList();
            string query = (track.Name + " " + FirstArtist(track.Artist)).Trim();
            var scored = new List<KeyValuePair<Track, double>>();

            foreach (var src in enabled)
            {
                try
                {
                    var list = Get(src).Search(query, 8, 1);
                    foreach (var cand in list)
                    {
                        double score = Similarity(cand.Name, track.Name) * 0.65 +
                                       Similarity(cand.Artist, track.Artist) * 0.35;
                        if (score >= 0.62) scored.Add(new KeyValuePair<Track, double>(cand, score));
                    }
                }
                catch { }
            }

            // 偏好音源加一点点分：同分或略低时优先选它，但压不过明显更准的匹配
            scored = scored.OrderByDescending(kv => kv.Value + (pref.Contains(kv.Key.Source) ? 0.08 : 0)).ToList();

            // 同一音源最多保留 2 个候选，避免连续在同一个源上失败
            var perSource = new Dictionary<string, int>();
            var outp = new List<Track>();
            foreach (var kv in scored)
            {
                int n;
                perSource.TryGetValue(kv.Key.Source, out n);
                if (n >= 2) continue;
                perSource[kv.Key.Source] = n + 1;
                outp.Add(kv.Key);
                if (outp.Count >= 6) break;
            }
            return outp;
        }

        /// <summary>解析播放地址：原源 → 聚合站 → 其它音源，逐级降级（每级都验一次音频）</summary>
        public static Resolved ResolveTrack(Track track, bool allowFallback, out List<string> errors)
        {
            errors = new List<string>();
            if (track.Source == "local" && !string.IsNullOrEmpty(track.ExtraGet("localPath")))
            {
                Resolved lr = new Resolved();
                lr.Url = track.ExtraGet("localPath");
                lr.RawUrl = lr.Url;
                lr.IsLocal = true;
                return lr;
            }

            var impl = Get(track.Source);
            if (impl == null) throw new Exception("未知音源 " + track.Source);

            string lastError = "";
            try
            {
                var direct = impl.Resolve(track, Store.State.settings.quality);
                if (!string.IsNullOrEmpty(direct.Url) && Gateway.QuickAudioCheck(direct.Url, null, 9000))
                    return direct;
                lastError = SourceInfo.Of(track.Source).Name + " 返回的地址无法播放";
            }
            catch (Exception e)
            {
                if (!allowFallback) throw;
                lastError = e.Message;
            }
            errors.Add(string.IsNullOrEmpty(lastError) ? "原音源不可用" : lastError);

            // 第 1 级：聚合站
            if (!AggKeys.Contains(track.Source))
            {
                try
                {
                    var agg = FindAggregatorMatch(track);
                    if (agg != null)
                    {
                        var res = Get(agg.Source).Resolve(agg, Store.State.settings.quality);
                        if (!string.IsNullOrEmpty(res.Url) && Gateway.QuickAudioCheck(res.Url, null, 9000))
                        {
                            res.FallbackFrom = track.Source;
                            res.Matched = agg;
                            return res;
                        }
                        errors.Add(SourceInfo.Of(agg.Source).Short + " 地址不可用");
                    }
                }
                catch (Exception err) { errors.Add(err.Message); }
            }

            // 第 2 级：其它常规音源
            foreach (var alt in FindAlternatives(track))
            {
                try
                {
                    var res = Get(alt.Source).Resolve(alt, Store.State.settings.quality);
                    if (string.IsNullOrEmpty(res.Url) || !Gateway.QuickAudioCheck(res.Url, null, 9000))
                    {
                        errors.Add(SourceInfo.Of(alt.Source).Short + " 地址不可用");
                        continue;
                    }
                    res.FallbackFrom = track.Source;
                    res.Matched = alt;
                    return res;
                }
                catch (Exception err) { errors.Add(err.Message); }
            }

            throw new Exception("所有音源都无法播放（" + errors[errors.Count - 1] + "）");
        }

        /// <summary>取歌词</summary>
        public static LyricResult GetLyric(Track track)
        {
            var impl = Get(track.Source);
            if (impl == null) return new LyricResult();
            try { return impl.Lyric(track); }
            catch { return new LyricResult(); }
        }

        /// <summary>解析 LRC 文本为有序歌词行</summary>
        public static List<LyricLine> ParseLrc(string lrc)
        {
            List<LyricLine> outp = new List<LyricLine>();
            if (string.IsNullOrEmpty(lrc)) return outp;
            var re = new Regex(@"\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]");
            foreach (var raw in lrc.Split(new[] { "\r\n", "\n" }, StringSplitOptions.None))
            {
                var matches = re.Matches(raw);
                if (matches.Count == 0) continue;
                string text = re.Replace(raw, "").Trim();
                if (text.Length == 0) continue;
                foreach (Match m in matches)
                {
                    int min = int.Parse(m.Groups[1].Value);
                    int sec = int.Parse(m.Groups[2].Value);
                    int ms = 0;
                    if (m.Groups[3].Success)
                    {
                        string g = m.Groups[3].Value.PadRight(3, '0');
                        ms = int.Parse(g);
                    }
                    LyricLine ll = new LyricLine();
                    ll.Time = min * 60000L + sec * 1000L + ms;
                    ll.Text = text;
                    outp.Add(ll);
                }
            }
            return outp.OrderBy(l => l.Time).ToList();
        }

        /// <summary>首页榜单定义（网易云榜单 id 长期稳定）</summary>
        public static readonly KeyValuePair<string, string>[] TopLists =
        {
            new KeyValuePair<string, string>("19723756", "飙升榜"),
            new KeyValuePair<string, string>("3779629", "新歌榜"),
            new KeyValuePair<string, string>("3778678", "热歌榜"),
            new KeyValuePair<string, string>("2884035", "原创榜"),
        };
    }
}
