// ============================================================================
// Theme.cs — Material 3 主题系统（移植自 src/css/tokens.css）
// 亮色/暗色两套语义色 + 7 组强调色，全部走语义令牌，切换主题只换令牌。
// ============================================================================
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Windows.Forms;

namespace BMFreeMusic
{
    /// <summary>一组强调色：亮色主题用 strong，暗色主题用 soft</summary>
    public sealed class Accent
    {
        public string Key;
        public string Name;
        public Color Strong, Hover, Soft, Container, OnContainer, DarkContainer;

        public Color PrimaryFor(bool dark) { return dark ? Soft : Strong; }
        public Color HoverFor(bool dark) { return dark ? DarkContainer : Hover; }
        public Color ContainerFor(bool dark) { return dark ? DarkContainer : Container; }
        public Color OnContainerFor(bool dark) { return dark ? Soft : OnContainer; }
        public Color TintFor(bool dark)
        {
            return dark
                ? Color.FromArgb(38, Soft.R, Soft.G, Soft.B)
                : Color.FromArgb(15, Strong.R, Strong.G, Strong.B);
        }
        public Color TintStrongFor(bool dark)
        {
            return dark
                ? Color.FromArgb(70, Soft.R, Soft.G, Soft.B)
                : Color.FromArgb(30, Strong.R, Strong.G, Strong.B);
        }
    }

    /// <summary>当前主题下的全部语义色</summary>
    public sealed class Palette
    {
        public bool Dark;
        public Color Surface, Surface1, Surface2, Surface3;
        public Color OnSurface, OnSurfaceVariant, OnSurfaceMuted;
        public Color Outline, OutlineVariant;
        public Color Primary, OnPrimary, PrimaryContainer, OnPrimaryContainer;
        public Color Error, Success;
        public Color Tint, TintStrong;
        public Color Overlay, Scrim;

        public Color Shadow
        {
            get { return Dark ? Color.FromArgb(160, 0, 0, 0) : Color.FromArgb(32, 60, 64, 67); }
        }

        public static Palette For(bool dark, Accent ac)
        {
            Palette p = new Palette();
            p.Dark = dark;
            if (dark)
            {
                p.Surface = Theme.Hex("#131314");
                p.Surface1 = Theme.Hex("#1e1f20");
                p.Surface2 = Theme.Hex("#232426");
                p.Surface3 = Theme.Hex("#2d2e30");
                p.OnSurface = Theme.Hex("#e3e3e3");
                p.OnSurfaceVariant = Theme.Hex("#c4c7c5");
                p.OnSurfaceMuted = Theme.Hex("#9aa0a6");
                p.Outline = Theme.Hex("#44474a");
                p.OutlineVariant = Theme.Hex("#303134");
                p.Error = Theme.Hex("#f2b8b5");
                p.Success = Theme.Hex("#81c995");
                p.Overlay = Color.FromArgb(153, 0, 0, 0);
                p.Scrim = Color.FromArgb(184, 0, 0, 0);
                p.OnPrimary = Theme.Hex("#062e6f");
            }
            else
            {
                p.Surface = Theme.Hex("#f8fafd");
                p.Surface1 = Theme.Hex("#ffffff");
                p.Surface2 = Theme.Hex("#f7f9fc");
                p.Surface3 = Theme.Hex("#eef2f8");
                p.OnSurface = Theme.Hex("#1f1f1f");
                p.OnSurfaceVariant = Theme.Hex("#444746");
                p.OnSurfaceMuted = Theme.Hex("#5f6368");
                p.Outline = Theme.Hex("#c8ccd2");
                p.OutlineVariant = Theme.Hex("#e3e6ea");
                p.Error = Theme.Hex("#b3261e");
                p.Success = Theme.Hex("#1e8e3e");
                p.Overlay = Color.FromArgb(107, 32, 33, 36);
                p.Scrim = Color.FromArgb(140, 32, 33, 36);
                p.OnPrimary = Color.White;
            }
            p.Primary = ac.PrimaryFor(dark);
            p.PrimaryContainer = ac.ContainerFor(dark);
            p.OnPrimaryContainer = ac.OnContainerFor(dark);
            p.Tint = ac.TintFor(dark);
            p.TintStrong = ac.TintStrongFor(dark);
            return p;
        }
    }

    public static class Theme
    {
        public static readonly Dictionary<string, Accent> Accents = new Dictionary<string, Accent>();
        public static readonly List<string> AccentOrder = new List<string>();

        /// <summary>当前生效的调色板（亮/暗 × 强调色）</summary>
        public static Palette Current { get; private set; }
        public static Accent CurrentAccent { get; private set; }

