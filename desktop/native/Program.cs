// ============================================================================
// Program.cs — 原生 WinForms 桌面版入口
//
// 说明：这是纯原生版本（无网页、无 WebView2、无浏览器）。
//       与旧套壳版 desktop/src/Program.cs 完全隔离，各自单独编译。
// ============================================================================
using System;
using System.Collections.Generic;
using System.IO;
using System.Text;
using System.Threading;
using System.Windows.Forms;

namespace BMFreeMusic
{
    public static class Program
    {
        static readonly object _logLock = new object();
        static string _logPath;

        [STAThread]
        public static void Main(string[] args)
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);

            _logPath = Path.Combine(AppDir(), "bmfree-native.log");
            Log("=== BM Free Music 桌面版启动 ===");
            try { Log("[args] " + string.Join(" | ", args)); } catch { }

            try
            {
                Store.Load();
                Log("状态文件：" + Store.StatePath);
            }
            catch (Exception e) { Log("加载状态失败：" + e.Message); }

            try
            {
                Theme.Apply(Store.State.settings.theme, Store.State.settings.accent);
                Sources.Init();
            }
            catch (Exception e) { Log("初始化失败：" + e.Message); }

            Application.ThreadException += delegate(object s, ThreadExceptionEventArgs e)
            {
                Log("[未捕获] " + e.Exception);
                try { Toast.Show(MainForm.Instance, "出错了：" + e.Exception.Message); } catch { }
            };
            AppDomain.CurrentDomain.UnhandledException += delegate(object s, UnhandledExceptionEventArgs e)
            {
                Log("[致命] " + e.ExceptionObject);
            };

            // 开发辅助：--selftest[=keyword] → 无界面跑通 搜索/取址/歌词/解码
            string selftest = null;
            foreach (string a in args)
            {
                if (a.StartsWith("--selftest")) selftest = a.Contains("=") ? a.Substring(a.IndexOf('=') + 1) : "周杰伦";
            }
            if (selftest != null)
            {
                RunSelfTest(selftest);
                Log("=== 退出（selftest）===");
                return;
            }

            // 开发辅助：--playtest=keyword → 搜歌并真正播放，截图播放条后退出
            string playtest = null;
            foreach (string a in args)
            {
                if (a.StartsWith("--playtest")) playtest = a.Contains("=") ? a.Substring(a.IndexOf('=') + 1) : "周杰伦";
            }
            if (playtest != null)
            {
                try
                {
                    using (var f = new MainForm())
                    {
                        f.Shown += delegate
                        {
                            try
                            {
                                f.SearchAndPlayFirst(playtest);
                                for (int i = 0; i < 400; i++)
                                {
                                    Application.DoEvents();
                                    System.Threading.Thread.Sleep(100);
                                }
                                string tmpPath = Path.Combine(AppDir(), "shot-play-live.png");
                                bool ok = f.SaveShot(tmpPath);
                                Log("[playtest] " + (ok ? "已保存 " : "保存失败 ") + tmpPath);
                            }
                            catch (Exception ex) { Log("[playtest] 异常 " + ex.Message); }
                            try { f.Close(); } catch { }
                        };
                        Application.Run(f);
                    }
                }
                catch (Exception e) { Log("[playtest] 失败：" + e); }
                Log("=== 退出（playtest）===");
                return;
            }

            // 开发辅助：--uitest=keyword → 模拟顶栏搜索，等结果出来后截图并退出
            string uitest = null;
            foreach (string a in args)
            {
                if (a.StartsWith("--uitest")) uitest = a.Contains("=") ? a.Substring(a.IndexOf('=') + 1) : "周杰伦";
            }
            if (uitest != null)
            {
                try
                {
                    using (var f = new MainForm())
                    {
                        f.Shown += delegate
                        {
                            try
                            {
                                f.SearchFromTop(uitest);
                                // 等搜索线程跑完（最多 30 秒）
                                for (int i = 0; i < 300; i++)
                                {
                                    Application.DoEvents();
                                    System.Threading.Thread.Sleep(100);
                                }
                                string tmpPath = Path.Combine(AppDir(), "shot-search-live.png");
                                bool ok = f.SaveShot(tmpPath);
                                Log("[uitest] " + (ok ? "已保存 " : "保存失败 ") + tmpPath);
                            }
                            catch (Exception ex) { Log("[uitest] 异常 " + ex.Message); }
                            try { f.Close(); } catch { }
                        };
                        Application.Run(f);
                    }
                }
                catch (Exception e) { Log("[uitest] 失败：" + e); }
                Log("=== 退出（uitest）===");
                return;
            }

