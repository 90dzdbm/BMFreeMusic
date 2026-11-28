// ============================================================================
// LocalServer.cs — 内置迷你 HTTP 服务器（自研 TCP 实现，免 URL ACL 授权）
//
//   · 静态资源：从安装目录读取（前端直接访问 127.0.0.1 即可）
//   · /api/raw     转发任意上游请求（可带 referer / cookie）
//   · /api/stream  音频流转发，支持 Range
//   · /api/img     图片转发
//   · /api/aggr/*  第三方聚合音乐站适配
//   · /api/media   用户开屏媒体
//   · /api/health  健康检查
// ============================================================================
using System;
using System.Collections.Generic;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Threading;

namespace BMFreeMusic
{
    internal sealed class LocalServer
    {
        private readonly string rootDir;
        private TcpListener listener;
        private Thread acceptThread;
        private volatile bool running;
        private readonly ManualResetEvent started = new ManualResetEvent(false);

        public int Port { get; private set; }
        public string RootDir { get { return rootDir; } }

        public LocalServer(string root) { rootDir = root; }

        public void Start()
        {
            // 端口固定：localStorage / 配置按 origin 隔离，换端口等于换了一个站点
            for (int i = 0; i < 20; i++)
            {
                int tryPort = 18321 + i;
                try
                {
                    listener = new TcpListener(IPAddress.Loopback, tryPort);
                    listener.Start();
                    Port = tryPort;
                    break;
                }
                catch (SocketException) { }
            }
            if (listener == null) throw new IOException("无法绑定本地端口 18321-18340");

            running = true;
            acceptThread = new Thread(AcceptLoop) { IsBackground = true, Name = "bmfm-http" };
            acceptThread.Start();
            started.Set();
        }

        public void Stop()
        {
            running = false;
            try { if (listener != null) listener.Stop(); } catch { }
        }

        private void AcceptLoop()
        {
            while (running)
            {
                try
                {
                    using (TcpClient client = listener.AcceptTcpClient())
                    {
                        Handle(client);
                    }
                }
                catch (Exception) { if (!running) return; }
            }
        }

        /* ---------------- 连接处理 ---------------- */
        private void Handle(TcpClient client)
        {
            try
            {
                client.NoDelay = true;
                client.ReceiveTimeout = 45000;
                client.SendTimeout = 60000;
                using (NetworkStream ns = client.GetStream())
                {
                    var req = Request.Parse(ns);
                    if (req == null) return;
                    Route(req, ns);
                }
            }
            catch (Exception) { }
        }

        private void Route(Request req, Stream outp)
        {
            string path = req.Path;

            if (path == "/api/health")
            {
                WriteJson(outp, 200, "{\"ok\":true,\"app\":\"BM Free Music\",\"version\":\"1.2.2\",\"runtime\":\"desktop\"}");
                return;
            }
            if (path == "/api/raw") { HandleRaw(req, outp); return; }
            if (path == "/api/stream") { HandleStream(req, outp); return; }
            if (path == "/api/img") { HandleImage(req, outp); return; }
            if (path == "/api/aggr/sites")
            {
                WriteJson(outp, 200, "{\"ok\":true,\"sites\":" + Aggregator.SitesJson() + "}");
                return;
            }
            if (path == "/api/aggr/search") { HandleAggrSearch(req, outp); return; }
            if (path == "/api/aggr/play") { HandleAggrPlay(req, outp); return; }
            if (path == "/api/media") { HandleMedia(req, outp); return; }
            if (path.StartsWith("/api/desktop/")) { DesktopApi.Handle(path.Substring("/api/desktop/".Length), req, outp); return; }
            if (path == "/__bridge.js") { WriteBridgeJs(outp); return; }
            if (path.StartsWith("/api/"))
            {
                WriteJson(outp, 404, "{\"ok\":false,\"error\":\"unknown endpoint\"}");
                return;
            }
            ServeAsset(path, outp);
        }

