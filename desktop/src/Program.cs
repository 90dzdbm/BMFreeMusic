// ============================================================================
// Program.cs — 桌面版入口
//
// 流程：
//   1. 启动内置 HTTP 服务（127.0.0.1:18321），提供前端页面与 /api 代理
//   2. 优先尝试 WebView2 承载界面（需要 x86 版 WebView2 Runtime）
//   3. 没有 x86 Runtime 时，回退为系统 Edge / Chrome 的 --app 窗口
// ============================================================================
using System;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Text;
using System.Threading;
using System.Windows.Forms;

namespace BMFreeMusic
{
    internal static class Program
    {
        private const string APP_VERSION = "1.2.2";

        [STAThread]
        private static int Main(string[] args)
        {
            bool headless = false;
            bool serveOnly = false;
            foreach (string a in args)
            {
                if (a == "--headless" || a == "--check") headless = true;
                else if (a == "--serve") serveOnly = true;
            }

            // .NET 4 默认只开 TLS 1.0，很多站点会直接握手失败
            try
            {
                System.Net.ServicePointManager.SecurityProtocol =
                    System.Net.SecurityProtocolType.Tls12 |
                    (System.Net.SecurityProtocolType)12288 /* Tls13 */;
            }
            catch { }

            string root = WebRoot();
            LocalServer server = new LocalServer(root);
            try
            {
                server.Start();
            }
            catch (Exception e)
            {
                MessageBox.Show("本地服务启动失败：\n" + e.Message, "BM Free Music",
                    MessageBoxButtons.OK, MessageBoxIcon.Error);
                return 1;
            }

            string url = "http://127.0.0.1:" + server.Port + "/";

            if (headless)
            {
                // 自检模式：跑一遍关键接口后退出
                int rc = SelfCheck(server.Port);
                server.Stop();
                return rc;
            }

            if (serveOnly)
            {
                // 仅启动服务（调试用）
                Console.WriteLine("serving on " + url);
                while (true) Thread.Sleep(1000);
            }

            // 单实例：已有实例就直接把窗口叫到前台
            if (TryActivateExisting())
            {
                server.Stop();
                return 0;
            }

            int exit = 0;
            try
            {
                exit = RunUi(server, url);
            }
            finally
            {
                server.Stop();
            }
            return exit;
        }

        /* ---------------- 前端资源目录 ---------------- */
        private static string WebRoot()
        {
            string baseDir = ConfigStore.AppDir();
            string[] candidates = {
                Path.Combine(baseDir, "web"),
                baseDir,
                Path.Combine(baseDir, "..", "web"),
            };
            foreach (string c in candidates)
            {
                try
                {
                    if (File.Exists(Path.Combine(c, "index.html"))) return Path.GetFullPath(c);
                }
                catch { }
            }
            return baseDir;
        }

        /* ---------------- 自检 ---------------- */
        private static int SelfCheck(int port)
        {
            try
            {
                string rootUrl = "http://127.0.0.1:" + port;
                string health = Get(rootUrl + "/api/health");
                Console.WriteLine("health: " + health);
                string index = Get(rootUrl + "/");
                Console.WriteLine("index bytes: " + index.Length);
                Console.WriteLine("index has bridge: " + (index.Contains("__bridge.js") ? "yes" : "no"));
                string sites = Get(rootUrl + "/api/aggr/sites");
                Console.WriteLine("aggr sites: " + sites);
                string js = Get(rootUrl + "/__bridge.js");
                Console.WriteLine("bridge bytes: " + js.Length);
                return 0;
            }
            catch (Exception e)
            {
                Console.WriteLine("SELFCHECK FAILED: " + e.Message);
                return 2;
            }
        }

        private static string Get(string url)
        {
            var req = (HttpWebRequest)WebRequest.Create(url);
            req.Timeout = 8000;
            using (var resp = (HttpWebResponse)req.GetResponse())
            using (var sr = new StreamReader(resp.GetResponseStream(), Encoding.UTF8, true))
                return sr.ReadToEnd();
        }

        /* ---------------- 单实例 ---------------- */
        private static bool TryActivateExisting()
        {
            try
            {
                string exe = Path.Combine(ConfigStore.AppDir(), "BMFreeMusic.exe");
                Process[] running = Process.GetProcessesByName("BMFreeMusic");
                foreach (Process p in running)
                {
                    try
                    {
                        if (p.Id == Process.GetCurrentProcess().Id) continue;
                        // 已有实例：用浏览器模式再打开一次即可聚焦
                        LaunchBrowser("http://127.0.0.1:18321/");
                        return true;
                    }
                    catch { }
                }
            }
            catch { }
            return false;
        }

