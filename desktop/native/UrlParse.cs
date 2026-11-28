// ============================================================================
// UrlParse.cs — 从任意歌单链接（含分享文案）里抽取平台与 id
//
// 移植自 src/js/core/util.js 的 parsePlaylistUrl()
// ============================================================================
using System;
using System.Collections.Generic;
using System.Text;
using System.Text.RegularExpressions;

namespace BMFreeMusic
{
    public sealed class ParsedPlaylist
    {
        public string Source = "";
        public string Id = "";
        public string Type = "";      // "song" 表示是单曲链接
        public string Raw = "";
    }

    public static class UrlParse
    {
        static readonly Regex ReBareId = new Regex(@"^\d{4,}$", RegexOptions.Compiled);
        static readonly Regex ReAlnumId = new Regex(@"^[A-Za-z0-9]{8,}$", RegexOptions.Compiled);
        static readonly Regex ReShorthand = new Regex(@"^(netease|qq|kugou|kuwo|migu|bilibili)\s*[:：/]\s*(\S+)$",
            RegexOptions.Compiled | RegexOptions.IgnoreCase);
        static readonly Regex ReUrlInText = new Regex(@"https?://[^\s，,；;、）)】\]]+", RegexOptions.Compiled);
        static readonly Regex ReId = new Regex(@"([A-Za-z0-9\u4e00-\u9fa5_-]+)", RegexOptions.Compiled);