        /* ---------------- /api/raw ---------------- */
        private void HandleRaw(Request req, Stream outp)
        {
            string bodyStr = req.Body == null ? "" : Encoding.UTF8.GetString(req.Body);
            var p = Json.ParseObject(bodyStr);
            if (p == null)
            {
                WriteJson(outp, 400, "{\"ok\":false,\"error\":\"请求体必须是 JSON\"}");
                return;
            }
            string url;
            if (!p.TryGetValue("url", out url) || string.IsNullOrEmpty(url))
            {
                WriteJson(outp, 400, "{\"ok\":false,\"error\":\"缺少 url\"}");
                return;
            }
            if (!Proxy.IsSafeTarget(url))
            {
                WriteJson(outp, 400, "{\"ok\":false,\"error\":\"目标地址不被允许\"}");
                return;
            }
            try
            {
                string referer, cookie, method, postBody;
                p.TryGetValue("referer", out referer);
                p.TryGetValue("cookie", out cookie);
                p.TryGetValue("method", out method);
                p.TryGetValue("body", out postBody);

                Proxy.Result r = Proxy.Fetch(url, referer, cookie, method, postBody, null);
                var headers = new Dictionary<string, string>();
                headers["content-type"] = string.IsNullOrEmpty(r.ContentType) ? "text/plain; charset=utf-8" : r.ContentType;
                WriteResponse(outp, r.Status, headers, r.Body);
            }
            catch (Exception e)
            {
                WriteJson(outp, 502, "{\"ok\":false,\"error\":\"上游请求失败: " + Json.Esc(e.Message) + "\"}");
            }
        }

        /* ---------------- /api/stream ---------------- */
        private void HandleStream(Request req, Stream outp)
        {
            string target = req.Query("u");
            if (string.IsNullOrEmpty(target)) { WriteText(outp, 400, "missing u"); return; }
            if (!Proxy.IsSafeTarget(target)) { WriteText(outp, 400, "blocked"); return; }

            try
            {
                Proxy.StreamResult sr = Proxy.OpenStream(target, req.Query("ref"), req.Header("range"));
                var sb = new StringBuilder();
                sb.Append("HTTP/1.1 ").Append(sr.Status).Append(' ').Append(StatusText(sr.Status)).Append("\r\n");
                sb.Append("Content-Type: ").Append(string.IsNullOrEmpty(sr.ContentType) ? "audio/mpeg" : sr.ContentType).Append("\r\n");
                sb.Append("Accept-Ranges: bytes\r\n");
                sb.Append("Access-Control-Allow-Origin: *\r\n");
                sb.Append("Cross-Origin-Resource-Policy: cross-origin\r\n");
                sb.Append("Cache-Control: no-store\r\n");
                if (!string.IsNullOrEmpty(sr.ContentRange)) sb.Append("Content-Range: ").Append(sr.ContentRange).Append("\r\n");
                if (sr.ContentLength > 0) sb.Append("Content-Length: ").Append(sr.ContentLength).Append("\r\n");
                sb.Append("Connection: close\r\n\r\n");
                var head = Encoding.UTF8.GetBytes(sb.ToString());
                outp.Write(head, 0, head.Length);

                var buf = new byte[16384];
                int n;
                while ((n = sr.Stream.Read(buf, 0, buf.Length)) > 0)
                {
                    outp.Write(buf, 0, n);
                    outp.Flush();
                }
            }
            catch (Exception)
            {
                try { WriteText(outp, 502, "stream failed"); } catch { }
            }
        }

        /* ---------------- /api/img ---------------- */
        private void HandleImage(Request req, Stream outp)
        {
            string target = req.Query("u");
            if (string.IsNullOrEmpty(target)) { WriteText(outp, 400, "missing u"); return; }
            if (!Proxy.IsSafeTarget(target)) { WriteText(outp, 400, "blocked"); return; }
            try
            {
                Proxy.Result r = Proxy.Fetch(target, req.Query("ref"), null, "GET", null, null);
                var headers = new Dictionary<string, string>();
                headers["content-type"] = string.IsNullOrEmpty(r.ContentType) ? "image/jpeg" : r.ContentType;
                headers["cache-control"] = "public, max-age=86400";
                WriteResponse(outp, r.Status == 0 ? 200 : r.Status, headers, r.Body);
            }
            catch (Exception) { WriteText(outp, 502, "image failed"); }
        }