        static Theme()
        {
            Add("blue", "谷歌蓝", "#0b57d0", "#0a4fbc", "#a8c7fa", "#d3e3fd", "#041e49", "#0842a0");
            Add("red", "谷歌红", "#d93025", "#c12a20", "#f28b82", "#fce8e6", "#5f1512", "#7d1a16");
            Add("green", "谷歌绿", "#1e8e3e", "#197a34", "#81c995", "#d3f0da", "#0b3d1c", "#0d5223");
            Add("purple", "谷歌紫", "#7627bb", "#6520a3", "#d0bcff", "#efdcfb", "#2e0a52", "#4a1578");
            Add("orange", "谷歌橙", "#e8710a", "#c85f05", "#f5bd8c", "#ffe0c2", "#4a1c00", "#94450a");
            Add("teal", "谷歌青", "#007b83", "#00676e", "#83d3db", "#c5eff3", "#00363c", "#005158");
            Add("pink", "谷歌粉", "#d01884", "#b01470", "#f4a9d4", "#fde0f0", "#3f0930", "#8a0d5b");
            CurrentAccent = Accents["blue"];
            Current = Palette.For(false, CurrentAccent);
        }

        /// <summary>按设置刷新当前主题</summary>
        public static void Apply(string theme, string accentKey)
        {
            CurrentAccent = AccentOf(accentKey);
            bool dark;
            if (theme == "dark") dark = true;
            else if (theme == "light") dark = false;
            else dark = IsSystemDark();
            Current = Palette.For(dark, CurrentAccent);
        }

        /// <summary>读系统深色模式（注册表 Personalize → AppsUseLightTheme）</summary>
        public static bool IsSystemDark()
        {
            try
            {
                using (var key = Microsoft.Win32.Registry.CurrentUser.OpenSubKey(
                    @"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize"))
                {
                    if (key == null) return false;
                    object v = key.GetValue("AppsUseLightTheme");
                    if (v == null) return false;
                    // 0 = 深色
                    return Convert.ToInt32(v) == 0;
                }
            }
            catch { return false; }
        }

        private static void Add(string key, string name, string strong, string hover, string soft,
                               string container, string onContainer, string darkContainer)
        {
            Accents[key] = new Accent
            {
                Key = key,
                Name = name,
                Strong = Hex(strong),
                Hover = Hex(hover),
                Soft = Hex(soft),
                Container = Hex(container),
                OnContainer = Hex(onContainer),
                DarkContainer = Hex(darkContainer),
            };
            AccentOrder.Add(key);
        }

        public static Color Hex(string s)
        {
            try
            {
                s = s.TrimStart('#');
                if (s.Length == 3)
                    return Color.FromArgb(255,
                        Convert.ToInt32(s.Substring(0, 1), 16) * 17,
                        Convert.ToInt32(s.Substring(1, 1), 16) * 17,
                        Convert.ToInt32(s.Substring(2, 1), 16) * 17);
                return Color.FromArgb(255,
                    Convert.ToInt32(s.Substring(0, 2), 16),
                    Convert.ToInt32(s.Substring(2, 2), 16),
                    Convert.ToInt32(s.Substring(4, 2), 16));
            }
            catch { return Color.Magenta; }
        }

        public static Accent AccentOf(string key)
        {
            Accent a;
            if (key != null && Accents.TryGetValue(key, out a)) return a;
            return Accents["blue"];
        }

        /* ---------------- 字体 ---------------- */
        // 用「Microsoft YaHei UI」做中文字体，Segoe UI 负责数字/拉丁字母的观感
        public static readonly Font FontDisplay = new Font("Microsoft YaHei UI", 20F, FontStyle.Bold);
        public static readonly Font FontH1 = new Font("Microsoft YaHei UI", 16F, FontStyle.Bold);
        public static readonly Font FontH2 = new Font("Microsoft YaHei UI", 13F, FontStyle.Bold);
        public static readonly Font FontH3 = new Font("Microsoft YaHei UI", 11.5F, FontStyle.Bold);
        public static readonly Font FontBody = new Font("Microsoft YaHei UI", 9.5F, FontStyle.Regular);
        public static readonly Font FontBodyLg = new Font("Microsoft YaHei UI", 11F, FontStyle.Regular);
        public static readonly Font FontLabel = new Font("Microsoft YaHei UI", 9F, FontStyle.Bold);
        public static readonly Font FontCaption = new Font("Microsoft YaHei UI", 8.5F, FontStyle.Regular);
        public static readonly Font FontMono = new Font("Consolas", 9F, FontStyle.Regular);

