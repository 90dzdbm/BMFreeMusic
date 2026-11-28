// ============================================================================
// ConfigStore.cs — 配置持久化 + 媒体目录
//
// 路径优先级（与 Android 版 ConfigStore 一致的思路）：
//   1. %APPDATA%\BMFreeMusic\state.json     —— 首选，随用户漫游
//   2. %LOCALAPPDATA%\BMFreeMusic\state.json —— APPDATA 不可写时兜底
//   3. 程序目录 data\state.json              —— 最后兜底
// ============================================================================
using System;
using System.IO;
using System.Text;

namespace BMFreeMusic
{
    internal static class ConfigStore
    {
        private static string statePath;
        private static string mediaDir;

        public static string StatePath
        {
            get { EnsureInit(); return statePath; }
        }

        public static string MediaDir
        {
            get { EnsureInit(); return mediaDir; }
        }

        private static bool initialized;

        private static void EnsureInit()
        {
            if (initialized) return;
            initialized = true;

            string appdata = Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData);
            string local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);

            string chosen = null;
            string[] candidates = {
                Path.Combine(appdata, "BMFreeMusic"),
                Path.Combine(local, "BMFreeMusic"),
                Path.Combine(AppDir(), "data"),
            };
            foreach (string dir in candidates)
            {
                try
                {
                    Directory.CreateDirectory(dir);
                    string probe = Path.Combine(dir, ".write-test");
                    File.WriteAllText(probe, "ok");
                    File.Delete(probe);
                    chosen = dir;
                    break;
                }
                catch { }
            }
            if (chosen == null) chosen = Path.Combine(AppDir(), "data");

            statePath = Path.Combine(chosen, "state.json");
            mediaDir = Path.Combine(chosen, "media");
            try { Directory.CreateDirectory(mediaDir); } catch { }
        }

        public static string AppDir()
        {
            try { return AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\'); }
            catch { return Environment.CurrentDirectory; }
        }

        public static string Load()
        {
            try
            {
                EnsureInit();
                if (!File.Exists(statePath)) return "";
                return File.ReadAllText(statePath, Encoding.UTF8);
            }
            catch { return ""; }
        }

        public static void Save(string json)
        {
            try
            {
                EnsureInit();
                if (string.IsNullOrEmpty(json)) return;
                string tmp = statePath + ".tmp";
                File.WriteAllText(tmp, json, Encoding.UTF8);
                if (File.Exists(statePath)) File.Delete(statePath);
                File.Move(tmp, statePath);
            }
            catch { }
        }

        public static void Clear()
        {
            try { EnsureInit(); if (File.Exists(statePath)) File.Delete(statePath); } catch { }
        }

        public static FileInfo MediaFile(string name)
        {
            try
            {
                EnsureInit();
                if (string.IsNullOrEmpty(name)) return null;
                if (name.Contains("/") || name.Contains("\\") || name.Contains("..")) return null;
                var fi = new FileInfo(Path.Combine(mediaDir, name));
                return fi.Exists ? fi : null;
            }
            catch { return null; }
        }

        public static string SaveMedia(string filename, string mime, byte[] data)
        {
            try
            {
                EnsureInit();
                string safe = Path.GetFileName(filename ?? "");
                if (string.IsNullOrEmpty(safe)) return null;
                string full = Path.Combine(mediaDir, safe);
                File.WriteAllBytes(full, data);
                return safe;
            }
            catch { return null; }
        }

        /// <summary>音乐下载目录（Windows 音乐库）</summary>
        public static string MusicDir()
        {
            try
            {
                string music = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.MyMusic), "BMFreeMusic");
                Directory.CreateDirectory(music);
                return music;
            }
            catch { return AppDir(); }
        }
    }
}