        /* ---------------- /api/media ---------------- */
        private void HandleMedia(Request req, Stream outp)
        {
            string name = req.Query("f");
            if (string.IsNullOrEmpty(name)) { WriteText(outp, 400, "missing f"); return; }
            if (name.Contains("/") || name.Contains("\\") || name.Contains(".."))
            {
                WriteText(outp, 400, "bad name");
                return;
            }
            FileInfo f = ConfigStore.MediaFile(name);
            if (f == null || !f.Exists) { WriteText(outp, 404, "not found"); return; }
            WriteFile(outp, f.FullName, MimeOf(name), false);
        }

        /* ---------------- 聚合站 ---------------- */
        private void HandleAggrSearch(Request req, Stream outp)
        {
            string site = req.Query("site");
            string kw = req.Query("kw");
            int limit = 30;
            int tmp;
            if (int.TryParse(req.Query("limit"), out tmp) && tmp > 0) limit = tmp;
            if (string.IsNullOrEmpty(site) || string.IsNullOrEmpty(kw))
            {
                WriteJson(outp, 400, "{\"ok\":false,\"error\":\"缺少 site 或 kw\"}");
                return;
            }
            try
            {
                WriteJson(outp, 200, Aggregator.Search(site, kw, limit));
            }
            catch (Exception e)
            {
                WriteJson(outp, 502, "{\"ok\":false,\"site\":\"" + Json.Esc(site)
                    + "\",\"error\":\"" + Json.Esc(e.Message) + "\"}");
            }
        }

        private void HandleAggrPlay(Request req, Stream outp)
        {
            string site = req.Query("site");
            string id = req.Query("id");
            if (string.IsNullOrEmpty(site) || string.IsNullOrEmpty(id))
            {
                WriteJson(outp, 400, "{\"ok\":false,\"error\":\"缺少 site 或 id\"}");
                return;
            }
            try
            {
                WriteJson(outp, 200, Aggregator.Resolve(site, id));
            }
            catch (Exception e)
            {
                WriteJson(outp, 502, "{\"ok\":false,\"site\":\"" + Json.Esc(site)
                    + "\",\"error\":\"" + Json.Esc(e.Message) + "\"}");
            }
        }

        /* ---------------- 静态资源 ---------------- */
        private void ServeAsset(string path, Stream outp)
        {
            string rel = path;
            if (string.IsNullOrEmpty(rel) || rel == "/") rel = "/index.html";
            if (rel.StartsWith("/")) rel = rel.Substring(1);
            rel = rel.Replace("..", "").Replace("\\", "/");
            if (rel.Contains(":")) rel = "index.html";

            string full = Path.Combine(rootDir, rel.Replace('/', Path.DirectorySeparatorChar));
            if (!File.Exists(full))
            {
                // SPA 兜底
                string idx = Path.Combine(rootDir, "index.html");
                if (!rel.Contains(".") && File.Exists(idx)) full = idx;
                else { WriteText(outp, 404, "not found: " + rel); return; }
            }
            if (full.EndsWith("index.html", StringComparison.OrdinalIgnoreCase))
            {
                WriteIndexWithBridge(outp, full);
                return;
            }
            WriteFile(outp, full, MimeOf(full), true);
        }

        /// <summary>index.html 注入桌面桥脚本，让前端检测到 BMFMAndroid</summary>
        private void WriteIndexWithBridge(Stream outp, string full)
        {
            try
            {
                string html = File.ReadAllText(full, Encoding.UTF8);
                if (html.IndexOf("__bridge.js", StringComparison.Ordinal) < 0)
                {
                    string tag = "<script src=\"/__bridge.js\"></script>";
                    int p = html.LastIndexOf("</body>", StringComparison.OrdinalIgnoreCase);
                    if (p >= 0) html = html.Substring(0, p) + tag + "\n" + html.Substring(p);
                    else html += tag;
                }
                var body = Encoding.UTF8.GetBytes(html);
                var sb = new StringBuilder();
                sb.Append("HTTP/1.1 200 OK\r\n");
                sb.Append("Content-Type: text/html; charset=utf-8\r\n");
                sb.Append("Content-Length: ").Append(body.Length).Append("\r\n");
                sb.Append("Access-Control-Allow-Origin: *\r\n");
                sb.Append("Cache-Control: no-store, no-cache, must-revalidate\r\n");
                sb.Append("Connection: close\r\n\r\n");
                var head = Encoding.UTF8.GetBytes(sb.ToString());
                outp.Write(head, 0, head.Length);
                outp.Write(body, 0, body.Length);
                outp.Flush();
            }
            catch (Exception)
            {
                WriteText(outp, 500, "read index error");
            }
        }

