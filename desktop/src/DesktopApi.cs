// ============================================================================
// DesktopApi.cs — 桌面端扩展接口（供注入的 bridge.js 调用）
//
//   /api/desktop/state      GET  读取保存的 state.json
//   /api/desktop/state      POST 保存 state.json
//   /api/desktop/state      DELETE 清空
//   /api/desktop/media/save POST 保存开屏媒体（base64）
//   /api/desktop/media/url  GET  取开屏媒体可播放地址
//   /api/desktop/download   POST 下载文件到「下载\BMFreeMusic」
//   /api/desktop/open       POST 用系统浏览器打开网址
//   /api/desktop/config     GET  返回配置目录路径
// ============================================================================
using System;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Text;

namespace BMFreeMusic
{
    internal static class DesktopApi
    {
        public static void Handle(string action, LocalServer.Request req, Stream outp)
        {
            switch (action)
            {
                case "state":
                    if (req.Method == "POST") { ConfigStore.Save(req.Body == null ? "" : Encoding.UTF8.GetString(req.Body)); WriteOk(outp, "saved"); }
                    else if (req.Method == "DELETE") { ConfigStore.Clear(); WriteOk(outp, "cleared"); }
                    else WriteBytes(outp, 200, "application/json; charset=utf-8", Encoding.UTF8.GetBytes(ConfigStore.Load()));
                    return;

                case "media/save":
                    {
                        var p = Json.ParseObject(req.Body == null ? "" : Encoding.UTF8.GetString(req.Body));
                        string name = null, b64 = null;
                        if (p != null) { p.TryGetValue("name", out name); p.TryGetValue("data", out b64); }
                        if (string.IsNullOrEmpty(name) || string.IsNullOrEmpty(b64))
                        {
                            WriteJson(outp, 400, "{\"ok\":false,\"error\":\"缺少 name 或 data\"}");
                            return;
                        }
                        byte[] data;
                        try { data = Convert.FromBase64String(b64); }
                        catch { WriteJson(outp, 400, "{\"ok\":false,\"error\":\"base64 解码失败\"}"); return; }
                        string saved = ConfigStore.SaveMedia(name, "", data);
                        WriteJson(outp, 200, "{\"ok\":" + (saved != null ? "true" : "false")
                            + ",\"name\":\"" + Json.Esc(saved ?? "") + "\"}");
                        return;
                    }

                case "media/url":
                    {
                        string name = req.Query("f");
                        var fi = ConfigStore.MediaFile(name);
                        WriteJson(outp, 200, "{\"ok\":" + (fi != null ? "true" : "false")
                            + ",\"url\":\"" + Json.Esc(fi != null ? "/api/media?f=" + Proxy.UrlEncode(name) : "") + "\"}");
                        return;
                    }

                case "download":
                    {
                        var p = Json.ParseObject(req.Body == null ? "" : Encoding.UTF8.GetString(req.Body));
                        string url = null, filename = null;
                        if (p != null) { p.TryGetValue("url", out url); p.TryGetValue("filename", out filename); }
                        if (string.IsNullOrEmpty(url))
                        {
                            WriteJson(outp, 400, "{\"ok\":false,\"error\":\"缺少 url\"}");
                            return;
                        }
                        try
                        {
                            Proxy.Result r = Proxy.Fetch(url, null, null, "GET", null, null);
                            string dir = Path.Combine(
                                Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), "Downloads", "BMFreeMusic");
                            Directory.CreateDirectory(dir);
                            if (string.IsNullOrEmpty(filename)) filename = Path.GetFileName(new Uri(url).AbsolutePath);
                            if (string.IsNullOrEmpty(filename)) filename = "download.bin";
                            string full = Path.Combine(dir, Path.GetFileName(filename));
                            File.WriteAllBytes(full, r.Body);
                            WriteJson(outp, 200, "{\"ok\":true,\"path\":\"" + Json.Esc(full) + "\",\"size\":" + r.Body.Length + "}");
                        }
                        catch (Exception e)
                        {
                            WriteJson(outp, 502, "{\"ok\":false,\"error\":\"" + Json.Esc(e.Message) + "\"}");
                        }
                        return;
                    }

                case "open":
                    {
                        var p = Json.ParseObject(req.Body == null ? "" : Encoding.UTF8.GetString(req.Body));
                        string url = null;
                        if (p != null) p.TryGetValue("url", out url);
                        if (string.IsNullOrEmpty(url)) { WriteJson(outp, 400, "{\"ok\":false,\"error\":\"缺少 url\"}"); return; }
                        try
                        {
                            Process.Start(new ProcessStartInfo(url) { UseShellExecute = true });
                            WriteJson(outp, 200, "{\"ok\":true}");
                        }
                        catch (Exception e)
                        {
                            WriteJson(outp, 500, "{\"ok\":false,\"error\":\"" + Json.Esc(e.Message) + "\"}");
                        }
                        return;
                    }

                case "config":
                    WriteJson(outp, 200, "{\"ok\":true,\"path\":\"" + Json.Esc(ConfigStore.StatePath)
                        + "\",\"musicDir\":\"" + Json.Esc(ConfigStore.MusicDir()) + "\"}");
                    return;

                default:
                    WriteJson(outp, 404, "{\"ok\":false,\"error\":\"unknown desktop action\"}");
                    return;
            }
        }

        private static void WriteOk(Stream outp, string msg)
        {
            WriteJson(outp, 200, "{\"ok\":true,\"msg\":\"" + Json.Esc(msg) + "\"}");
        }

        private static void WriteJson(Stream outp, int status, string json)
        {
            WriteBytes(outp, status, "application/json; charset=utf-8", Encoding.UTF8.GetBytes(json));
        }

        private static void WriteBytes(Stream outp, int status, string mime, byte[] data)
        {
            var sb = new StringBuilder();
            sb.Append("HTTP/1.1 ").Append(status).Append(status == 200 ? " OK" : " Error").Append("\r\n");
            sb.Append("Content-Type: ").Append(mime).Append("\r\n");
            sb.Append("Content-Length: ").Append(data.Length).Append("\r\n");
            sb.Append("Access-Control-Allow-Origin: *\r\n");
            sb.Append("Cache-Control: no-store\r\n");
            sb.Append("Connection: close\r\n\r\n");
            var head = Encoding.UTF8.GetBytes(sb.ToString());
            outp.Write(head, 0, head.Length);
            outp.Write(data, 0, data.Length);
            outp.Flush();
        }
    }
}
