// ============================================================================
// Proxy.cs — 上游 HTTP 转发与安全校验（移植自 Android 版 Proxy.java）
// ============================================================================
using System;
using System.IO;
using System.IO.Compression;
using System.Net;
using System.Text;

namespace BMFreeMusic
{
    internal static class Proxy
    {
        static Proxy()
        {
            try
            {
                // .NET 4 默认只开 TLS 1.0/1.1，现代站点会握手失败
                ServicePointManager.SecurityProtocol =
                    SecurityProtocolType.Tls12 | (SecurityProtocolType)12288 /* Tls13 */;
            }
            catch { }
        }

        public const string UA =
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36";

        public static string UrlDecode(string s)
        {
            try { return Uri.UnescapeDataString(s ?? string.Empty); }
            catch { return s ?? string.Empty; }
        }

        public static string UrlEncode(string s)
        {
            return Uri.EscapeDataString(s ?? string.Empty);
        }

        /// <summary>禁止内网地址，避免本地服务被当成 SSRF 跳板</summary>
        public static bool IsSafeTarget(string raw)
        {
            try
            {
                Uri u;
                if (!Uri.TryCreate(raw, UriKind.Absolute, out u)) return false;
                string proto = u.Scheme.ToLowerInvariant();
                if (proto != "http" && proto != "https") return false;
                string host = u.Host.ToLowerInvariant();
                if (string.IsNullOrEmpty(host)) return false;
                if (host == "localhost" || host == "::1" || host.EndsWith(".local")) return false;
                if (host.StartsWith("127.") || host.StartsWith("0.") || host.StartsWith("10.")) return false;
                if (host.StartsWith("192.168.") || host.StartsWith("169.254.")) return false;
                if (host.StartsWith("172."))
                {
                    string[] p = host.Split('.');
                    if (p.Length > 1)
                    {
                        int second;
                        if (int.TryParse(p[1], out second) && second >= 16 && second <= 31) return false;
                    }
                }
                return true;
            }
            catch { return false; }
        }

        internal class Result
        {
            public int Status;
            public string ContentType;
            public byte[] Body;
        }

        internal static Result Fetch(string url, string referer, string cookie,
                                    string method, string postBody, string[] extraPairs)
        {
            HttpWebResponse conn = null;
            try
            {
                conn = Open(url, referer, cookie, method, postBody, extraPairs);
                Result r = new Result();
                r.Status = (int)conn.StatusCode;
                r.ContentType = conn.ContentType;
                Stream src = null;
                try { src = conn.GetResponseStream(); } catch { src = null; }
                if (src != null && conn.ContentEncoding != null &&
                    conn.ContentEncoding.IndexOf("gzip", StringComparison.OrdinalIgnoreCase) >= 0)
                {
                    try { src = new GZipStream(src, CompressionMode.Decompress); } catch { }
                }
                using (var ms = new MemoryStream())
                {
                    if (src != null)
                    {
                        var buf = new byte[16384];
                        int n;
                        while ((n = src.Read(buf, 0, buf.Length)) > 0) ms.Write(buf, 0, n);
                    }
                    r.Body = ms.ToArray();
                }
                return r;
            }
            finally
            {
                if (conn != null) { try { conn.Close(); } catch { } }
            }
        }

        internal class StreamResult
        {
            public int Status;
            public string ContentType;
            public long ContentLength;
            public string ContentRange;
            public Stream Stream;
            public HttpWebResponse Response;
        }

        internal static StreamResult OpenStream(string url, string referer, string range)
        {
            HttpWebResponse conn = Open(url, referer, null, "GET", null, null, range);
            try
            {
                StreamResult sr = new StreamResult();
                sr.Status = (int)conn.StatusCode;
                sr.ContentType = conn.ContentType;
                sr.ContentLength = conn.ContentLength;
                sr.ContentRange = conn.Headers["Content-Range"];
                sr.Stream = conn.GetResponseStream();
                sr.Response = conn;
                return sr;
            }
            catch
            {
                try { conn.Close(); } catch { }
                throw;
            }
        }

        internal static HttpWebResponse Open(string url, string referer, string cookie,
                                             string method, string postBody, string[] extraPairs,
                                             string range = null)
        {
            var req = (HttpWebRequest)WebRequest.Create(url);
            req.Method = string.IsNullOrEmpty(method) ? "GET" : method.ToUpperInvariant();
            req.AllowAutoRedirect = true;
            req.Timeout = 15000;
            req.ReadWriteTimeout = 25000;
            req.UserAgent = UA;
            req.Accept = "*/*";
            req.Headers["Accept-Language"] = "zh-CN,zh;q=0.9,en;q=0.8";
            if (!string.IsNullOrEmpty(referer)) req.Referer = referer;
            if (!string.IsNullOrEmpty(cookie)) req.Headers["Cookie"] = cookie;
            if (extraPairs != null)
            {
                for (int i = 0; i + 1 < extraPairs.Length; i += 2)
                {
                    string hn = extraPairs[i], hv = extraPairs[i + 1];
                    if (hn == null || hv == null) continue;
                    if (hn.Equals("Accept", StringComparison.OrdinalIgnoreCase)) req.Accept = hv;
                    else if (hn.Equals("Referer", StringComparison.OrdinalIgnoreCase)) req.Referer = hv;
                    else if (hn.Equals("User-Agent", StringComparison.OrdinalIgnoreCase)) req.UserAgent = hv;
                    else if (hn.Equals("Cookie", StringComparison.OrdinalIgnoreCase)) req.Headers["Cookie"] = hv;
                    else req.Headers[hn] = hv;
                }
            }
            if (!string.IsNullOrEmpty(range))
            {
                // Range 是受限头，必须用 AddRange
                try
                {
                    string v = range.Trim();
                    if (v.StartsWith("bytes=", StringComparison.OrdinalIgnoreCase)) v = v.Substring(6);
                    string[] parts = v.Split('-');
                    long start = 0, end = -1;
                    if (parts.Length > 0) long.TryParse(parts[0], out start);
                    if (parts.Length > 1) long.TryParse(parts[1], out end);
                    req.AddRange(start, end);
                }
                catch { }
            }
            if (!string.IsNullOrEmpty(postBody))
            {
                byte[] data = Encoding.UTF8.GetBytes(postBody);
                req.Method = "POST";
                req.ContentType = "application/x-www-form-urlencoded; charset=UTF-8";
                using (var os = req.GetRequestStream()) { os.Write(data, 0, data.Length); }
            }
            try
            {
                req.ServerCertificateValidationCallback = (a, b, c, d) => true;
            }
            catch { }
            return (HttpWebResponse)req.GetResponse();
        }
    }
}