        private static void WriteBridgeJs(Stream outp)
        {
            byte[] data = Encoding.UTF8.GetBytes(BridgeJs.Script);
            var sb = new StringBuilder();
            sb.Append("HTTP/1.1 200 OK\r\n");
            sb.Append("Content-Type: text/javascript; charset=utf-8\r\n");
            sb.Append("Content-Length: ").Append(data.Length).Append("\r\n");
            sb.Append("Access-Control-Allow-Origin: *\r\n");
            sb.Append("Cache-Control: no-store\r\n");
            sb.Append("Connection: close\r\n\r\n");
            var head = Encoding.UTF8.GetBytes(sb.ToString());
            outp.Write(head, 0, head.Length);
            outp.Write(data, 0, data.Length);
            outp.Flush();
        }

        private void WriteFile(Stream outp, string full, string mime, bool noCache)
        {
            try
            {
                FileInfo fi = new FileInfo(full);
                var sb = new StringBuilder();
                sb.Append("HTTP/1.1 200 OK\r\n");
                sb.Append("Content-Type: ").Append(mime).Append("\r\n");
                sb.Append("Content-Length: ").Append(fi.Length).Append("\r\n");
                sb.Append("Access-Control-Allow-Origin: *\r\n");
                if (noCache)
                {
                    sb.Append("Cache-Control: no-store, no-cache, must-revalidate\r\n");
                    sb.Append("Pragma: no-cache\r\n");
                    sb.Append("Expires: 0\r\n");
                }
                sb.Append("Connection: close\r\n\r\n");
                var head = Encoding.UTF8.GetBytes(sb.ToString());
                outp.Write(head, 0, head.Length);
                using (var fs = new FileStream(full, FileMode.Open, FileAccess.Read))
                {
                    fs.CopyTo(outp, 16384);
                }
                outp.Flush();
            }
            catch (Exception)
            {
                try { WriteText(outp, 500, "read error"); } catch { }
            }
        }

        /* ---------------- 响应工具 ---------------- */
        private static string StatusText(int code)
        {
            switch (code)
            {
                case 200: return "OK";
                case 206: return "Partial Content";
                case 301: return "Moved Permanently";
                case 302: return "Found";
                case 304: return "Not Modified";
                case 400: return "Bad Request";
                case 403: return "Forbidden";
                case 404: return "Not Found";
                case 429: return "Too Many Requests";
                case 500: return "Internal Server Error";
                case 502: return "Bad Gateway";
                default: return "OK";
            }
        }

        private static void WriteResponse(Stream outp, int status, Dictionary<string, string> headers, byte[] body)
        {
            if (body == null) body = new byte[0];
            var sb = new StringBuilder();
            sb.Append("HTTP/1.1 ").Append(status).Append(' ').Append(StatusText(status)).Append("\r\n");
            if (headers != null)
            {
                foreach (var kv in headers) sb.Append(kv.Key).Append(": ").Append(kv.Value).Append("\r\n");
            }
            sb.Append("Content-Length: ").Append(body.Length).Append("\r\n");
            sb.Append("Access-Control-Allow-Origin: *\r\n");
            sb.Append("Connection: close\r\n\r\n");
            var head = Encoding.UTF8.GetBytes(sb.ToString());
            outp.Write(head, 0, head.Length);
            if (body.Length > 0) outp.Write(body, 0, body.Length);
            outp.Flush();
        }

        private static void WriteJson(Stream outp, int status, string json)
        {
            var h = new Dictionary<string, string>();
            h["content-type"] = "application/json; charset=utf-8";
            h["cache-control"] = "no-store";
            WriteResponse(outp, status, h, Encoding.UTF8.GetBytes(json));
        }

        private static void WriteText(Stream outp, int status, string text)
        {
            var h = new Dictionary<string, string>();
            h["content-type"] = "text/plain; charset=utf-8";
            WriteResponse(outp, status, h, Encoding.UTF8.GetBytes(text));
        }

