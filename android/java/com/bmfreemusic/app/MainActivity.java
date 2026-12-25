package com.bmfreemusic.app;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.DownloadManager;
import android.app.Dialog;
import android.content.BroadcastReceiver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.database.Cursor;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.provider.MediaStore;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;

import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.Charset;
import java.util.HashMap;
import java.util.Map;

/**
 * MainActivity —— WebView 外壳
 *
 * 除了承载前端，还提供两项原生能力：
 *   1. 尺寸锁定：禁止任何形式的缩放，界面比例固定
 *   2. 网页登录：在应用内打开平台登录页，登录成功后自动抓取 Cookie 回传给前端
 */
public class MainActivity extends Activity {

    private WebView web;
    private LocalServer server;
    private BroadcastReceiver downloadReceiver;
    private ValueCallback<Uri[]> filePathCallback;
    private static final int FILE_CHOOSER_REQUEST = 4202;
    private long lastBackPressed = 0;
    private volatile boolean canGoBack = false;

    /* 各平台的登录页与「登录成功」判据（出现该 Cookie 即视为已登录） */
    private static final Map<String, String> LOGIN_URLS = new HashMap<>();
    private static final Map<String, String[]> LOGIN_KEYS = new HashMap<>();
    static {
        // 直接指向各平台的登录页，而不是首页——首页要用户自己找登录按钮，
        // 而且移动版首页常常把入口藏在抽屉里，等于点进去什么也干不了。
        LOGIN_URLS.put("netease", "https://music.163.com/#/login");
        LOGIN_URLS.put("qq", "https://y.qq.com/portal/profile.html");
        LOGIN_URLS.put("kugou", "https://m.kugou.com/user/login");
        LOGIN_URLS.put("kuwo", "https://www.kuwo.cn/login");
        LOGIN_URLS.put("migu", "https://music.migu.cn/v3/personal/login");
        LOGIN_URLS.put("bilibili", "https://passport.bilibili.com/login");

        LOGIN_KEYS.put("netease", new String[]{"MUSIC_U"});
        LOGIN_KEYS.put("qq", new String[]{"qm_keyst", "qqmusic_key"});
        LOGIN_KEYS.put("kugou", new String[]{"KuGoo", "kg_mid_ss"});
        LOGIN_KEYS.put("kuwo", new String[]{"kw_token"});
        LOGIN_KEYS.put("migu", new String[]{"uid", "token"});
        LOGIN_KEYS.put("bilibili", new String[]{"SESSDATA"});
    }

    private static final Map<String, String> NAMES = new HashMap<>();
    static {
        NAMES.put("netease", "网易云音乐");
        NAMES.put("qq", "QQ 音乐");
        NAMES.put("kugou", "酷狗音乐");
        NAMES.put("kuwo", "酷我音乐");
        NAMES.put("migu", "咪咕音乐");
        NAMES.put("bilibili", "哔哩哔哩");
    }

