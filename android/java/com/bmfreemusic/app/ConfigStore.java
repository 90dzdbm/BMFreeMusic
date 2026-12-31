package com.bmfreemusic.app;

import android.content.Context;
import android.content.SharedPreferences;
import android.os.Environment;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.nio.charset.Charset;

/**
 * ConfigStore —— 配置文件的多路径保存与加载
 *
 * 用户要求：配置文件优先放在「手机存储 / BMFreeMusic /」下面。
 * 放不进去（没有权限、目录建不出来）就换一个统一路径，优先级依次降低：
 *
 *   1. /sdcard/BMFreeMusic/bmfm_config.json      ← 手机存储/BMFreeMusic
 *   2. /sdcard/Documents/BMFreeMusic/bmfm_config.json
 *   3. /sdcard/Android/data/<pkg>/files/BMFreeMusic/bmfm_config.json
 *   4. <应用私有目录>/BMFreeMusic/bmfm_config.json
 *   5. SharedPreferences（兜底，永远可用）
 *
 * 写：写入所有可写候选路径 + SharedPreferences（保持多份同步，避免某路径权限变化后残留旧数据）。
 * 读：汇总全部候选文件和 SharedPreferences，按内容里的 _savedAt 时间戳（缺失时退回文件 mtime）
 *     取最新的一份有效 JSON，而不是只比较某个文件的 lastModified。
 */
public class ConfigStore {

    private static final String FILE_NAME = "bmfm_config.json";
    private static final String DIR_NAME = "BMFreeMusic";
    private static final String PREF_NAME = "bmfm_store";
    private static final String KEY_STATE = "state_json";

    private final Context ctx;
    private final SharedPreferences prefs;

    public ConfigStore(Context context) {
        this.ctx = context.getApplicationContext();
        this.prefs = this.ctx.getSharedPreferences(PREF_NAME, Context.MODE_PRIVATE);
    }

    /* ------------------------------------------------------------------
       候选路径（按优先级）
       ------------------------------------------------------------------ */
    private File[] candidates() {
        File[] list = new File[4];

        // 1. 手机存储/BMFreeMusic
        File sd = externalRoot();
        list[0] = sd == null ? null : new File(new File(sd, DIR_NAME), FILE_NAME);

        // 2. 公共文档目录（Android 11+ 应用也能直接写，无需任何权限）
        File docs = publicDir("Documents");
        list[1] = docs == null ? null : new File(new File(docs, DIR_NAME), FILE_NAME);

        // 3. 应用专属外部目录
        File extFiles = ctx.getExternalFilesDir(null);
        list[2] = extFiles == null ? null : new File(new File(extFiles, DIR_NAME), FILE_NAME);

        // 4. 应用私有目录
        File files = ctx.getFilesDir();
        list[3] = files == null ? null : new File(new File(files, DIR_NAME), FILE_NAME);

        return list;
    }

    /** 公共目录（Documents / Music 等），拿不到就返回 null */
    private File publicDir(String type) {
        try {
            File d = Environment.getExternalStoragePublicDirectory(type);
            if (d == null) return null;
            if (!Environment.MEDIA_MOUNTED.equals(Environment.getExternalStorageState())) return null;
            return d;
        } catch (Throwable t) {
            return null;
        }
    }

    private File externalRoot() {
        try {
            if (!Environment.MEDIA_MOUNTED.equals(Environment.getExternalStorageState())) return null;
            return Environment.getExternalStorageDirectory();
        } catch (Throwable t) {
            return null;
        }
    }

    /** 当前实际在用的主路径（第一个存在且父目录可写的） */
    public String primaryPath() {
        File[] list = candidates();
        for (File f : list) {
            if (f == null) continue;
            File dir = f.getParentFile();
            if (dir != null && (dir.exists() || dir.mkdirs()) && dir.canWrite()) {
                return f.getAbsolutePath();
            }
        }
        return "";
    }

    /* ------------------------------------------------------------------
       读
       ------------------------------------------------------------------ */
    /** 提取配置的保存时间：优先 JSON 里的 _savedAt，缺失时用文件 lastModified */
    private long savedAtOf(String json, long fallback) {
        try {
            JSONObject o = new JSONObject(json);
            long ts = o.optLong("_savedAt", 0);
            return ts > 0 ? ts : fallback;
        } catch (Throwable t) {
            return -1; // 不是有效 JSON 对象，跳过
        }
    }

    public String load() {
        long best = -1;
        String bestJson = null;

        File[] list = candidates();
        for (File f : list) {
            if (f == null || !f.exists()) continue;
            try {
                String s = readAll(f);
                if (s == null || s.length() < 2) continue;
                long ts = savedAtOf(s, f.lastModified());
                if (ts > best) {
                    best = ts;
                    bestJson = s;
                }
            } catch (Throwable ignored) { }
        }

        // SharedPreferences 也纳入比较（不能无条件回退，否则旧 prefs 会盖掉新文件或反之漏掉 prefs 里的新数据）
        try {
            String ps = prefs.getString(KEY_STATE, "");
            if (ps != null && ps.length() >= 2) {
                long ts = savedAtOf(ps, 0);
                if (ts > best) {
                    best = ts;
                    bestJson = ps;
                }
            }
        } catch (Throwable ignored) { }

        return bestJson != null ? bestJson : "";
    }