            // 开发辅助：--shot=view|path  → 切到指定页并截图后退出
            string shot = null;
            foreach (string a in args)
            {
                if (a.StartsWith("--shot=")) shot = a.Substring(7);
            }
            if (!string.IsNullOrEmpty(shot))
            {
                // 用 | 分隔，避免 Windows 盘符里的冒号
                string[] parts = shot.Split('|');
                string view = parts[0];
                string path = parts.Length > 1 ? parts[1].Replace('/', '\\') : Path.Combine(AppDir(), "shot.png");
                string tmpPath = Path.Combine(AppDir(), "shot-" + view + ".png");
                try
                {
                    using (var f = new MainForm())
                    {
                        f.Shown += delegate
                        {
                            try
                            {
                                if (view != "discover") f.Navigate(view);
                                Application.DoEvents();
                                System.Threading.Thread.Sleep(800);
                                Application.DoEvents();

                                bool ok = f.SaveShot(tmpPath);
                                Log("[shot] " + (ok ? "已保存 " : "保存失败 ") + tmpPath);
                                if (ok && path != tmpPath)
                                {
                                    try { File.Copy(tmpPath, path, true); Log("[shot] 已复制 " + path); }
                                    catch (Exception ex) { Log("[shot] 复制失败 " + ex.Message); }
                                }
                            }
                            catch (Exception ex) { Log("[shot] 异常 " + ex.Message); }
                            try { f.Close(); } catch { }
                        };
                        Application.Run(f);
                    }
                }
                catch (Exception e) { Log("[shot] 失败：" + e); }
                Log("=== 退出（shot）===");
                return;
            }

            try
            {
                Application.Run(new MainForm());
            }
            catch (Exception e)
            {
                Log("启动失败：" + e);
                MessageBox.Show("启动失败：" + e.Message, "BM Free Music", MessageBoxButtons.OK, MessageBoxIcon.Error);
            }

            try { Store.Save(); } catch { }
            Log("=== 退出 ===");
        }

        /// <summary>无界面自检：搜索 → 取址 → 下载 → 解码 → 歌词</summary>
        static void RunSelfTest(string keyword)
        {
            Log("=== 自检开始 keyword=" + keyword + " ===");
            try
            {
                Sources.Init();
                List<string> failures;
                var srcs = new List<string>(Store.State.settings.enabledSources);
                Log("[selftest] 启用音源：" + string.Join(",", srcs.ToArray()));

                var sw = System.Diagnostics.Stopwatch.StartNew();
                List<Track> res = Sources.SearchAll(keyword, srcs, 5, 1, out failures);
                Log("[selftest] 搜索耗时 " + sw.ElapsedMilliseconds + "ms，命中 " + res.Count + " 条");
                foreach (string f in failures) Log("[selftest] 失败音源：" + f);
                foreach (var t in res)
                    Log("[selftest]   [" + t.Source + "] " + t.Name + " - " + t.Artist + " (" + t.Duration + "ms) id=" + t.Id);

                if (res.Count == 0) { Log("[selftest] 无结果，结束"); return; }

                // 逐条测取址
                int tested = 0;
                foreach (var t in res)
                {
                    if (tested >= 4) break;
                    List<string> errs;
                    Resolved r = Sources.ResolveTrack(t, true, out errs);
                    Log("[selftest] 取址 [" + t.Source + "] " + t.Name + " → " + (r == null ? "null" : r.Url));
                    if (r == null) foreach (string e in errs) Log("[selftest]   错误：" + e);
                    if (r != null && !string.IsNullOrEmpty(r.Url))
                    {
                        tested++;
                        byte[] data = Player.DownloadAudioForTest(r.Url, r.Cover);
                        Log("[selftest]   下载 " + (data == null ? "失败" : data.Length + " 字节"));
                        if (data != null && data.Length > 1024)
                        {
                            using (var ms = new System.IO.MemoryStream(data))
                            {
                                var reader = Player.MakeReaderForTest(ms, r.Url);
                                Log("[selftest]   解码器=" + (reader == null ? "null" : reader.GetType().Name));
                                if (reader != null)
                                {
                                    var mp3 = reader as NAudio.Wave.Mp3FileReader;
                                    if (mp3 != null) Log("[selftest]   时长=" + (long)mp3.TotalTime.TotalMilliseconds + "ms");
                                    var idis = reader as System.IDisposable;
                                    if (idis != null) idis.Dispose();
                                }
                            }
                        }
                    }
                }

                // 歌词
                try
                {
                    LyricResult lr = Sources.GetLyric(res[0]);
                    var lines = Sources.ParseLrc(lr.Lrc);
                    Log("[selftest] 歌词 " + res[0].Name + " 行数=" + lines.Count + " 首行=" + (lines.Count > 0 ? lines[0].Text : "(空)"));
                }
                catch (Exception e) { Log("[selftest] 歌词异常 " + e.Message); }
            }
            catch (Exception e)
            {
                Log("[selftest] 致命异常 " + e);
            }
            Log("=== 自检结束 ===");
        }

        /// <summary>程序所在目录</summary>
        public static string AppDir()
        {
            string p = Path.GetDirectoryName(Application.ExecutablePath);
            return string.IsNullOrEmpty(p) ? AppDomain.CurrentDomain.BaseDirectory : p;
        }

        /// <summary>写日志（不抛异常）</summary>
        public static void Log(string msg)
        {
            try
            {
                lock (_logLock)
                {
                    string dir = AppDir();
                    if (!Directory.Exists(dir)) return;
                    string line = DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss") + " " + msg + Environment.NewLine;
                    File.AppendAllText(Path.Combine(dir, "bmfree-native.log"), line, Encoding.UTF8);
                }
            }
            catch { }
        }
    }
}
