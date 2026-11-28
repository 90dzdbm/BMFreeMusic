// ============================================================================
// Gateway.cs — 直连上游的 HTTP 网关（不再经过本地 HTTP 服务）
//
// 前端走 /api/raw 是因为浏览器有 CORS 限制；原生程序没有这个约束，
// 所以直接发请求即可，只保留与前端一致的语义：
//   · 受限头走属性赋值（Accept / Referer / User-Agent / Cookie）
//   · Range 用 AddRange
//   · 酷我这类单引号 JSON 用宽松解析兜底
// ============================================================================
using System;
using System.IO;
using System.IO.Compression;
using System.Net;
using System.Text;
using System.Text.RegularExpressions;

namespace BMFreeMusic
{
    public sealed class HttpResult
    {
        public int Status;
        public string ContentType = "";
        public string Text = "";
        public byte[] Body;
        public bool Ok { get { return Status >= 200 && Status < 300; } }
    }

    public static class Gateway
    {
        public const string UA =
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36";

        static Gateway()
        {
            try
            {
                ServicePointManager.SecurityProtocol =
                    SecurityProtocolType.Tls12 | (SecurityProtocolType)12288 /* Tls13 */;
                ServicePointManager.DefaultConnectionLimit = 64;
                ServicePointManager.Expect100Continue = false;
            }
            catch { }
        }

        public static string Encode(string s) { return Uri.EscapeDataString(s ?? string.Empty); }

        /// <summary>构造查询串</summary>
        public static string Qs(params string[] kv)
        {
            var sb = new StringBuilder();
            for (int i = 0; i + 1 < kv.Length; i += 2)
            {
                if (string.IsNullOrEmpty(kv[i + 1])) continue;
                if (sb.Length > 0) sb.Append('&');
                sb.Append(Uri.EscapeDataString(kv[i])).Append('=').Append(Uri.EscapeDataString(kv[i + 1]));
            }
            return sb.ToString();
        }

        /// <summary>发起请求，返回原始响应</summary>
        public static HttpResult Request(string url, string referer, string cookie,
                                        string method, string postBody,
                                        string[] extraHeaders, int timeoutMs)
        {
            HttpResult r = new HttpResult();
            HttpWebResponse conn = null;
            try
            {
                var req = (HttpWebRequest)WebRequest.Create(url);
                req.Method = string.IsNullOrEmpty(method) ? "GET" : method.ToUpperInvariant();
                req.AllowAutoRedirect = true;
                req.Timeout = timeoutMs > 0 ? timeoutMs : 15000;
                req.ReadWriteTimeout = timeoutMs > 0 ? timeoutMs + 8000 : 25000;
                req.UserAgent = UA;
                req.Accept = "*/*";
                req.Headers["Accept-Language"] = "zh-CN,zh;q=0.9,en;q=0.8";
                if (!string.IsNullOrEmpty(referer)) req.Referer = referer;
                if (!string.IsNullOrEmpty(cookie)) req.Headers["Cookie"] = cookie;

                if (extraHeaders != null)
                {
                    for (int i = 0; i + 1 < extraHeaders.Length; i += 2)
                    {
                        string hn = extraHeaders[i], hv = extraHeaders[i + 1];
                        if (hn == null || hv == null) continue;
                        // 受限头必须走属性赋值，否则抛「必须使用适当的属性或方法修改」
                        if (hn.Equals("Accept", StringComparison.OrdinalIgnoreCase)) req.Accept = hv;
                        else if (hn.Equals("Referer", StringComparison.OrdinalIgnoreCase)) req.Referer = hv;
                        else if (hn.Equals("User-Agent", StringComparison.OrdinalIgnoreCase)) req.UserAgent = hv;
                        else if (hn.Equals("Cookie", StringComparison.OrdinalIgnoreCase)) req.Headers["Cookie"] = hv;
                        else if (hn.Equals("Content-Type", StringComparison.OrdinalIgnoreCase)) req.ContentType = hv;
                        else req.Headers[hn] = hv;
                    }
                }

                if (!string.IsNullOrEmpty(postBody))
                {
                    byte[] data = Encoding.UTF8.GetBytes(postBody);
                    req.Method = "POST";
                    if (string.IsNullOrEmpty(req.ContentType))
                        req.ContentType = "application/x-www-form-urlencoded; charset=UTF-8";
                    using (var os = req.GetRequestStream()) { os.Write(data, 0, data.Length); }
                }

                conn = (HttpWebResponse)req.GetResponse();
                r.Status = (int)conn.StatusCode;
                r.ContentType = conn.ContentType ?? "";
                using (var ms = new MemoryStream())
                {
                    Stream src = conn.GetResponseStream();
                    if (src != null)
                    {
                        string enc = conn.Headers["Content-Encoding"];
                        if (!string.IsNullOrEmpty(enc) && enc.IndexOf("gzip", StringComparison.OrdinalIgnoreCase) >= 0)
                        {
                            try { src = new GZipStream(src, CompressionMode.Decompress); } catch { }
                        }
                        var buf = new byte[32768];
                        int n;
                        while ((n = src.Read(buf, 0, buf.Length)) > 0) ms.Write(buf, 0, n);
                    }
                    r.Body = ms.ToArray();
                    r.Text = DecodeText(r.Body, r.ContentType);
                }
                return r;
            }
            catch (WebException we)
            {
                r.Status = we.Response != null ? (int)((HttpWebResponse)we.Response).StatusCode : 0;
                r.Text = we.Message ?? "";
                return r;
            }
            catch (Exception e)
            {
                r.Status = 0;
                r.Text = e.Message;
                return r;
            }
            finally
            {
                if (conn != null) { try { conn.Close(); } catch { } }
            }
        }

