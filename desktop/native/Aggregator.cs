// ============================================================================
// Aggregator.cs — 第三方聚合音乐站（歌曲宝 / 下歌宝 / 歌曲海）
//
// 这些站点把各平台的音频转存了一遍，所以主音源放不了的会员曲目，
// 在这里通常能拿到直链。共同套路是「详情页发一次性 play_id + Session，
// 再 POST 取址接口」，因此必须用 Cookie Jar 保持同一会话。
// ============================================================================
using System;
using System.Collections.Generic;
using System.IO;
using System.IO.Compression;
using System.Net;
using System.Text;
using System.Text.RegularExpressions;

namespace BMFreeMusic
{
    internal static class Aggregator
    {
        private const string UA =
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36";

        private static readonly Dictionary<string, string> Sites = new Dictionary<string, string>
        {
            { "gequbao", "https://www.gequbao.com" },
            { "xiagebao", "https://www.xiagebao.com" },
            { "gequhai", "https://www.gequhai.com" },
        };

        public static string SitesJson()
        {
            var sb = new StringBuilder("[");
            bool first = true;
            foreach (var kv in Sites)
            {
                if (!first) sb.Append(',');
                first = false;
                sb.Append("{\"key\":\"").Append(kv.Key)
                  .Append("\",\"base\":\"").Append(kv.Value)
                  .Append("\",\"name\":\"").Append(kv.Value.Replace("https://", ""))
                  .Append("\"}");
            }
            return sb.Append(']').ToString();
        }

        /* ---------------- Cookie Jar ---------------- */
        private static readonly Dictionary<string, Dictionary<string, string>> Jars =
            new Dictionary<string, Dictionary<string, string>>();

        private static string HostOf(string url)
        {
            try { return new Uri(url).Host; } catch { return "unknown"; }
        }

        private static void Absorb(string url, WebResponse resp)
        {
            string host = HostOf(url);
            Dictionary<string, string> jar;
            if (!Jars.TryGetValue(host, out jar))
            {
                jar = new Dictionary<string, string>();
                Jars[host] = jar;
            }
            var headers = resp.Headers;
            foreach (string raw in headers.GetValues("Set-Cookie"))
            {
                string pair = raw.Split(';')[0];
                int eq = pair.IndexOf('=');
                if (eq > 0) jar[pair.Substring(0, eq).Trim()] = pair.Substring(eq + 1).Trim();
            }
        }

        private static string CookieOf(string url)
        {
            Dictionary<string, string> jar;
            if (!Jars.TryGetValue(HostOf(url), out jar) || jar.Count == 0) return "";
            var sb = new StringBuilder();
            foreach (var kv in jar)
            {
                if (sb.Length > 0) sb.Append("; ");
                sb.Append(kv.Key).Append('=').Append(kv.Value);
            }
            return sb.ToString();
        }

        /* ---------------- 请求 ---------------- */
        private class Resp
        {
            public int Status;
            public string Text;
            public string ContentType;
        }