        /* ---------------- 绘制辅助 ---------------- */
        public static GraphicsPath RoundRect(Rectangle r, int radius)
        {
            GraphicsPath p = new GraphicsPath();
            if (radius <= 0) { p.AddRectangle(r); return p; }
            int d = radius * 2;
            if (d > r.Width) d = r.Width;
            if (d > r.Height) d = r.Height;
            if (d <= 0) { p.AddRectangle(r); return p; }
            p.AddArc(r.X, r.Y, d, d, 180, 90);
            p.AddArc(r.Right - d, r.Y, d, d, 270, 90);
            p.AddArc(r.Right - d, r.Bottom - d, d, d, 0, 90);
            p.AddArc(r.X, r.Bottom - d, d, d, 90, 90);
            p.CloseFigure();
            return p;
        }

        public static void FillRound(Graphics g, Rectangle r, int radius, Color fill)
        {
            using (GraphicsPath p = RoundRect(r, radius))
            using (SolidBrush b = new SolidBrush(fill))
                g.FillPath(b, p);
        }

        public static void DrawRound(Graphics g, Rectangle r, int radius, Color stroke, int width = 1)
        {
            using (GraphicsPath p = RoundRect(r, radius))
            using (Pen pen = new Pen(stroke, width))
                g.DrawPath(pen, p);
        }

        /// <summary>Material 3 状态层：悬停/按下时叠一层半透明主色</summary>
        public static void StateLayer(Graphics g, Rectangle r, int radius, Accent ac, bool dark, float alpha)
        {
            if (alpha <= 0) return;
            Color c = dark ? ac.Soft : ac.Strong;
            using (GraphicsPath p = RoundRect(r, radius))
            using (SolidBrush b = new SolidBrush(Color.FromArgb((int)(alpha * 255), c.R, c.G, c.B)))
                g.FillPath(b, p);
        }

        public static string Ellipsis(string s, int max)
        {
            if (string.IsNullOrEmpty(s)) return "";
            if (s.Length <= max) return s;
            return s.Substring(0, Math.Max(1, max - 1)) + "…";
        }

        /// <summary>按像素宽度截断并加省略号</summary>
        public static string FitText(Graphics g, string s, float maxWidth)
        {
            if (string.IsNullOrEmpty(s)) return "";
            if (g.MeasureString(s, FontBody).Width <= maxWidth) return s;
            string t = s;
            while (t.Length > 1 && g.MeasureString(t + "…", FontBody).Width > maxWidth)
                t = t.Substring(0, t.Length - 1);
            return t + "…";
        }

        public static string FitText(Graphics g, string s, Font font, float maxWidth)
        {
            if (string.IsNullOrEmpty(s)) return "";
            if (g.MeasureString(s, font).Width <= maxWidth) return s;
            string t = s;
            while (t.Length > 1 && g.MeasureString(t + "…", font).Width > maxWidth)
                t = t.Substring(0, t.Length - 1);
            return t + "…";
        }
    }

    /// <summary>音源展示信息（与 src/js/core/store.js 的 SOURCES 表一致）</summary>
    public sealed class SourceInfo
    {
        public string Key, Name, Short, Logo;
        public Color Color;
        public bool Aggregator;

        public static readonly Dictionary<string, SourceInfo> All = new Dictionary<string, SourceInfo>();

        static SourceInfo()
        {
            Add("netease", "网易云音乐", "网易云", "网", "#c20c0c", false);
            Add("qq", "QQ 音乐", "QQ", "Q", "#1aab5a", false);
            Add("kugou", "酷狗音乐", "酷狗", "酷", "#1e6fff", false);
            Add("kuwo", "酷我音乐", "酷我", "K", "#ff7500", false);
            Add("migu", "咪咕音乐", "咪咕", "咪", "#e6005c", false);
            Add("bilibili", "哔哩哔哩音频", "B站", "B", "#ff6699", false);
            Add("gequbao", "歌曲宝", "歌曲宝", "宝", "#31c27c", true);
            Add("xiagebao", "下歌宝", "下歌宝", "下", "#0aa1ed", true);
            Add("gequhai", "歌曲海", "歌曲海", "海", "#2b6cb0", true);
            Add("local", "本地文件", "本地", "本", "#0b57d0", false);
        }

        private static void Add(string key, string name, string shrt, string logo, string color, bool agg)
        {
            All[key] = new SourceInfo
            {
                Key = key, Name = name, Short = shrt, Logo = logo,
                Color = Theme.Hex(color), Aggregator = agg
            };
        }

        public static SourceInfo Of(string key)
        {
            SourceInfo s;
            if (key != null && All.TryGetValue(key, out s)) return s;
            return All["netease"];
        }
    }
}