        /// <summary>按 Content-Type 的 charset 解码，猜不到就按 UTF-8</summary>
        public static string DecodeText(byte[] body, string contentType)
        {
            if (body == null || body.Length == 0) return "";
            string cs = "";
            try
            {
                var m = Regex.Match(contentType ?? "", "charset=([^;\\s]+)", RegexOptions.IgnoreCase);
                if (m.Success) cs = m.Groups[1].Value.Trim('"', '\'');
            }
            catch { }
            Encoding enc;
            if (cs.Length > 0)
            {
                try { enc = Encoding.GetEncoding(cs); } catch { enc = Encoding.UTF8; }
            }
            else enc = Encoding.UTF8;

            string text;
            try { text = enc.GetString(body); } catch { text = Encoding.UTF8.GetString(body); }

            // 有些老接口（酷狗 mobilecdn、酷我 search.kuwo.cn）实际返回 GBK/GB18030，
            // 但 Content-Type 里写的是 charset=utf-8 —— 按 UTF-8 解会出现大量乱码。
            // 特征：解码结果里出现 U+FFFD 替换字符。此时换 GB18030 再解一次，取没有替换字符的那个。
            if (text.IndexOf('\uFFFD') >= 0)
            {
                try
                {
                    Encoding gb = Encoding.GetEncoding("gb18030");
                    string gbText = gb.GetString(body);
                    if (gbText.IndexOf('\uFFFD') < 0) return gbText;
                }
                catch { }
            }
            return text;
        }

        /// <summary>请求并返回解析后的 JSON</summary>
        public static object Json(string url, string referer, string cookie,
                                  string method, string postBody, string[] extraHeaders)
        {
            HttpResult r = Request(url, referer, cookie, method, postBody, extraHeaders, 15000);
            if (string.IsNullOrEmpty(r.Text)) throw new Exception("空响应 (HTTP " + r.Status + ")");
            object data;
            try { data = Newtonsoft.Json.JsonConvert.DeserializeObject(r.Text); }
            catch { data = LooseJson(r.Text); }
            if (data == null) throw new Exception("无法解析响应 (HTTP " + r.Status + ")");
            return data;
        }

        /// <summary>宽松 JSON 解析：酷我等老接口返回单引号对象</summary>
        public static object LooseJson(string src)
        {
            if (string.IsNullOrEmpty(src)) return null;
            string s = src.Trim();
            try { return Newtonsoft.Json.JsonConvert.DeserializeObject(s); } catch { }

            string fixedJson = Regex.Replace(s, @"([{,]\s*)'([^'\\]*(?:\\.[^'\\]*)*)'(\s*:)",
                                            m => m.Groups[1].Value + "\"" + m.Groups[2].Value.Replace("\"", "\\\"") + "\"" + m.Groups[3].Value);
            fixedJson = Regex.Replace(fixedJson, @":\s*'([^'\\]*(?:\\.[^'\\]*)*)'",
                                      m => ":\"" + m.Groups[1].Value.Replace("\"", "\\\"") + "\"");
            fixedJson = fixedJson.Replace("&nbsp;", " ").Replace("\\'", "'");
            try { return Newtonsoft.Json.JsonConvert.DeserializeObject(fixedJson); } catch { }
            return null;
        }

        /// <summary>拉两个字节确认地址真的是音频（有些源会返回 200 + HTML 错误页）</summary>
        public static bool QuickAudioCheck(string url, string referer, int timeoutMs)
        {
            if (string.IsNullOrEmpty(url)) return false;
            try
            {
                var req = (HttpWebRequest)WebRequest.Create(url);
                req.Method = "GET";
                req.Timeout = timeoutMs > 0 ? timeoutMs : 9000;
                req.ReadWriteTimeout = timeoutMs > 0 ? timeoutMs : 9000;
                req.UserAgent = UA;
                req.Accept = "*/*";
                if (!string.IsNullOrEmpty(referer)) req.Referer = referer;
                req.AddRange(0, 1);
                HttpWebResponse conn = null;
                try
                {
                    conn = (HttpWebResponse)req.GetResponse();
                    int st = (int)conn.StatusCode;
                    if (st != 206 && (st < 200 || st >= 300)) return false;
                    string ct = (conn.ContentType ?? "").ToLowerInvariant();
                    return Regex.IsMatch(ct, "audio|octet-stream|mpegurl|mp4|video");
                }
                catch (WebException we)
                {
                    // 服务器忽略 Range 直接返回 200 时也算成功
                    if (we.Response == null) return false;
                    conn = we.Response as HttpWebResponse;
                    if (conn == null) return false;
                    string ct = (conn.ContentType ?? "").ToLowerInvariant();
                    return Regex.IsMatch(ct, "audio|octet-stream|mpegurl|mp4|video");
                }
                finally { if (conn != null) { try { conn.Close(); } catch { } } }
            }
            catch { return false; }
        }

        /// <summary>下载二进制（封面等）</summary>
        public static byte[] DownloadBytes(string url, string referer, int timeoutMs)
        {
            try
            {
                HttpResult r = Request(url, referer, null, "GET", null, null, timeoutMs);
                return r.Body;
            }
            catch { return null; }
        }
    }
}