        private static Resp Request(string url, string method, string body, string referer, string[] extraHeaders)
        {
            var req = (HttpWebRequest)WebRequest.Create(url);
            req.Method = string.IsNullOrEmpty(method) ? "GET" : method.ToUpperInvariant();
            req.AllowAutoRedirect = true;
            req.Timeout = 12000;
            req.ReadWriteTimeout = 18000;
            req.UserAgent = UA;
            req.Accept = "text/html,application/json,*/*";
            req.Headers["Accept-Language"] = "zh-CN,zh;q=0.9";
            if (!string.IsNullOrEmpty(referer)) req.Referer = referer;
            string ck = CookieOf(url);
            if (!string.IsNullOrEmpty(ck)) req.Headers["Cookie"] = ck;
            if (extraHeaders != null)
            {
                for (int i = 0; i + 1 < extraHeaders.Length; i += 2)
                {
                    string hn = extraHeaders[i], hv = extraHeaders[i + 1];
                    if (hn == null || hv == null) continue;
                    // 受限头必须走属性赋值，否则抛 "必须使用适当的属性或方法修改"
                    if (hn.Equals("Accept", StringComparison.OrdinalIgnoreCase)) req.Accept = hv;
                    else if (hn.Equals("Referer", StringComparison.OrdinalIgnoreCase)) req.Referer = hv;
                    else if (hn.Equals("User-Agent", StringComparison.OrdinalIgnoreCase)) req.UserAgent = hv;
                    else if (hn.Equals("Cookie", StringComparison.OrdinalIgnoreCase)) req.Headers["Cookie"] = hv;
                    else req.Headers[hn] = hv;
                }
            }
            if (body != null)
            {
                byte[] data = Encoding.UTF8.GetBytes(body);
                req.Method = "POST";
                req.ContentType = "application/x-www-form-urlencoded; charset=UTF-8";
                using (var os = req.GetRequestStream()) { os.Write(data, 0, data.Length); }
            }
            try { req.ServerCertificateValidationCallback = (a, b, c, d) => true; } catch { }

            var r = new Resp();
            HttpWebResponse resp = null;
            try
            {
                resp = (HttpWebResponse)req.GetResponse();
                r.Status = (int)resp.StatusCode;
                r.ContentType = resp.ContentType;
                Absorb(url, resp);
                r.Text = ReadAll(resp);
            }
            catch (WebException we)
            {
                resp = we.Response as HttpWebResponse;
                if (resp != null)
                {
                    r.Status = (int)resp.StatusCode;
                    r.ContentType = resp.ContentType;
                    Absorb(url, resp);
                    try { r.Text = ReadAll(resp); } catch { r.Text = ""; }
                }
                else
                {
                    r.Status = 0;
                    r.Text = "";
                }
            }
            finally
            {
                if (resp != null) { try { resp.Close(); } catch { } }
            }
            return r;
        }

        private static string ReadAll(HttpWebResponse resp)
        {
            Stream src = resp.GetResponseStream();
            if (src == null) return "";
            if (resp.ContentEncoding != null && resp.ContentEncoding.IndexOf("gzip", StringComparison.OrdinalIgnoreCase) >= 0)
            {
                try { src = new GZipStream(src, CompressionMode.Decompress); } catch { }
            }
            using (src)
            using (var ms = new MemoryStream())
            {
                src.CopyTo(ms, 16384);
                return Encoding.UTF8.GetString(ms.ToArray());
            }
        }

        /* ---------------- 工具 ---------------- */
        private static string StripTags(string s)
        {
            if (s == null) return "";
            string t = Regex.Replace(s, "<[^>]*>", "");
            t = t.Replace("&nbsp;", " ").Replace("&amp;", "&")
                 .Replace("&lt;", "<").Replace("&gt;", ">")
                 .Replace("&quot;", "\"").Replace("&#39;", "'");
            return Regex.Replace(t, "\\s+", " ").Trim();
        }

        private static string[] SplitTitle(string title)
        {
            string t = StripTags(title);
            int idx = t.LastIndexOf(" - ");
            if (idx > 0) return new[] { CleanName(t.Substring(0, idx)), t.Substring(idx + 3).Trim() };
            int idx2 = t.LastIndexOf("－");
            if (idx2 > 0) return new[] { CleanName(t.Substring(0, idx2)), t.Substring(idx2 + 1).Trim() };
            return new[] { CleanName(t), "未知歌手" };
        }

        /// <summary>去掉聚合站标题里常见的前置编号，如 "160502河北墨麒麟"</summary>
        private static string CleanName(string name)
        {
            if (name == null) return "";
            string t = Regex.Replace(name, "^\\d{5,}\\s*(?=[\\u4e00-\\u9fa5])", "");
            return Regex.Replace(t, "\\s+", " ").Trim();
        }