    @SuppressLint({"SetJavaScriptEnabled", "AddJavascriptInterface"})
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        Window w = getWindow();
        w.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);

        try {
            server = new LocalServer(getApplicationContext());
            int port = server.start();

            web = new WebView(this);
            web.setLayoutParams(new ViewGroup.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
            web.setBackgroundColor(Color.parseColor("#f8fafd"));
            web.setOverScrollMode(View.OVER_SCROLL_NEVER);
            setContentView(web);

            WebSettings s = web.getSettings();
            s.setJavaScriptEnabled(true);
            s.setDomStorageEnabled(true);
            s.setDatabaseEnabled(true);
            s.setMediaPlaybackRequiresUserGesture(false);
            s.setAllowFileAccess(false);
            s.setAllowContentAccess(true);

            // ---- 尺寸锁定：任何情况下都不缩放 ----
            s.setSupportZoom(false);
            s.setBuiltInZoomControls(false);
            s.setDisplayZoomControls(false);
            s.setTextZoom(100);                 // 忽略系统字体大小
            s.setUseWideViewPort(false);        // 1 CSS px = 1 dp
            s.setLoadWithOverviewMode(false);   // 不为了「一屏显示」而整页缩小

            // 覆盖安装不完整的最常见原因：WebView 缓存目录在升级后仍然保留，
            // 旧 JS/CSS 被继续命中，用户看到的就是「装了新包但没变化」。
            // 这里直接不让它缓存任何东西。
            s.setCacheMode(WebSettings.LOAD_NO_CACHE);
            try {
                web.clearCache(true);
                web.clearFormData();
                web.clearHistory();
                web.clearSslPreferences();
            } catch (Exception ignored) { }
            s.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
            s.setUserAgentString(
                    "Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 " +
                    "(KHTML, like Gecko) Chrome/122.0.0.0 Mobile Safari/537.36");

            // 支持 <input type="file">（导入备份/歌单 JSON、开屏媒体等）
            web.setWebChromeClient(new WebChromeClient() {
                @Override
                public boolean onShowFileChooser(WebView webView,
                                                 ValueCallback<Uri[]> callback,
                                                 FileChooserParams fileChooserParams) {
                    // 旧请求若还没结果，先回 null 释放，避免 WebView 卡死
                    if (filePathCallback != null) {
                        filePathCallback.onReceiveValue(null);
                    }
                    filePathCallback = callback;
                    try {
                        Intent intent = new Intent(Intent.ACTION_GET_CONTENT);
                        intent.addCategory(Intent.CATEGORY_OPENABLE);
                        String[] accepts = fileChooserParams != null
                                ? fileChooserParams.getAcceptTypes() : null;
                        String first = (accepts != null && accepts.length > 0 && accepts[0] != null)
                                ? accepts[0].trim() : "*/*";
                        // json 类型在不少系统选择器里匹配不到文件，放宽为 */*
                        if (first.isEmpty() || "*/*".equals(first) || first.contains("json")) {
                            intent.setType("*/*");
                        } else {
                            intent.setType(first);
                        }
                        if (fileChooserParams != null
                                && fileChooserParams.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE) {
                            intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                        }
                        startActivityForResult(Intent.createChooser(intent, "选择文件"), FILE_CHOOSER_REQUEST);
                    } catch (Exception e) {
                        filePathCallback = null;
                        callback.onReceiveValue(null);
                        Toast.makeText(MainActivity.this, "无法打开文件选择器", Toast.LENGTH_SHORT).show();
                    }
                    return true;
                }
            });
            web.setWebViewClient(new WebViewClient() {
                @Override
                public boolean shouldOverrideUrlLoading(WebView view, String url) {
                    if (url.startsWith("http://127.0.0.1")) return false;
                    try {
                        startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url)));
                    } catch (Exception ignored) { }
                    return true;
                }
            });

            web.addJavascriptInterface(new NativeBridge(), "BMFMAndroid");
            web.loadUrl("http://127.0.0.1:" + port + "/index.html");
            // 装完新包首次启动也清一次缓存
            web.postDelayed(new Runnable() {
                @Override
                public void run() {
                    try { web.clearCache(true); } catch (Exception ignored) { }
                }
            }, 1500);

            setupPlaybackService();
            registerDownloadReceiver();
            requestNotifyPermission();
        } catch (Exception e) {
            Toast.makeText(this, "启动失败：" + e.getMessage(), Toast.LENGTH_LONG).show();
            finish();
        }
    }

    /* ======================================================================
       通知栏播放控制
       ====================================================================== */
    private void setupPlaybackService() {
        try {
            Intent i = new Intent(this, PlaybackService.class);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                startForegroundService(i);
            } else {
                startService(i);
            }
        } catch (Exception ignored) { }

        // 通知栏按钮 → WebView
        PlaybackService.bridge = new PlaybackService.Bridge() {
            @Override
            public void onCommand(final String action) {
                runOnUiThread(new Runnable() {
                    @Override
                    public void run() {
                        if (web == null) return;
                        web.evaluateJavascript(
                                "window.__bmfmCommand && window.__bmfmCommand('" + action + "')", null);
                    }
                });
            }
        };
    }

    private void requestNotifyPermission() {
        if (Build.VERSION.SDK_INT >= 33) {
            try {
                if (checkSelfPermission("android.permission.POST_NOTIFICATIONS")
                        != android.content.pm.PackageManager.PERMISSION_GRANTED) {
                    requestPermissions(new String[]{"android.permission.POST_NOTIFICATIONS"}, 1001);
                }
            } catch (Exception ignored) { }
        }
    }

    /* ======================================================================
       给前端调用的原生桥
       ====================================================================== */
    private class NativeBridge {
        @JavascriptInterface
        public boolean available() {
            return true;
        }

        @JavascriptInterface
        public String platform() {
            return "android";
        }

        /** 打开平台网页登录，登录成功后回调 window.__bmfmLoginResult */
        @JavascriptInterface
        public void openLogin(final String source) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    showLogin(source);
                }
            });
        }

        @JavascriptInterface
        public void toast(final String msg) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    Toast.makeText(MainActivity.this, msg, Toast.LENGTH_SHORT).show();
                }
            });
        }

        /**
         * 前端每次路由/浮层变化都会同步一次，
         * 物理返回键据此决定「返回上一级」还是「双击退出」。
         */
        @JavascriptInterface
        public void setCanGoBack(boolean can) {
            canGoBack = can;
        }

        /* ---------------- 原生持久化 ----------------
         * WebView 的 localStorage 依赖 origin，一旦端口变了或数据被系统清掉就全没。
         * 这里再落一份到 SharedPreferences，双保险。
         */
        @JavascriptInterface
        public String loadStore() {
            try {
                return configStore().load();
            } catch (Exception e) {
                return "";
            }
        }

        @JavascriptInterface
        public void saveStore(String json) {
            if (json == null || json.length() < 2) return;
            try {
                configStore().save(json);
            } catch (Exception ignored) { }
        }

        @JavascriptInterface
        public void clearStore() {
            try {
                configStore().clear();
            } catch (Exception ignored) { }
        }

        /* ---------------- 开屏媒体 ---------------- */

        /** 前端把文件读成 base64 传过来，落到 手机存储/BMFreeMusic/ */
        @JavascriptInterface
        public String saveMedia(final String filename, final String mime, final String base64) {
            if (base64 == null || base64.length() < 8) return null;
            try {
                byte[] data = android.util.Base64.decode(base64, android.util.Base64.DEFAULT);
                return configStore().saveMedia(filename, mime, data);
            } catch (Exception e) {
                return null;
            }
        }

        /** 媒体文件的可访问地址 */
        @JavascriptInterface
        public String mediaUrl(final String name) {
            if (name == null || name.isEmpty()) return null;
            try {
                File f = configStore().mediaFile(name);
                if (f == null) return null;
                return "http://127.0.0.1:" + server.port + "/api/media?f=" + Uri.encode(f.getName());
            } catch (Exception ignored) {
                return null;
            }
        }

        /* ---------------- 桌面歌词 ---------------- */

        @JavascriptInterface
        public boolean canDrawOverlay() {
            return LyricsService.canDraw(MainActivity.this);
        }

        @JavascriptInterface
        public void requestOverlayPermission() {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    LyricsService.requestPermission(MainActivity.this);
                }
            });
        }

        @JavascriptInterface
        public void enableDeskLyrics() {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    LyricsService.start(MainActivity.this);
                }
            });
        }

        @JavascriptInterface
        public void disableDeskLyrics() {
            LyricsService.stop(MainActivity.this);
        }

        @JavascriptInterface
        public void updateDeskLyrics(String current) {
            LyricsService s = LyricsService.instance;
            if (s != null) s.update(current);
        }

        /** 悬浮窗是否已经挂上（前端用来判断要不要重试） */
        @JavascriptInterface
        public boolean deskLyricsReady() {
            LyricsService s = LyricsService.instance;
            return s != null;
        }

        /** 桌面歌词样式：颜色（#RRGGBB）与不透明度（0~1） */
        @JavascriptInterface
        public void setDeskLyricsStyle(String color, double alpha) {
            LyricsService s = LyricsService.instance;
            if (s != null) s.setStyle(color, (float) alpha);
        }

        /** 桌面歌词是否可拖动（可拖动=窗口接收触摸；关闭=完全不挡点击） */
        @JavascriptInterface
        public void setDeskLyricsDraggable(boolean can) {
            LyricsService s = LyricsService.instance;
            if (s != null) s.setTouchable(can);
        }

        /** 当前配置文件的实际路径，设置页里给用户看 */
        @JavascriptInterface
        public String configPath() {
            try {
                return configStore().primaryPath();
            } catch (Exception ignored) {
                return "";
            }
        }

        /** 播放状态推给通知栏 */
        @JavascriptInterface
        public void updatePlayback(final String json) {
            if (json == null) return;
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    try {
                        if (PlaybackService.instance == null) setupPlaybackService();
                        if (PlaybackService.instance != null) {
                            PlaybackService.instance.updateFromJson(json);
                        }
                    } catch (Exception ignored) { }
                }
            });
        }

        /**
         * 交给系统 DownloadManager 下载到 Music 目录。
         * 返回 DownloadManager 任务 ID 字符串（失败返回 ""），前端据此查询真实下载状态，
         * 不再入队即算作「已下载」。
         */
        @JavascriptInterface
        public String download(final String url, final String filename) {
            if (url == null || url.isEmpty()) return "";
            try {
                DownloadManager dm = (DownloadManager) getSystemService(DOWNLOAD_SERVICE);
                if (dm == null) return "";
                String safeName = safeFileName(filename);
                DownloadManager.Request req = new DownloadManager.Request(Uri.parse(url));
                req.setTitle(safeName);
                req.setDescription("BM Free Music");
                req.setMimeType("audio/mpeg");
                req.setNotificationVisibility(
                        DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
                req.setDestinationInExternalPublicDir(
                        Environment.DIRECTORY_MUSIC, safeName);
                req.allowScanningByMediaScanner();
                long id = dm.enqueue(req);
                return String.valueOf(id);
            } catch (Exception e) {
                return "";
            }
        }

        /** 查询下载任务真实状态：{id, status: pending|running|success|failed|canceled, reason} */
        @JavascriptInterface
        public String getDownloadStatus(String idStr) {
            return queryDownloadStatusJson(idStr);
        }

        /** 取消某个下载任务（前端可调用；取消后状态会变 canceled） */
        @JavascriptInterface
        public boolean cancelDownload(String idStr) {
            try {
                DownloadManager dm = (DownloadManager) getSystemService(DOWNLOAD_SERVICE);
                if (dm == null) return false;
                int n = dm.remove(Long.parseLong(idStr));
                return n > 0;
            } catch (Exception e) {
                return false;
            }
        }

        /** 检查 Music 目录下对应文件是否真的已存在（非 0 字节） */
        @JavascriptInterface
        public boolean downloadExists(String filename) {
            try {
                File dir = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_MUSIC);
                File f = new File(dir, safeFileName(filename));
                return f.exists() && f.isFile() && f.length() > 0;
            } catch (Throwable t) {
                return false;
            }
        }

        /** 把文本（备份 JSON / 歌单 JSON 等）真正保存到 下载/BMFreeMusic/ 下 */
        @JavascriptInterface
        public String saveTextFile(String filename, String mime, String content) {
            String safe = safeFileName(filename);
            String text = content == null ? "" : content;
            byte[] bytes = text.getBytes(Charset.forName("UTF-8"));
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    // 先清理同名旧文件，避免 MediaStore 自动改名成 "xxx (1).json"
                    deleteDownloadEntries(safe);
                    ContentValues values = new ContentValues();
                    values.put(MediaStore.Downloads.DISPLAY_NAME, safe);
                    values.put(MediaStore.Downloads.MIME_TYPE,
                            mime != null && !mime.isEmpty() ? mime : "application/json");
                    values.put(MediaStore.Downloads.RELATIVE_PATH,
                            Environment.DIRECTORY_DOWNLOADS + File.separator + "BMFreeMusic");
                    values.put(MediaStore.Downloads.IS_PENDING, 1);
                    Uri uri = getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                    if (uri == null) throw new Exception("MediaStore 创建文件失败");
                    try {
                        OutputStream os = getContentResolver().openOutputStream(uri);
                        if (os == null) throw new Exception("无法打开输出流");
                        os.write(bytes);
                        os.flush();
                        os.close();
                    } catch (Exception ex) {
                        try { getContentResolver().delete(uri, null, null); } catch (Exception ignored) { }
                        throw ex;
                    }
                    values.clear();
                    values.put(MediaStore.Downloads.IS_PENDING, 0);
                    getContentResolver().update(uri, values, null, null);
                    return "{\"ok\":true,\"path\":" + JSONObject.quote("Download/BMFreeMusic/" + safe) + "}";
                } else {
                    File dir = new File(Environment.getExternalStoragePublicDirectory(
                            Environment.DIRECTORY_DOWNLOADS), "BMFreeMusic");
                    if (!dir.exists() && !dir.mkdirs()) throw new Exception("无法创建下载目录");
                    File f = new File(dir, safe);
                    FileOutputStream fos = new FileOutputStream(f);
                    try {
                        fos.write(bytes);
                        fos.flush();
                    } finally {
                        fos.close();
                    }
                    return "{\"ok\":true,\"path\":" + JSONObject.quote(f.getAbsolutePath()) + "}";
                }
            } catch (Exception e) {
                // 公共 Download 目录不可写时，退回应用可用的 BMFreeMusic 目录（仍是真实落盘）
                try {
                    File dir = new File(configStore().mediaDir(), "exports");
                    if (!dir.exists()) dir.mkdirs();
                    File f = new File(dir, safe);
                    FileOutputStream fos = new FileOutputStream(f);
                    try {
                        fos.write(bytes);
                        fos.flush();
                    } finally {
                        fos.close();
                    }
                    return "{\"ok\":true,\"path\":" + JSONObject.quote(f.getAbsolutePath()) + "}";
                } catch (Exception ex) {
                    String msg = e.getMessage() != null ? e.getMessage() : String.valueOf(ex.getMessage());
                    return "{\"ok\":false,\"error\":" + JSONObject.quote(msg) + "}";
                }
            }
        }

        /**
         * 下载新版本并拉起安装器。
         * 自己用 HttpURLConnection 下而不是丢给 DownloadManager：
         * 需要在下载结束后立刻装、并把进度回传给页面。
         */
        @JavascriptInterface
        public void updateApk(final String url, final String filename) {
            if (url == null || url.isEmpty()) return;
            new Thread(new Runnable() {
                @Override
                public void run() {
                    HttpURLConnection conn = null;
                    try {
                        conn = (HttpURLConnection) new URL(url).openConnection();
                        conn.setConnectTimeout(20000);
                        conn.setReadTimeout(40000);
                        conn.setInstanceFollowRedirects(true);
                        conn.setRequestProperty("User-Agent",
                                "Mozilla/5.0 (Linux; Android 12) AppleWebKit/537.36 Chrome/120 Mobile Safari/537.36");
                        conn.connect();
                        int code = conn.getResponseCode();
                        if (code != 200) {
                            toastUi("更新下载失败：HTTP " + code);
                            return;
                        }
                        int total = conn.getContentLength();
                        File out = new File(getCacheDir(), "update.apk");
                        if (out.exists()) out.delete();

                        InputStream in = conn.getInputStream();
                        FileOutputStream fos = new FileOutputStream(out);
                        byte[] buf = new byte[16384];
                        long done = 0;
                        int lastPct = -5;
                        int n;
                        while ((n = in.read(buf)) > 0) {
                            fos.write(buf, 0, n);
                            done += n;
                            if (total > 0) {
                                int pct = (int) (done * 100 / total);
                                if (pct - lastPct >= 5) {
                                    lastPct = pct;
                                    notifyProgress(pct);
                                }
                            }
                        }
                        fos.flush();
                        fos.close();
                        in.close();
                        conn.disconnect();   // 下载结束立刻断开，不再占用代理连接
                        conn = null;

                        if (out.length() < 50000) {
                            toastUi("更新包不完整，请重试");
                            return;
                        }
                        notifyProgress(100);
                        installApk();
                    } catch (Exception e) {
                        toastUi("更新下载失败：" + e.getMessage());
                    } finally {
                        if (conn != null) conn.disconnect();
                    }
                }
            }).start();
        }

        @JavascriptInterface
        public void hidePlayback() {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    try {
                        if (PlaybackService.instance != null) {
                            PlaybackService.instance.clearNotification();
                        }
                    } catch (Exception ignored) { }
                }
            });
        }
    }

    private static final String PREF_NAME = "bmfm_store";
    private static final String KEY_STATE = "state_json";

    private ConfigStore configStore;

    /** 配置存储：优先 手机存储/BMFreeMusic/，放不下再退到别的统一路径 */
    private ConfigStore configStore() {
        if (configStore == null) configStore = new ConfigStore(this);
        return configStore;
    }

    private static String safeFileName(String name) {
        String s = (name == null ? "" : name).replaceAll("[\\\\/:*?\"<>|\\r\\n]", "_").trim();
        return s.isEmpty() ? "audio.mp3" : s;
    }

    /** 查询并整理 DownloadManager 状态为前端认识的 JSON */
    private String queryDownloadStatusJson(String idStr) {
        JSONObject o = new JSONObject();
        try {
            long id = Long.parseLong(idStr);
            o.put("id", String.valueOf(id));
            DownloadManager dm = (DownloadManager) getSystemService(DOWNLOAD_SERVICE);
            if (dm == null) {
                o.put("status", "failed");
                o.put("reason", "下载服务不可用");
                return o.toString();
            }
            Cursor c = dm.query(new DownloadManager.Query().setFilterById(id));
            if (c == null || c.getCount() == 0) {
                if (c != null) c.close();
                // 记录被移除 = 用户在下载管理器取消或删除了任务
                o.put("status", "canceled");
                o.put("reason", "任务已取消或移除");
                return o.toString();
            }
            c.moveToFirst();
            int status = c.getInt(c.getColumnIndexOrThrow(DownloadManager.COLUMN_STATUS));
            int reason = c.getInt(c.getColumnIndexOrThrow(DownloadManager.COLUMN_REASON));
            c.close();
            String mapped;
            switch (status) {
                case DownloadManager.STATUS_SUCCESSFUL:
                    mapped = "success";
                    break;
                case DownloadManager.STATUS_FAILED:
                    mapped = "failed";
                    break;
                case DownloadManager.STATUS_PENDING:
                    mapped = "pending";
                    break;
                default:
                    mapped = "running"; // STATUS_RUNNING / STATUS_PAUSED 继续等待
                    break;
            }
            o.put("status", mapped);
            if ("failed".equals(mapped)) {
                o.put("reason", "系统下载错误码 " + reason);
            }
        } catch (Exception e) {
            try {
                o.put("status", "pending"); // 临时查询异常不要误杀任务
            } catch (Exception ignored) { }
        }
        return o.toString();
    }

    private void deleteDownloadEntries(String displayName) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return;
        try {
            String rel = Environment.DIRECTORY_DOWNLOADS + File.separator + "BMFreeMusic";
            getContentResolver().delete(MediaStore.Downloads.EXTERNAL_CONTENT_URI,
                    MediaStore.Downloads.DISPLAY_NAME + "=? AND " + MediaStore.Downloads.RELATIVE_PATH + "=?",
                    new String[]{ displayName, rel + File.separator });
        } catch (Throwable ignored) { }
    }

    private void registerDownloadReceiver() {
        try {
            downloadReceiver = new BroadcastReceiver() {
                @Override
                public void onReceive(Context context, Intent intent) {
                    if (intent == null
                            || !DownloadManager.ACTION_DOWNLOAD_COMPLETE.equals(intent.getAction())) return;
                    long id = intent.getLongExtra(DownloadManager.EXTRA_DOWNLOAD_ID, -1L);
                    if (id < 0) return;
                    final String json = queryDownloadStatusJson(String.valueOf(id));
                    if (web == null) return;
                    web.post(new Runnable() {
                        @Override
                        public void run() {
                            try {
                                if (web == null) return;
                                web.evaluateJavascript(
                                        "window.__bmfmDownloadResult&&window.__bmfmDownloadResult("
                                                + JSONObject.quote(json) + ")", null);
                            } catch (Exception ignored) { }
                        }
                    });
                }
            };
            IntentFilter filter = new IntentFilter(DownloadManager.ACTION_DOWNLOAD_COMPLETE);
            if (Build.VERSION.SDK_INT >= 33) {
                registerReceiver(downloadReceiver, filter, Context.RECEIVER_EXPORTED);
            } else {
                registerReceiver(downloadReceiver, filter);
            }
        } catch (Exception ignored) { }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == FILE_CHOOSER_REQUEST) {
            ValueCallback<Uri[]> cb = filePathCallback;
            filePathCallback = null;
            if (cb == null) return;
            // 取消选择时 results 为 null，回调 null 让网页端的文件选择框关闭
            Uri[] results = null;
            if (resultCode == Activity.RESULT_OK && data != null) {
                android.content.ClipData clip = data.getClipData();
                if (clip != null && clip.getItemCount() > 0) {
                    results = new Uri[clip.getItemCount()];
                    for (int i = 0; i < clip.getItemCount(); i++) {
                        results[i] = clip.getItemAt(i).getUri();
                    }
                } else if (data.getData() != null) {
                    results = new Uri[]{ data.getData() };
                }
            }
            cb.onReceiveValue(results);
        }
    }

    private android.content.SharedPreferences prefs() {
        return getSharedPreferences(PREF_NAME, MODE_PRIVATE);
    }

    /** 让前端立刻把内存里的数据落盘（退出/切后台前调用） */
    private void flushWebStore() {
        if (web == null) return;
        try {
            web.evaluateJavascript(
                    "try{window.bmfm&&window.bmfm.store&&window.bmfm.store.flush()}catch(e){}", null);
        } catch (Exception ignored) { }
    }

    /* ======================================================================
       平台网页登录
       ====================================================================== */
    private void toastUi(final String msg) {
        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                Toast.makeText(MainActivity.this, msg, Toast.LENGTH_LONG).show();
            }
        });
    }

    private void notifyProgress(final int pct) {
        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                try {
                    if (web != null) {
                        web.evaluateJavascript(
                                "window.__bmfmUpdateProgress&&window.__bmfmUpdateProgress(" + pct + ")",
                                null);
                    }
                } catch (Exception ignored) { }
                if (pct == 100) {
                    Toast.makeText(MainActivity.this, "下载完成，正在打开安装器", Toast.LENGTH_SHORT).show();
                }
            }
        });
    }

    private void installApk() {
        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                try {
                    Intent i = new Intent(Intent.ACTION_VIEW);
                    i.setDataAndType(ApkProvider.CONTENT_URI,
                            "application/vnd.android.package-archive");
                    i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION
                            | Intent.FLAG_ACTIVITY_NEW_TASK);
                    startActivity(i);
                } catch (Exception e) {
                    Toast.makeText(MainActivity.this,
                            "无法拉起安装器：" + e.getMessage(), Toast.LENGTH_LONG).show();
                }
            }
        });
    }

    private void showLogin(final String source) {
        final String url = LOGIN_URLS.get(source);
        if (url == null) {
            Toast.makeText(this, "暂不支持该平台", Toast.LENGTH_SHORT).show();
            return;
        }

        final Dialog dlg = new Dialog(this, android.R.style.Theme_Black_NoTitleBar);
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(Color.parseColor("#f8fafd"));

        // 顶部栏
        LinearLayout bar = new LinearLayout(this);
        bar.setOrientation(LinearLayout.HORIZONTAL);
        bar.setGravity(Gravity.CENTER_VERTICAL);
        bar.setBackgroundColor(Color.parseColor("#ffffff"));
        bar.setPadding(dp(12), dp(8), dp(12), dp(8));

        TextView close = new TextView(this);
        close.setText("✕");
        close.setTextSize(20);
        close.setTextColor(Color.parseColor("#444746"));
        close.setPadding(dp(8), dp(4), dp(16), dp(4));
        close.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                dlg.dismiss();
            }
        });

        TextView title = new TextView(this);
        title.setText("登录 " + NAMES.get(source));
        title.setTextSize(16);
        title.setTextColor(Color.parseColor("#1f1f1f"));
        LinearLayout.LayoutParams tp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        tp.leftMargin = dp(4);

        TextView hint = new TextView(this);
        hint.setText("登录成功会自动返回");
        hint.setTextSize(11);
        hint.setTextColor(Color.parseColor("#747775"));

        bar.addView(close);
        bar.addView(title, tp);
        bar.addView(hint);
        root.addView(bar, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        // 登录用 WebView
        final WebView loginWeb = new WebView(this);
        WebSettings ls = loginWeb.getSettings();
        ls.setJavaScriptEnabled(true);
        ls.setDomStorageEnabled(true);
        ls.setDatabaseEnabled(true);
        ls.setUseWideViewPort(true);
        ls.setLoadWithOverviewMode(true);
        ls.setBuiltInZoomControls(true);
        ls.setDisplayZoomControls(false);
        ls.setSupportZoom(true);
        ls.setUserAgentString(
                "Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 " +
                "(KHTML, like Gecko) Chrome/122.0.0.0 Mobile Safari/537.36");

        CookieManager cm = CookieManager.getInstance();
        cm.setAcceptCookie(true);
        cm.setAcceptThirdPartyCookies(loginWeb, true);

        loginWeb.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, String u) {
                return false; // 登录流程全在弹窗内完成
            }
        });
        loginWeb.loadUrl(url);

        LinearLayout.LayoutParams wp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f);
        root.addView(loginWeb, wp);

        dlg.setContentView(root);
        dlg.setCanceledOnTouchOutside(false);
        dlg.setOnKeyListener(new Dialog.OnKeyListener() {
            @Override
            public boolean onKey(android.content.DialogInterface d, int keyCode, KeyEvent event) {
                if (keyCode == KeyEvent.KEYCODE_BACK) {
                    dlg.dismiss();
                    return true;
                }
                return false;
            }
        });
        dlg.show();

        // 每 1.2 秒检查一次 Cookie，命中登录判据就收网
        final Handler handler = new Handler(Looper.getMainLooper());
        final String[] keys = LOGIN_KEYS.get(source);
        final Runnable[] task = new Runnable[1];
        final long deadline = System.currentTimeMillis() + 5 * 60 * 1000;

        task[0] = new Runnable() {
            @Override
            public void run() {
                if (!dlg.isShowing()) return;
                if (System.currentTimeMillis() > deadline) {
                    handler.removeCallbacks(task[0]);
                    return;
                }

                String cookie = null;
                try {
                    cookie = CookieManager.getInstance().getCookie(url);
                } catch (Exception ignored) { }

                String hit = matchKey(cookie, keys);
                if (hit != null) {
                    handler.removeCallbacks(task[0]);
                    deliverLogin(source, cookie);
                    Toast.makeText(MainActivity.this,
                            NAMES.get(source) + " 登录成功", Toast.LENGTH_SHORT).show();
                    dlg.dismiss();
                    return;
                }
                handler.postDelayed(task[0], 1200);
            }
        };
        handler.postDelayed(task[0], 1200);

        dlg.setOnDismissListener(new android.content.DialogInterface.OnDismissListener() {
            @Override
            public void onDismiss(android.content.DialogInterface di) {
                handler.removeCallbacks(task[0]);
                try {
                    loginWeb.loadUrl("about:blank");
                    loginWeb.destroy();
                } catch (Exception ignored) { }
            }
        });
    }

    private String matchKey(String cookie, String[] keys) {
        if (cookie == null || keys == null) return null;
        for (String k : keys) {
            if (cookie.contains(k + "=")) return k;
        }
        return null;
    }

    /** 把 Cookie 交回前端 */
    private void deliverLogin(String source, String cookie) {
        if (web == null) return;
        try {
            JSONObject obj = new JSONObject();
            obj.put("source", source);
            obj.put("cookie", cookie == null ? "" : cookie);
            String arg = JSONObject.quote(obj.toString());
            web.evaluateJavascript(
                    "window.__bmfmLoginResult && window.__bmfmLoginResult(" + arg + ")", null);
        } catch (Exception ignored) { }
    }

    private int dp(int v) {
        return (int) (v * getResources().getDisplayMetrics().density + 0.5f);
    }

    /* ======================================================================
       系统事件
       ====================================================================== */
    @Override
    public boolean onKeyDown(int keyCode, KeyEvent event) {
        if (keyCode == KeyEvent.KEYCODE_BACK) {
            // 有上一级（子页面 / 浮层 / 队列抽屉）就先返回
            if (canGoBack && web != null) {
                web.evaluateJavascript(
                        "window.__bmfmBack && window.__bmfmBack()", null);
                return true;
            }
            // 已经在根页面：双击退出
            long now = System.currentTimeMillis();
            if (now - lastBackPressed < 2000) {
                return super.onKeyDown(keyCode, event);
            }
            lastBackPressed = now;
            Toast.makeText(this, "再按一次退出", Toast.LENGTH_SHORT).show();
            return true;
        }
        return super.onKeyDown(keyCode, event);
    }

    @Override
    protected void onPause() {
        super.onPause();
        flushWebStore();          // 切后台先把数据落盘
        if (web != null) web.onPause();
    }

    @Override
    protected void onStop() {
        super.onStop();
        flushWebStore();
        // 退到后台，桌面歌词悬浮窗才显示出来
        LyricsService.notifyForeground(this, false);
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (web != null) web.onResume();
        LyricsService.notifyForeground(this, true);
    }

    @Override
    protected void onDestroy() {
        if (filePathCallback != null) {
            try { filePathCallback.onReceiveValue(null); } catch (Exception ignored) { }
            filePathCallback = null;
        }
        if (downloadReceiver != null) {
            try { unregisterReceiver(downloadReceiver); } catch (Exception ignored) { }
            downloadReceiver = null;
        }
        LyricsService.stop(this);
        if (server != null) server.stop();
        if (web != null) {
            try {
                web.loadUrl("about:blank");
                web.destroy();
            } catch (Exception ignored) { }
        }
        super.onDestroy();
    }
}
