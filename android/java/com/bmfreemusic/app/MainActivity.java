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
import android.content.pm.ApplicationInfo;
import android.database.Cursor;
import android.graphics.Color;
import android.net.Uri;
import android.net.ConnectivityManager;
import android.net.NetworkCapabilities;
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
import android.webkit.PermissionRequest;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.Button;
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
    private PlaybackEngineBridge playbackEngine;
    private WebDavBridge webDav;
    private volatile boolean nativeAudioInUse;

    private WebView web;
    private static final int REMOTE_CAMERA_PERMISSION = 1124;
    private volatile long remoteCameraArmedUntil;
    private PermissionRequest remoteCameraRequest;
    private LocalServer server;
    private BroadcastReceiver downloadReceiver;
    private ValueCallback<Uri[]> filePathCallback;
    private static final int FILE_CHOOSER_REQUEST = 4202;
    private static final int LOCAL_AUDIO_REQUEST = 4203;
    private static final int REMOTE_FILE_REQUEST = 4204;
    private volatile Uri remoteSelectedFile;
    private volatile java.util.concurrent.Future<?> remoteFileTask;

    private void remoteFileEvent(String callback, String value) {
        runOnUiThread(() -> {
            if (web != null && !isDestroyed()) web.evaluateJavascript(
                    "window." + callback + "&&window." + callback + "(" + value + ")", null);
        });
    }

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
        PlaybackWidget.initialize(this);

        Window w = getWindow();
        w.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);

        try {
            libraryDatabase = new LibraryDatabase(this);
            libraryBackups = new LibraryBackups(this, libraryDatabase);
            server = LocalServer.forProcess(this);
            int port = server.port;
            playbackEngine = PlaybackEngineBridge.create(this, this::publishNativeAudio);
            webDav = WebDavBridge.create(this, (id, result) -> runOnUiThread(() -> {
                if (web == null || isDestroyed()) return;
                web.evaluateJavascript("window.__bmfmWebDavResult&&window.__bmfmWebDavResult("
                        + JSONObject.quote(id) + "," + JSONObject.quote(result) + ")", null);
            }));

            if ((getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0) {
                WebView.setWebContentsDebuggingEnabled(true);
            }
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
            s.setTextZoom(Math.round(getResources().getConfiguration().fontScale * 100));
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
                @Override public void onPermissionRequest(PermissionRequest request) {
                    Uri origin = request.getOrigin();
                    String[] resources = request.getResources();
                    boolean armed = android.os.SystemClock.elapsedRealtime() < remoteCameraArmedUntil;
                    remoteCameraArmedUntil = 0;
                    if (!armed || remoteCameraRequest != null || !"http".equals(origin.getScheme())
                            || !"127.0.0.1".equals(origin.getHost()) || origin.getPort() != port
                            || resources.length != 1 || !PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(resources[0])) {
                        request.deny();
                        return;
                    }
                    if (checkSelfPermission(android.Manifest.permission.CAMERA) == android.content.pm.PackageManager.PERMISSION_GRANTED) {
                        request.grant(new String[]{ PermissionRequest.RESOURCE_VIDEO_CAPTURE });
                        return;
                    }
                    remoteCameraRequest = request;
                    requestPermissions(new String[]{ android.Manifest.permission.CAMERA }, REMOTE_CAMERA_PERMISSION);
                }

                @Override public void onPermissionRequestCanceled(PermissionRequest request) {
                    if (remoteCameraRequest == request) remoteCameraRequest = null;
                }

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
                        // 扩展名不是 Android MIME 类型，交由前端验证实际文件内容。
                        if (first.isEmpty() || first.startsWith(".") || "*/*".equals(first) || first.contains("json")) {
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
                public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                    if (request.isForMainFrame()) showStartupError("HTML_LOAD_ERROR", view);
                }

                @Override
                public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse response) {
                    if (request.isForMainFrame()) showStartupError("HTML_HTTP_" + response.getStatusCode(), view);
                }

                @Override
                public boolean shouldOverrideUrlLoading(WebView view, String url) {
                    Uri destination = Uri.parse(url);
                    if ("http".equals(destination.getScheme()) && "127.0.0.1".equals(destination.getHost())
                            && destination.getPort() == port) return false;
                    try {
                        startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url)));
                    } catch (Exception ignored) { }
                    return true;
                }
            });

            web.addJavascriptInterface(new NativeBridge(), "BMFMAndroid");
            web.loadUrl("http://127.0.0.1:" + port + "/index.html?host=android");

            registerDownloadReceiver();
            requestNotifyPermission();
        } catch (Exception e) {
            showStartupError("LOCAL_START_FAILED", null);
            finish();
        }
    }

    private void showStartupError(String code, WebView failedView) {
        if (isFinishing()) return;
        LinearLayout panel = new LinearLayout(this);
        panel.setOrientation(LinearLayout.VERTICAL);
        int padding = (int) (24 * getResources().getDisplayMetrics().density);
        panel.setPadding(padding, padding, padding, padding);
        TextView title = new TextView(this);
        title.setText("BM Free Music 未能启动\n" + code);
        panel.addView(title);
        Button retry = new Button(this);
        retry.setText("重试");
        retry.setOnClickListener(view -> recreate());
        panel.addView(retry);
        if (failedView != null && server != null) {
            Button compat = new Button(this);
            compat.setText("兼容模式");
            compat.setOnClickListener(view -> {
                setContentView(failedView);
                failedView.loadUrl("http://127.0.0.1:" + server.port + "/index.html?host=android&compat=1");
            });
            panel.addView(compat);
        }
        setContentView(panel);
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

    @Override protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        if (web != null && "com.bmfreemusic.app.WIDGET_OPEN".equals(intent.getAction())) {
            web.evaluateJavascript("window.__bmfmOpenWidget&&window.__bmfmOpenWidget()", null);
        }
    }

    private void publishNativeAudio(String value) {
        if (web == null || isDestroyed()) return;
        web.evaluateJavascript("window.__bmfmNativeAudio&&window.__bmfmNativeAudio(" + JSONObject.quote(value) + ")", null);
    }

    @Override public void onConfigurationChanged(android.content.res.Configuration configuration) {
        super.onConfigurationChanged(configuration);
        if (web != null) web.getSettings().setTextZoom(Math.round(configuration.fontScale * 100));
    }

    @Override public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(requestCode, permissions, results);
        if (requestCode != REMOTE_CAMERA_PERMISSION) return;
        PermissionRequest request = remoteCameraRequest;
        remoteCameraRequest = null;
        if (request == null) return;
        if (results.length > 0 && results[0] == android.content.pm.PackageManager.PERMISSION_GRANTED && !isDestroyed()) {
            request.grant(new String[]{ PermissionRequest.RESOURCE_VIDEO_CAPTURE });
        } else request.deny();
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
    private static final long UPDATE_TEMP_LIMIT = 256L * 1024 * 1024;
    private static final Object UPDATE_TEMP_LOCK = new Object();
    private static boolean downloadingUpdate;

    private File pendingUpdate() { return new File(getCacheDir(), "update.apk.part"); }

    private final java.util.concurrent.ThreadPoolExecutor remoteRequests =
            new java.util.concurrent.ThreadPoolExecutor(1, 1, 0L,
                    java.util.concurrent.TimeUnit.MILLISECONDS,
                    new java.util.concurrent.ArrayBlockingQueue<>(4));

    private class NativeBridge {
        @JavascriptInterface
        public boolean consumeWidgetOpen() {
            Intent intent = getIntent();
            if (intent == null || !"com.bmfreemusic.app.WIDGET_OPEN".equals(intent.getAction())) return false;
            intent.setAction(null);
            return true;
        }

        @JavascriptInterface
        public void pickRemoteFile() {
            runOnUiThread(() -> {
                Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                intent.setType("*/*");
                intent.addCategory(Intent.CATEGORY_OPENABLE);
                try { startActivityForResult(intent, REMOTE_FILE_REQUEST); }
                catch (RuntimeException error) { remoteFileEvent("__bmfmRemoteFileSelected", "null"); }
            });
        }

        @JavascriptInterface
        public void cancelRemoteFile() {
            java.util.concurrent.Future<?> task = remoteFileTask;
            if (task != null) task.cancel(true);
        }

        @JavascriptInterface
        public boolean uploadRemoteFile(String payload) {
            Uri uri = remoteSelectedFile;
            if (uri == null || payload == null || payload.length() > 8192) return false;
            if (remoteFileTask != null && !remoteFileTask.isDone()) return false;
            try {
                remoteFileTask = remoteRequests.submit(() -> {
                    String result = "{\"status\":0}";
                    try (InputStream input = getContentResolver().openInputStream(uri)) {
                        if (input != null) result = RemoteClient.request(payload, input,
                                bytes -> remoteFileEvent("__bmfmRemoteFileProgress", Long.toString(bytes)));
                    } catch (Exception ignored) { }
                    remoteFileEvent("__bmfmRemoteFileResponse", result);
                });
                return true;
            } catch (java.util.concurrent.RejectedExecutionException error) { return false; }
        }

        private final RemoteDeviceStore remoteDevice = new RemoteDeviceStore(MainActivity.this);

        @JavascriptInterface
        public String loadRemoteDevice() {
            try { return remoteDevice.read(); }
            catch (Exception error) { return null; }
        }

        @JavascriptInterface
        public boolean saveRemoteDevice(String payload) {
            if (payload != null && payload.length() > 4096) return false;
            try { remoteDevice.save(payload); return true; }
            catch (Exception error) { return false; }
        }

        @JavascriptInterface
        public void armRemoteCamera() {
            remoteCameraArmedUntil = android.os.SystemClock.elapsedRealtime() + 6000;
        }

        @JavascriptInterface
        public void cancelRemoteCamera() {
            remoteCameraArmedUntil = 0;
            runOnUiThread(() -> {
                if (remoteCameraRequest == null) return;
                remoteCameraRequest.deny();
                remoteCameraRequest = null;
            });
        }
        @JavascriptInterface
        public boolean localContentId(String id, String rawUri) {
            if (id == null || id.length() > 128 || rawUri == null || rawUri.length() > 4096) return false;
            Uri uri = Uri.parse(rawUri);
            if (!"content".equals(uri.getScheme())) return false;
            try {
                remoteRequests.execute(() -> {
                    String result = null;
                    try {
                        boolean granted = false;
                        for (android.content.UriPermission permission : getContentResolver().getPersistedUriPermissions()) {
                            if (permission.isReadPermission() && uri.equals(permission.getUri())) {
                                granted = true;
                                break;
                            }
                        }
                        if (granted) {
                            java.security.MessageDigest hash = java.security.MessageDigest.getInstance("SHA-256");
                            try (InputStream stream = getContentResolver().openInputStream(uri)) {
                                if (stream != null) {
                                    int count;
                                    byte[] buffer = new byte[64 * 1024];
                                    while ((count = stream.read(buffer)) != -1) {
                                        if (Thread.currentThread().isInterrupted()) throw new java.io.IOException("Cancelled");
                                        hash.update(buffer, 0, count);
                                    }
                                    StringBuilder hex = new StringBuilder("sha256:");
                                    for (byte value : hash.digest()) {
                                        hex.append(Character.forDigit((value >>> 4) & 15, 16));
                                        hex.append(Character.forDigit(value & 15, 16));
                                    }
                                    result = hex.toString();
                                }
                            }
                        }
                    } catch (Exception ignored) { }
                    String encoded = result == null ? "null" : JSONObject.quote(result);
                    runOnUiThread(() -> {
                        if (web != null && !isDestroyed()) web.evaluateJavascript(
                                "window.__bmfmLocalContentId&&window.__bmfmLocalContentId("
                                        + JSONObject.quote(id) + "," + encoded + ")", null);
                    });
                });
                return true;
            } catch (java.util.concurrent.RejectedExecutionException error) { return false; }
        }

        @JavascriptInterface
        public boolean remoteRequest(String id, String payload) {
            if (id == null || id.length() > 128 || payload == null || payload.length() > 16384) return false;
            try {
                remoteRequests.execute(() -> {
                    String response;
                    try { response = RemoteClient.request(payload); }
                    catch (Exception error) { response = "{\"status\":0}"; }
                    String body = response;
                    runOnUiThread(() -> {
                        if (web != null && !isDestroyed()) web.evaluateJavascript(
                                "window.__bmfmRemoteResponse&&window.__bmfmRemoteResponse("
                                        + JSONObject.quote(id) + "," + JSONObject.quote(body) + ")", null);
                    });
                });
                return true;
            } catch (java.util.concurrent.RejectedExecutionException error) {
                return false;
            }
        }

        @JavascriptInterface
        public long downloadTempUsage() {
            synchronized (UPDATE_TEMP_LOCK) {
                return downloadingUpdate ? 0 : pendingUpdate().length();
            }
        }

        @JavascriptInterface
        public long clearDownloadTemp() {
            synchronized (UPDATE_TEMP_LOCK) {
                File pending = pendingUpdate();
                return downloadingUpdate || !pending.exists() || pending.delete() ? 0 : -1;
            }
        }

        @JavascriptInterface
        public long downloadTempLimit() { return UPDATE_TEMP_LIMIT; }

        @JavascriptInterface
        public long coverCacheUsage() { return server == null ? -1 : server.coverCache.usage(); }

        @JavascriptInterface
        public long clearCoverCache() {
            if (server == null) return -1;
            try { return server.coverCache.clear(); }
            catch (java.io.IOException error) { return -1; }
        }

        @JavascriptInterface
        public boolean privateLibraryAvailable() { return server != null && server.privateLibrary() != null; }

        @JavascriptInterface
        public void privateLibrary(String id, String action, String args) {
            if (!privateLibraryAvailable()) return;
            server.privateLibrary().invoke(id, action, args, (requestId, result) -> runOnUiThread(() -> {
                if (web != null && !isDestroyed()) web.evaluateJavascript(
                        "window.__bmfmPrivateLibraryResult&&window.__bmfmPrivateLibraryResult("
                        + JSONObject.quote(requestId) + "," + JSONObject.quote(result) + ")", null);
            }));
        }
        @JavascriptInterface
        public boolean webDavAvailable() { return webDav != null; }

        @JavascriptInterface
        public String webDavStatus() {
            return webDav == null ? "{\"error\":\"SECURE_STORAGE\"}" : webDav.status();
        }

        @JavascriptInterface
        public String configureWebDav(String payload) {
            return webDav == null ? "{\"error\":\"SECURE_STORAGE\"}" : webDav.configure(payload);
        }

        @JavascriptInterface
        public void startWebDavRequest(String id, String method, String name, String options) {
            if (webDav != null) webDav.request(id, method, name, options);
        }

        @JavascriptInterface
        public void cancelWebDavRequest(String id) {
            if (webDav != null) webDav.cancel(id);
        }

        @JavascriptInterface
        public String disconnectWebDav() {
            return webDav == null ? "{\"error\":\"SECURE_STORAGE\"}" : webDav.disconnect();
        }
        @JavascriptInterface
        public boolean nativeAudioAvailable() {
            return playbackEngine != null;
        }

        @JavascriptInterface
        public void connectNativeAudio() {
            runOnUiThread(() -> { if (playbackEngine != null) playbackEngine.connect(); });
        }

        @JavascriptInterface
        public void nativeAudioCommand(String message) {
            if (message == null || message.length() > 32768) return;
            runOnUiThread(() -> { if (playbackEngine != null) playbackEngine.command(message); });
        }

        @JavascriptInterface
        public void useNativeAudio(boolean enabled) {
            runOnUiThread(() -> {
                nativeAudioInUse = enabled;
                if (enabled) {
                    PlaybackService.bridge = null;
                    stopService(new Intent(MainActivity.this, PlaybackService.class));
                }
            });
        }

        @JavascriptInterface
        public void cancelNativeAudio() {
            runOnUiThread(() -> {
                if (playbackEngine == null) return;
                playbackEngine.command("{\"action\":\"stopAll\"}");
                playbackEngine.disconnect();
                nativeAudioInUse = false;
                stopService(new Intent().setClassName(MainActivity.this, getPackageName() + ".Media3PlaybackService"));
            });
        }

        @JavascriptInterface
        public void pickLocalAudio() {
            runOnUiThread(() -> {
                try {
                    Intent pick = new Intent(Intent.ACTION_OPEN_DOCUMENT)
                            .setType("audio/*")
                            .addCategory(Intent.CATEGORY_OPENABLE)
                            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION)
                            .putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                    startActivityForResult(pick, LOCAL_AUDIO_REQUEST);
                } catch (Exception failure) {
                    Toast.makeText(MainActivity.this, "无法打开音频选择器", Toast.LENGTH_SHORT).show();
                }
            });
        }
        @JavascriptInterface
        public String bootDiagnostics() {
            JSONObject report = new JSONObject();
            try {
                report.put("version", getPackageManager().getPackageInfo(getPackageName(), 0).versionName);
                report.put("android", Integer.toString(Build.VERSION.SDK_INT));
                if (Build.VERSION.SDK_INT >= 26 && WebView.getCurrentWebViewPackage() != null) {
                    report.put("webView", WebView.getCurrentWebViewPackage().versionName);
                }
            } catch (Exception ignored) { }
            return report.toString();
        }
        @JavascriptInterface
        public boolean available() {
            return true;
        }

        @JavascriptInterface
        public String platform() {
            return "android";
        }

        @JavascriptInterface
        public boolean isOnWifi() {
            ConnectivityManager manager = (ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE);
            if (manager == null) return false;
            NetworkCapabilities capabilities = manager.getNetworkCapabilities(manager.getActiveNetwork());
            return capabilities != null && capabilities.hasTransport(NetworkCapabilities.TRANSPORT_WIFI);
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
                JSONObject state = new JSONObject(libraryDatabase.read()).optJSONObject("state");
                if (state != null) return state.toString();
            } catch (Exception failure) {
                android.util.Log.w("BMFMStore", "SQLite library unavailable at startup");
            }
            try {
                return configStore().load();
            } catch (Exception e) {
                return "";
            }
        }

        @JavascriptInterface
        public boolean saveStore(String json) {
            if (json == null || json.length() < 2) return false;
            try {
                return configStore().save(json);
            } catch (Exception ignored) {
                return false;
            }
        }

        @JavascriptInterface
        public void clearStore() {
            try {
                configStore().clear();
            } catch (Exception ignored) { }
        }

        @JavascriptInterface
        public String loadLibrary() {
            try { return libraryDatabase.read(); }
            catch (Exception failure) { return ""; }
        }

        @JavascriptInterface
        public String loadLegacyLibraryCopies() {
            try { return configStore().legacyCopies(); }
            catch (Exception failure) { return ""; }
        }

        @JavascriptInterface
        public boolean migrateLibrary(String state, String copies) {
            try { return libraryDatabase.migrate(state, copies); }
            catch (Exception failure) { return false; }
        }

        @JavascriptInterface
        public boolean saveLibrary(String state, String baseRevision) {
            try { return libraryDatabase.save(state, Long.parseLong(baseRevision)); }
            catch (Exception failure) { return false; }
        }

        @JavascriptInterface
        public String migratedLibraryCopies() {
            try { return libraryDatabase.protectionCopies(); }
            catch (Exception failure) { return ""; }
        }

        @JavascriptInterface
        public String readLibraryCheckpoint() {
            try { return libraryDatabase.readCheckpoint(); }
            catch (Exception failure) { return ""; }
        }

        @JavascriptInterface
        public boolean writeLibraryCheckpoint(String payload) {
            try { return libraryDatabase.saveCheckpoint(payload); }
            catch (Exception failure) { return false; }
        }

        @JavascriptInterface
        public String createLibraryBackup(String reason) {
            try { return libraryBackups.create(reason); }
            catch (Exception failure) { return ""; }
        }

        @JavascriptInterface
        public String listLibraryBackups() {
            try { return libraryBackups.list(); }
            catch (Exception failure) { return ""; }
        }

        @JavascriptInterface
        public String readLibraryBackup(String id) {
            return libraryBackups.read(id);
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
                return getDatabasePath(LibraryDatabase.NAME).getAbsolutePath();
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
                        if (nativeAudioInUse) return;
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
            String text = content == null ? "" : content;
            return saveExport(filename, mime, text.getBytes(Charset.forName("UTF-8")));
        }

        @JavascriptInterface
        public String saveShareCard(String base64) {
            String invalid = "{\"ok\":false,\"error\":\"无效的 PNG 图片\"}";
            if (base64 == null || base64.length() > 4 * 1024 * 1024) return invalid;
            byte[] bytes;
            try { bytes = android.util.Base64.decode(base64, android.util.Base64.NO_WRAP); }
            catch (IllegalArgumentException ignored) { return invalid; }
            byte[] signature = {(byte) 137, 80, 78, 71, 13, 10, 26, 10};
            if (bytes.length < signature.length) return invalid;
            for (int i = 0; i < signature.length; i++) if (bytes[i] != signature[i]) return invalid;
            return saveExport("BMFreeMusic-card-" + System.currentTimeMillis() + ".png", "image/png", bytes);
        }

        private String saveExport(String filename, String mime, byte[] bytes) {
            String safe = safeFileName(filename);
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
            synchronized (UPDATE_TEMP_LOCK) {
                if (downloadingUpdate) return;
                downloadingUpdate = true;
            }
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
                        long total = conn.getContentLength();
                        if (total > UPDATE_TEMP_LIMIT) throw new java.io.IOException("更新包超出大小上限");
                        File pending = pendingUpdate();
                        long done = 0;
                        int lastPct = -5;
                        byte[] buffer = new byte[16384];
                        try (InputStream input = conn.getInputStream();
                             FileOutputStream output = new FileOutputStream(pending)) {
                            int count;
                            while ((count = input.read(buffer)) != -1) {
                                if (done + count > UPDATE_TEMP_LIMIT) {
                                    throw new java.io.IOException("更新包超出大小上限");
                                }
                                output.write(buffer, 0, count);
                                done += count;
                                if (total > 0) {
                                    int percent = (int) Math.min(99, done * 100 / total);
                                    if (percent - lastPct >= 5) {
                                        lastPct = percent;
                                        notifyProgress(percent);
                                    }
                                }
                            }
                        }
                        if (done < 50000 || (total > 0 && done != total)) {
                            toastUi("更新包不完整，请重试");
                            return;
                        }
                        if (!pending.renameTo(new File(getCacheDir(), "update.apk"))) {
                            throw new java.io.IOException("无法保存更新包");
                        }
                        notifyProgress(100);
                        installApk();
                    } catch (Exception e) {
                        toastUi("更新下载失败：" + e.getMessage());
                    } finally {
                        if (conn != null) conn.disconnect();
                        synchronized (UPDATE_TEMP_LOCK) {
                            downloadingUpdate = false;
                        }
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
    private LibraryDatabase libraryDatabase;
    private LibraryBackups libraryBackups;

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
        if (requestCode == REMOTE_FILE_REQUEST) {
            remoteSelectedFile = null;
            Uri uri = resultCode == RESULT_OK && data != null ? data.getData() : null;
            if (uri == null || !"content".equals(uri.getScheme())) {
                remoteFileEvent("__bmfmRemoteFileSelected", "null");
                return;
            }
            remoteRequests.execute(() -> {
                try {
                    String name = null;
                    try (android.database.Cursor row = getContentResolver().query(uri,
                            new String[]{ android.provider.OpenableColumns.DISPLAY_NAME }, null, null, null)) {
                        if (row != null && row.moveToFirst()) name = row.getString(0);
                    }
                    if (name == null) throw new java.io.IOException("Missing filename");
                    java.security.MessageDigest hash = java.security.MessageDigest.getInstance("SHA-256");
                    long bytes = 0;
                    try (InputStream file = getContentResolver().openInputStream(uri)) {
                        if (file == null) throw new java.io.IOException("Missing file");
                        byte[] buffer = new byte[64 * 1024];
                        int count;
                        while ((count = file.read(buffer)) != -1) {
                            bytes += count;
                            if (bytes > 1024L * 1024 * 1024) throw new java.io.IOException("File too large");
                            hash.update(buffer, 0, count);
                        }
                    }
                    StringBuilder hex = new StringBuilder();
                    for (byte value : hash.digest()) {
                        hex.append(Character.forDigit((value >>> 4) & 15, 16));
                        hex.append(Character.forDigit(value & 15, 16));
                    }
                    JSONObject info = new JSONObject().put("name", name).put("bytes", bytes).put("sha256", hex.toString());
                    remoteSelectedFile = uri;
                    remoteFileEvent("__bmfmRemoteFileSelected", info.toString());
                } catch (Exception error) { remoteFileEvent("__bmfmRemoteFileSelected", "null"); }
            });
            return;
        }
        if (requestCode == LOCAL_AUDIO_REQUEST) {
            if (resultCode == Activity.RESULT_OK && data != null) publishLocalAudio(data);
            return;
        }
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

    private void publishLocalAudio(Intent data) {
        org.json.JSONArray files = new org.json.JSONArray();
        android.content.ClipData selected = data.getClipData();
        int count = selected == null ? 1 : selected.getItemCount();
        for (int i = 0; i < count; i++) {
            Uri uri = selected == null ? data.getData() : selected.getItemAt(i).getUri();
            if (uri == null || !"content".equals(uri.getScheme())) continue;
            try {
                getContentResolver().takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION);
                String name = "本地音频";
                try (Cursor row = getContentResolver().query(uri,
                        new String[]{android.provider.OpenableColumns.DISPLAY_NAME}, null, null, null)) {
                    if (row != null && row.moveToFirst() && row.getString(0) != null) name = row.getString(0);
                }
                String id = java.util.UUID.nameUUIDFromBytes(uri.toString().getBytes(Charset.forName("UTF-8"))).toString();
                files.put(new JSONObject().put("uri", uri.toString()).put("name", name).put("id", id));
            } catch (Exception unavailable) { /* a document without a persistent read grant cannot be restored */ }
        }
        if (web != null) web.evaluateJavascript("window.__bmfmLocalAudio&&window.__bmfmLocalAudio(" + files + ")", null);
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
        remoteCameraArmedUntil = 0;
        if (remoteCameraRequest != null) {
            remoteCameraRequest.deny();
            remoteCameraRequest = null;
        }
        remoteRequests.shutdownNow();
        LyricsService.stop(this);
        if (playbackEngine != null) playbackEngine.disconnect();
        if (webDav != null) webDav.close();
        PlaybackService.bridge = null;
        if (web != null) {
            try {
                web.loadUrl("about:blank");
                web.destroy();
            } catch (Exception ignored) { }
        }
        if (libraryDatabase != null) libraryDatabase.close();
        super.onDestroy();
    }
}