        private static int ParseDuration(string str)
        {
            if (str == null) return 0;
            var m = Regex.Match(str.Trim(), "^(\\d{1,2}):(\\d{2})$");
            if (!m.Success) return 0;
            return (int.Parse(m.Groups[1].Value) * 60 + int.Parse(m.Groups[2].Value)) * 1000;
        }

        /* ======================================================================
           搜索
           ====================================================================== */
        public static string Search(string site, string keyword, int limit)
        {
            string baseUrl;
            if (!Sites.TryGetValue(site, out baseUrl)) throw new Exception("未知聚合站 " + site);

            List<string[]> items = site == "gequhai"
                ? SearchGequhai(baseUrl, keyword, limit)
                : SearchLaravel(baseUrl, keyword, limit);

            var sb = new StringBuilder();
            sb.Append("{\"ok\":true,\"site\":\"").Append(Json.Esc(site)).Append("\",\"list\":[");
            for (int i = 0; i < items.Count; i++)
            {
                if (i > 0) sb.Append(',');
                string[] it = items[i];
                sb.Append("{\"id\":\"").Append(Json.Esc(it[0]))
                  .Append("\",\"name\":\"").Append(Json.Esc(it[1]))
                  .Append("\",\"artist\":\"").Append(Json.Esc(it[2]))
                  .Append("\",\"album\":\"\",\"duration\":").Append(it.Length > 3 ? it[3] : "0")
                  .Append(",\"cover\":\"\"}");
            }
            sb.Append("]}");
            return sb.ToString();
        }

        private static List<string[]> SearchLaravel(string baseUrl, string keyword, int limit)
        {
            string url = baseUrl + "/s/" + Proxy.UrlEncode(keyword).Replace("+", "%20");
            Resp r = Request(url, "GET", null, baseUrl + "/", null);
            if (r.Status != 200) throw new Exception("搜索页返回 " + r.Status);

            var outp = new List<string[]>();
            var seen = new HashSet<string>();
            foreach (Match m in Regex.Matches(r.Text, "href=\"/music/(\\d+)\"[^>]*title=\"([^\"]*)\""))
            {
                if (outp.Count >= limit) break;
                string id = m.Groups[1].Value;
                if (!seen.Add(id)) continue;
                string[] pair = SplitTitle(m.Groups[2].Value);
                if (pair[0].Length == 0) continue;
                outp.Add(new[] { id, pair[0], pair[1], "0" });
            }
            return outp;
        }

        private static List<string[]> SearchGequhai(string baseUrl, string keyword, int limit)
        {
            string url = baseUrl + "/search?s=" + Proxy.UrlEncode(keyword).Replace("+", "%20");
            Resp r = Request(url, "GET", null, baseUrl + "/", null);
            if (r.Status != 200) throw new Exception("搜索页返回 " + r.Status);

            var outp = new List<string[]>();
            var seen = new HashSet<string>();
            var p = new Regex("<a[^>]+href=\"/play/(\\d+)\"[^>]*>([\\s\\S]*?)</a>\\s*</td>\\s*<td[^>]*>([\\s\\S]*?)</td>");
            foreach (Match m in p.Matches(r.Text))
            {
                if (outp.Count >= limit) break;
                string id = m.Groups[1].Value;
                if (!seen.Add(id)) continue;
                string name = CleanName(StripTags(m.Groups[2].Value));
                string artist = StripTags(m.Groups[3].Value);
                if (name.Length == 0) continue;
                outp.Add(new[] { id, name, artist.Length == 0 ? "未知歌手" : artist, "0" });
            }
            return outp;
        }

        /* ======================================================================
           取播放地址
           ====================================================================== */
        public static string Resolve(string site, string id)
        {
            string baseUrl;
            if (!Sites.TryGetValue(site, out baseUrl)) throw new Exception("未知聚合站 " + site);
            return site == "gequhai"
                ? ResolveGequhai(baseUrl, id)
                : ResolveLaravel(baseUrl, id, site);
        }