        internal static string MimeOf(string path)
        {
            string p = (path ?? "").ToLowerInvariant();
            if (p.EndsWith(".html")) return "text/html; charset=utf-8";
            if (p.EndsWith(".css")) return "text/css; charset=utf-8";
            if (p.EndsWith(".js") || p.EndsWith(".mjs")) return "text/javascript; charset=utf-8";
            if (p.EndsWith(".json") || p.EndsWith(".webmanifest")) return "application/json; charset=utf-8";
            if (p.EndsWith(".svg")) return "image/svg+xml";
            if (p.EndsWith(".png")) return "image/png";
            if (p.EndsWith(".jpg") || p.EndsWith(".jpeg")) return "image/jpeg";
            if (p.EndsWith(".webp")) return "image/webp";
            if (p.EndsWith(".ico")) return "image/x-icon";
            if (p.EndsWith(".mp3")) return "audio/mpeg";
            if (p.EndsWith(".flac")) return "audio/flac";
            if (p.EndsWith(".m4a")) return "audio/mp4";
            if (p.EndsWith(".ogg")) return "audio/ogg";
            if (p.EndsWith(".wav")) return "audio/wav";
            if (p.EndsWith(".webm")) return "video/webm";
            if (p.EndsWith(".mp4")) return "video/mp4";
            if (p.EndsWith(".mov")) return "video/quicktime";
            if (p.EndsWith(".gif")) return "image/gif";
            return "application/octet-stream";
        }

        /* ---------------- 请求对象 ---------------- */
        internal sealed class Request
        {
            public string Method;
            public string Path;
            public string RawQuery = "";
            public Dictionary<string, string> QueryMap = new Dictionary<string, string>();
            public Dictionary<string, string> Headers = new Dictionary<string, string>();
            public byte[] Body;

            public string Query(string name)
            {
                string v;
                return QueryMap.TryGetValue(name, out v) ? v : null;
            }

            public string Header(string name)
            {
                string v;
                return Headers.TryGetValue(name.ToLowerInvariant(), out v) ? v : null;
            }

            public static Request Parse(Stream input)
            {
                var r = new Request();
                string line = ReadLine(input);
                if (string.IsNullOrEmpty(line)) return null;
                string[] parts = line.Split(' ');
                if (parts.Length < 2) return null;
                r.Method = parts[0].ToUpperInvariant();
                string full = parts[1];
                int q = full.IndexOf('?');
                if (q >= 0)
                {
                    r.Path = full.Substring(0, q);
                    r.RawQuery = full.Substring(q + 1);
                    r.QueryMap = ParseQuery(r.RawQuery);
                }
                else r.Path = full;

                string h;
                while (!string.IsNullOrEmpty(h = ReadLine(input)))
                {
                    int c = h.IndexOf(':');
                    if (c > 0) r.Headers[h.Substring(0, c).Trim().ToLowerInvariant()] = h.Substring(c + 1).Trim();
                }

                string cl = r.Header("content-length");
                if (cl != null)
                {
                    int len;
                    if (int.TryParse(cl.Trim(), out len) && len > 0 && len < 8 * 1024 * 1024)
                    {
                        byte[] buf = new byte[len];
                        int off = 0;
                        while (off < len)
                        {
                            int n = input.Read(buf, off, len - off);
                            if (n <= 0) break;
                            off += n;
                        }
                        r.Body = buf;
                    }
                }
                return r;
            }

            private static string ReadLine(Stream input)
            {
                var sb = new StringBuilder();
                int c;
                bool any = false;
                while ((c = input.ReadByte()) != -1)
                {
                    any = true;
                    if (c == '\n') break;
                    if (c != '\r') sb.Append((char)c);
                }
                if (!any) return null;
                return sb.ToString();
            }

            private static Dictionary<string, string> ParseQuery(string q)
            {
                var map = new Dictionary<string, string>();
                if (string.IsNullOrEmpty(q)) return map;
                foreach (string pair in q.Split('&'))
                {
                    if (pair.Length == 0) continue;
                    int eq = pair.IndexOf('=');
                    try
                    {
                        if (eq < 0) map[Proxy.UrlDecode(pair)] = "";
                        else map[Proxy.UrlDecode(pair.Substring(0, eq))] = Proxy.UrlDecode(pair.Substring(eq + 1));
                    }
                    catch { }
                }
                return map;
            }
        }
    }
}