        /* ---------------- UI ---------------- */
        private static int RunUi(LocalServer server, string url)
        {
            // 方案 A：WebView2（需要 x86 Runtime）
            try
            {
                return RunWebView2(url);
            }
            catch (Exception e)
            {
                Log("WebView2 unavailable: " + (e.InnerException != null ? e.InnerException.Message : e.Message));
            }

            // 方案 B：系统 Edge / Chrome 的 app 模式窗口
            string browser = FindBrowser();
            if (browser == null)
            {
                MessageBox.Show(
                    "未找到可用的浏览器（Microsoft Edge 或 Google Chrome）。\n" +
                    "请直接用浏览器打开：\n" + url,
                    "BM Free Music", MessageBoxButtons.OK, MessageBoxIcon.Information);
                return 0;
            }
            LaunchBrowser(url);
            // 浏览器模式没有主窗口，主进程需要常驻
            while (true)
            {
                Thread.Sleep(60000);
                try
                {
                    if (!BrowserAlive(browser)) break;
                }
                catch { break; }
            }
            return 0;
        }

        private static Process g_browserProc;

        private static void LaunchBrowser(string url)
        {
            string browser = FindBrowser();
            if (browser == null)
            {
                Process.Start(new ProcessStartInfo(url) { UseShellExecute = true });
                return;
            }
            // 用独立 profile，避免与用户日常浏览的 Edge 实例抢同一个进程
            string profile = ProfileDir("browser");

            string args = "--app=\"" + url + "\" --user-data-dir=\"" + profile + "\" --no-first-run --no-default-browser-check";
            try
            {
                var psi = new ProcessStartInfo(browser, args) { UseShellExecute = true };
                g_browserProc = Process.Start(psi);
                Log("browser launched: " + browser + " " + args);
            }
            catch (Exception e)
            {
                Log("browser launch failed: " + e.Message);
                try { Process.Start(new ProcessStartInfo(url) { UseShellExecute = true }); } catch { }
            }
        }

        /// <summary>用户数据目录：优先 %LOCALAPPDATA%，不可写时退回程序目录</summary>
        internal static string ProfileDir(string name)
        {
            string[] cands = {
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "BMFreeMusic", name),
                Path.Combine(ConfigStore.AppDir(), "profiles", name),
            };
            foreach (string d in cands)
            {
                try { Directory.CreateDirectory(d); return d; }
                catch { }
            }
            return ConfigStore.AppDir();
        }

        /// <summary>写到同目录 bmfree.log，便于排查桌面端问题</summary>
        internal static void Log(string msg)
        {
            try
            {
                string p = Path.Combine(ConfigStore.AppDir(), "bmfree.log");
                File.AppendAllText(p, DateTime.Now.ToString("HH:mm:ss") + " " + msg + Environment.NewLine);
            }
            catch { }
        }

        private static bool BrowserAlive(string browser)
        {
            try
            {
                if (g_browserProc != null)
                {
                    if (!g_browserProc.HasExited) return true;
                    // Edge 会把窗口交给已有进程，主进程退出不代表窗口关了
                    string name = Path.GetFileNameWithoutExtension(browser);
                    Process[] ps = Process.GetProcessesByName(name);
                    return ps != null && ps.Length > 0;
                }
            }
            catch { }
            string n = Path.GetFileNameWithoutExtension(browser);
            Process[] all = Process.GetProcessesByName(n);
            return all != null && all.Length > 0;
        }

        private static string FindBrowser()
        {
            string[] candidates = {
                @"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
                @"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
                @"C:\Program Files\Google\Chrome\Application\chrome.exe",
                @"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
            };
            foreach (string c in candidates)
            {
                if (File.Exists(c)) return c;
            }
            string pf = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86);
            string edge = Path.Combine(pf, @"Microsoft\Edge\Application\msedge.exe");
            if (File.Exists(edge)) return edge;
            return null;
        }

        /// <summary>
        /// 用 WebView2 承载界面。仅当系统装有与本进程位数一致的
        /// WebView2 Runtime 时可用；否则抛异常，由调用方回退到浏览器模式。
        /// </summary>
        private static int RunWebView2(string url)
        {
            string userData = ProfileDir("webview");

            var env = Microsoft.Web.WebView2.Core.CoreWebView2Environment.CreateAsync(null, userData);
            if (!env.Wait(10000))
                throw new TimeoutException("WebView2 环境创建超时");

            var form = new Form
            {
                Text = "BM Free Music " + APP_VERSION,
                Width = 1240,
                Height = 840,
                StartPosition = FormStartPosition.CenterScreen,
                BackColor = System.Drawing.Color.White
            };

            var wv = new Microsoft.Web.WebView2.WinForms.WebView2 { Dock = DockStyle.Fill };
            form.Controls.Add(wv);

            var init = wv.EnsureCoreWebView2Async(env.Result);
            if (!init.Wait(15000))
                throw new TimeoutException("WebView2 初始化超时");

            wv.CoreWebView2.Navigate(url);
            form.Show();
            Application.Run(form);
            return 0;
        }
    }
}