        private static string ResolveLaravel(string baseUrl, string id, string siteKey)
        {
            string detail = baseUrl + "/music/" + id;
            Resp r = Request(detail, "GET", null, baseUrl + "/", null);
            if (r.Status != 200) throw new Exception("详情页返回 " + r.Status);

            string playId = FirstGroup(r.Text,
                "\\\\u0022play_id\\\\u0022:\\\\u0022([^\\\\]+)\\\\u0022",
                "\"play_id\":\"([^\"]+)\"");
            if (playId == null) throw new Exception("未能解析出 play_id");

            string cover = FirstGroup(r.Text,
                "\\\\u0022mp3_cover\\\\u0022:\\\\u0022([^\\\\]+)\\\\u0022",
                "\"mp3_cover\":\"([^\"]+)\"");
            string dur = FirstGroup(r.Text,
                "\\\\u0022mp3_duration\\\\u0022:\\\\u0022([^\\\\]+)\\\\u0022",
                "\"mp3_duration\":\"([^\"]+)\"");

            string body = "id=" + Proxy.UrlEncode(playId) + "&purpose=play";
            Resp api = Request(baseUrl + "/member/common-play-url", "POST", body, detail,
                new[] { "Origin", baseUrl, "X-Requested-With", "XMLHttpRequest",
                        "Accept", "application/json, text/javascript, */*; q=0.01" });

            string url = FirstGroup(api.Text, "\"url\":\"([^\"]+)\"");
            if (url == null) throw new Exception("取址接口未返回播放地址");
            url = url.Replace("\\/", "/");

            string coverOut = cover == null ? "" : cover.Replace("\\/", "/");
            if (coverOut.StartsWith("http://")) coverOut = "https://" + coverOut.Substring(7);

            var sb = new StringBuilder();
            sb.Append("{\"ok\":true,\"site\":\"").Append(Json.Esc(siteKey))
              .Append("\",\"url\":\"").Append(Json.Esc(url))
              .Append("\",\"cover\":\"").Append(Json.Esc(coverOut))
              .Append("\",\"duration\":").Append(ParseDuration(dur)).Append('}');
            return sb.ToString();
        }

        private static string ResolveGequhai(string baseUrl, string id)
        {
            string detail = baseUrl + "/play/" + id;
            Resp r = Request(detail, "GET", null, baseUrl + "/", null);
            if (r.Status != 200) throw new Exception("播放页返回 " + r.Status);

            string playId = FirstGroup(r.Text, "play_id\\s*=\\s*'([^']+)'");
            if (playId == null) throw new Exception("未能解析出 play_id");

            string cover = FirstGroup(r.Text, "mp3_cover\\s*=\\s*'([^']*)'");
            string type = FirstGroup(r.Text, "mp3_type\\s*=\\s*(\\d+)");

            string body = "id=" + Proxy.UrlEncode(playId) + "&type=" + (type ?? "0");
            Resp api = Request(baseUrl + "/api/music", "POST", body, detail,
                new[] { "Origin", baseUrl, "X-Requested-With", "http", "X-Custom-Header", "Key" });

            string url = FirstGroup(api.Text, "\"url\":\"([^\"]+)\"");
            if (url == null)
            {
                string msg = FirstGroup(api.Text, "\"msg\":\"([^\"]*)\"");
                throw new Exception(msg ?? "取址接口未返回播放地址");
            }
            url = url.Replace("\\/", "/");

            var sb = new StringBuilder();
            sb.Append("{\"ok\":true,\"site\":\"gequhai\",\"url\":\"").Append(Json.Esc(url))
              .Append("\",\"cover\":\"").Append(Json.Esc(cover ?? ""))
              .Append("\",\"duration\":0}");
            return sb.ToString();
        }

        private static string FirstGroup(string text, params string[] patterns)
        {
            foreach (string p in patterns)
            {
                var m = Regex.Match(text ?? "", p);
                if (m.Success) return m.Groups[1].Value;
            }
            return null;
        }
    }
}