        /// <summary>解析歌单链接，返回 null 表示无法识别</summary>
        public static ParsedPlaylist Parse(string raw)
        {
            string input = (raw ?? "").Trim();
            if (input.Length == 0) return null;

            // 纯数字 → 网易云歌单 id
            if (ReBareId.IsMatch(input)) return new ParsedPlaylist { Source = "netease", Id = input, Raw = input };

            // 纯字母数字（>=8 位）→ QQ 歌单 disstid
            if (ReAlnumId.IsMatch(input) && input.IndexOf('.') < 0)
                return new ParsedPlaylist { Source = "qq", Id = input, Raw = input };

            // 平台:ID 简写
            var m = ReShorthand.Match(input);
            if (m.Success)
                return new ParsedPlaylist
                {
                    Source = m.Groups[1].Value.ToLowerInvariant(),
                    Id = m.Groups[2].Value.Trim(),
                    Raw = input
                };

            // 从分享文案里抠出 URL
            string candidate = input;
            var um = ReUrlInText.Match(input);
            if (um.Success) candidate = um.Value;
            if (candidate.IndexOf("http") != 0) candidate = "https://" + candidate;

            Uri uri;
            if (!Uri.TryCreate(candidate, UriKind.Absolute, out uri))
            {
                // 兜底：整段文字里只有一个 4 位以上数字时当作网易云歌单 id
                var nums = Regex.Matches(input, @"\d{4,}");
                if (nums.Count == 1)
                    return new ParsedPlaylist { Source = "netease", Id = nums[0].Value, Raw = input };
                return null;
            }

            string host = uri.Host.ToLowerInvariant();
            if (host.StartsWith("www.")) host = host.Substring(4);

            string path = SafeDecode(uri.AbsolutePath);
            string hashPath = "";
            string query = uri.Query ?? "";
            int h = query.IndexOf('#');
            if (h >= 0)
            {
                hashPath = SafeDecode(query.Substring(h + 1));
                query = query.Substring(0, h);
            }
            if (hashPath.StartsWith("/"))
            {
                int slash = hashPath.IndexOf('/', 1);
                hashPath = slash >= 0 ? hashPath.Substring(slash) : "/";
            }

            string all = (path + " " + hashPath).Trim();

            // 网易云
            if (host.EndsWith("music.163.com", StringComparison.Ordinal))
            {
                string songId = Get(query, "id");
                if (!string.IsNullOrEmpty(songId) && Regex.IsMatch(all, @"/song(/|\?|$)"))
                    return new ParsedPlaylist { Source = "netease", Id = songId, Type = "song", Raw = input };

                string id = Get(query, "id");
                if (string.IsNullOrEmpty(id)) id = Match1(all, @"/playlist/(\d+)");
                if (string.IsNullOrEmpty(id)) id = Match1(all, @"/discover/toplist/(\d+)");
                if (string.IsNullOrEmpty(id)) id = Match1(all, @"/toplist/(\d+)");
                if (!string.IsNullOrEmpty(id))
                    return new ParsedPlaylist { Source = "netease", Id = id, Raw = input };
            }

            // QQ 音乐
            if (host.EndsWith("y.qq.com", StringComparison.Ordinal) ||
                host.EndsWith("i.y.qq.com", StringComparison.Ordinal) ||
                host.EndsWith("c6.y.qq.com", StringComparison.Ordinal))
            {
                string id = Get(query, "id");
                if (string.IsNullOrEmpty(id)) id = Get(query, "dissid");
                if (string.IsNullOrEmpty(id)) id = MatchSegment(all, "/playsquare/");
                if (string.IsNullOrEmpty(id)) id = MatchSegment(all, "/taoge/");
                if (string.IsNullOrEmpty(id)) id = MatchSegment(all, "/playlist/");
                if (!string.IsNullOrEmpty(id))
                    return new ParsedPlaylist { Source = "qq", Id = id, Raw = input };
            }

            // 酷狗
            if (host.EndsWith("kugou.com", StringComparison.Ordinal))
            {
                string id = Get(query, "specialid");
                if (string.IsNullOrEmpty(id)) id = Get(query, "id");
                if (string.IsNullOrEmpty(id)) id = MatchSegment(all, "/special/list/");
                if (string.IsNullOrEmpty(id)) id = MatchSegment(all, "/special/single/");
                if (string.IsNullOrEmpty(id)) id = MatchSegment(all, "/plist/single/");
                if (string.IsNullOrEmpty(id)) id = MatchSegment(all, "/plist/list/");
                if (string.IsNullOrEmpty(id)) id = MatchSegment(all, "/songlist/");
                if (!string.IsNullOrEmpty(id))
                    return new ParsedPlaylist { Source = "kugou", Id = id, Raw = input };
            }

            // 酷我
            if (host.EndsWith("kuwo.cn", StringComparison.Ordinal))
            {
                string id = Get(query, "pid");
                if (string.IsNullOrEmpty(id)) id = Get(query, "id");
                if (string.IsNullOrEmpty(id)) id = Match1(all, @"/playlist_detail/(\d+)");
                if (!string.IsNullOrEmpty(id))
                    return new ParsedPlaylist { Source = "kuwo", Id = id, Raw = input };
            }

            // 咪咕
            if (host.EndsWith("music.migu.cn", StringComparison.Ordinal))
            {
                string id = Match1(all, @"/v3/music/playlist/(\d+)");
                if (string.IsNullOrEmpty(id)) id = Get(query, "id");
                if (!string.IsNullOrEmpty(id))
                    return new ParsedPlaylist { Source = "migu", Id = id, Raw = input };
            }

            // B 站
            if (host.EndsWith("bilibili.com", StringComparison.Ordinal))
            {
                string id = Get(query, "fid");
                if (string.IsNullOrEmpty(id)) id = Get(query, "sid");
                if (string.IsNullOrEmpty(id))
                {
                    var pm = Regex.Match(all, @"/([A-Za-z0-9\u4e00-\u9fa5_-]+)/?$");
                    if (pm.Success) id = pm.Groups[1].Value;
                }
                if (!string.IsNullOrEmpty(id))
                    return new ParsedPlaylist { Source = "bilibili", Id = id, Raw = input };
            }

            return new ParsedPlaylist { Source = "unknown", Raw = input };
        }

        static string SafeDecode(string s)
        {
            try { return Uri.UnescapeDataString(s ?? ""); } catch { return s ?? ""; }
        }

        static string Get(string query, string key)
        {
            if (string.IsNullOrEmpty(query)) return "";
            foreach (var part in query.TrimStart('?').Split('&'))
            {
                int eq = part.IndexOf('=');
                if (eq <= 0) continue;
                if (part.Substring(0, eq) != key) continue;
                return SafeDecode(part.Substring(eq + 1));
            }
            return "";
        }

        static string Match1(string text, string pattern)
        {
            var m = Regex.Match(text, pattern);
            return m.Success ? m.Groups[1].Value : "";
        }

        /// <summary>取路径中某个段之后的 id</summary>
        static string MatchSegment(string text, string prefix)
        {
            int i = text.IndexOf(prefix);
            if (i < 0) return "";
            int start = i + prefix.Length;
            int end = start;
            while (end < text.Length && (char.IsLetterOrDigit(text[end]) || text[end] == '_' || text[end] == '-')) end++;
            return text.Substring(start, end - start);
        }
    }
}