    /** All readable legacy copies, with labels independent of the device's filesystem paths. */
    public String legacyCopies() throws JSONException {
        JSONArray copies = new JSONArray();
        File[] files = candidates();
        String[] ids = {"shared-root", "documents", "app-external", "app-private"};
        for (int i = 0; i < files.length; i++) {
            File file = files[i];
            if (file == null || !file.isFile()) continue;
            try {
                addLegacyCopy(copies, ids[i], readAll(file), file.lastModified());
            } catch (Exception ignored) { /* parse and read failures do not shadow usable copies */ }
        }
        addLegacyCopy(copies, "preferences", prefs.getString(KEY_STATE, ""), 0);
        return copies.toString();
    }

    private static void addLegacyCopy(JSONArray copies, String id, String raw, long timestamp) throws JSONException {
        JSONObject state;
        try { state = new JSONObject(raw); }
        catch (JSONException invalidDocument) { return; }
        long savedAt = state.optLong("_savedAt", 0);
        copies.put(new JSONObject().put("id", id).put("savedAt", savedAt > 0 ? savedAt : timestamp).put("state", state));
    }

    /* ------------------------------------------------------------------
       写
       ------------------------------------------------------------------ */
    public boolean save(String json) {
        if (json == null || json.length() < 2) return false;

        // 保证带有 _savedAt，便于下次 load 判断哪一份最新
        String outJson = json;
        try {
            JSONObject o = new JSONObject(json);
            if (!o.has("_savedAt") || o.optLong("_savedAt", 0) <= 0) {
                o.put("_savedAt", System.currentTimeMillis());
            }
            outJson = o.toString();
        } catch (Throwable ignored) { }

        boolean wrote = false;
        File[] list = candidates();
        for (File f : list) {
            if (f == null) continue;
            File dir = f.getParentFile();
            try {
                if (dir == null) continue;
                if (!dir.exists() && !dir.mkdirs()) continue;
                if (!dir.canWrite()) continue;
                writeAll(f, outJson);
                wrote = true;            // 所有可写路径都写，不再写完第一个就 break
            } catch (Throwable ignored) { }
        }

        // 同步写一份 SharedPreferences，双保险
        try {
            prefs.edit().putString(KEY_STATE, outJson).apply();
        } catch (Throwable ignored) { }

        return wrote;
    }

    public void clear() {
        File[] list = candidates();
        for (File f : list) {
            try {
                if (f != null && f.exists()) f.delete();
            } catch (Throwable ignored) { }
        }
        try {
            prefs.edit().remove(KEY_STATE).apply();
        } catch (Throwable ignored) { }
    }

    /* ------------------------------------------------------------------
       开屏媒体：也存在 BMFreeMusic 目录里
       ------------------------------------------------------------------ */
    /** 媒体目录（优先「手机存储/BMFreeMusic」，否则回退） */
    public File mediaDir() {
        File[] list = candidates();
        for (File f : list) {
            if (f == null) continue;
            File dir = f.getParentFile();
            if (dir != null && (dir.exists() || dir.mkdirs()) && dir.canWrite()) return dir;
        }
        File files = ctx.getFilesDir();
        File dir = new File(files, DIR_NAME);
        if (!dir.exists()) dir.mkdirs();
        return dir;
    }

    /** 找一个可读的媒体文件 */
    public File mediaFile(String name) {
        if (name == null || name.isEmpty()) return null;
        if (name.contains("/") || name.contains("\\") || name.contains("..")) return null;
        File f = new File(mediaDir(), name);
        return (f.exists() && f.isFile()) ? f : null;
    }

    /** 保存一个媒体文件（开屏图/视频），返回文件名 */
    public String saveMedia(String filename, String mime, byte[] data) {
        if (data == null || data.length == 0) return null;
        String ext = guessExt(filename, mime);
        String safe = "splash_" + System.currentTimeMillis() + ext;
        try {
            File out = new File(mediaDir(), safe);
            FileOutputStream fos = new FileOutputStream(out);
            try {
                fos.write(data);
                fos.flush();
            } finally {
                try { fos.close(); } catch (Throwable ignored) { }
            }
            return safe;
        } catch (Throwable t) {
            return null;
        }
    }

    private String guessExt(String filename, String mime) {
        if (filename != null && filename.lastIndexOf('.') > 0) {
            String e = filename.substring(filename.lastIndexOf('.')).toLowerCase();
            if (e.length() <= 5 && e.matches("\\.[a-z0-9]+")) return e;
        }
        if (mime != null) {
            if (mime.contains("mp4")) return ".mp4";
            if (mime.contains("webm")) return ".webm";
            if (mime.contains("png")) return ".png";
            if (mime.contains("jpeg") || mime.contains("jpg")) return ".jpg";
            if (mime.contains("gif")) return ".gif";
        }
        return ".jpg";
    }

    /* ------------------------------------------------------------------
       工具
       ------------------------------------------------------------------ */
    private String readAll(File f) {
        FileInputStream in = null;
        try {
            in = new FileInputStream(f);
            java.io.ByteArrayOutputStream bos = new java.io.ByteArrayOutputStream();
            byte[] buf = new byte[8192];
            int n;
            while ((n = in.read(buf)) > 0) bos.write(buf, 0, n);
            return new String(bos.toByteArray(), Charset.forName("UTF-8"));
        } catch (Throwable t) {
            return null;
        } finally {
            try { if (in != null) in.close(); } catch (Throwable ignored) { }
        }
    }

    private void writeAll(File f, String json) throws Exception {
        FileOutputStream out = null;
        try {
            out = new FileOutputStream(f);
            out.write(json.getBytes(Charset.forName("UTF-8")));
            out.flush();
            out.getFD().sync();
        } finally {
            try { if (out != null) out.close(); } catch (Throwable ignored) { }
        }
    }
}
