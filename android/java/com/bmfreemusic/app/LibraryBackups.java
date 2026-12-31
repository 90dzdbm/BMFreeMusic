package com.bmfreemusic.app;

import android.content.Context;
import android.system.Os;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.Arrays;
import java.util.Date;
import java.util.Locale;
import java.util.UUID;

/** Private, validated backup files. A failed backup never rotates existing files. */
final class LibraryBackups {
    private static final int BACKUP_SCHEMA = 1;
    private static final int DAILY_LIMIT = 7;
    private static final int PROTECTION_LIMIT = 5;
    private static final int MAX_BYTES = 32 * 1024 * 1024;
    private final File directory;
    private final LibraryDatabase library;
    private final String appVersion;

    LibraryBackups(Context context, LibraryDatabase library) {
        directory = new File(context.getFilesDir(), "library-backups");
        this.library = library;
        appVersion = installedVersion(context);
    }

    private static String installedVersion(Context context) {
        try { return context.getPackageManager().getPackageInfo(context.getPackageName(), 0).versionName; }
        catch (Exception failure) { return ""; }
    }

    synchronized String create(String reason) throws Exception {
        long now = System.currentTimeMillis();
        String daily = "daily-" + new SimpleDateFormat("yyyy-MM-dd", Locale.ROOT).format(new Date(now)) + ".json";
        if (!"daily".equals(reason) && !"manual".equals(reason) && !"restore".equals(reason)) {
            throw new IOException("Unknown backup reason");
        }
        String id = "daily".equals(reason) ? daily
                : reason + "-" + now + "-" + UUID.randomUUID() + ".json";
        File target = new File(directory, id);
        if ("daily".equals(reason)) {
            JSONObject previous = readRaw(target);
            if (previous != null && previous.has("backupSchemaVersion")
                    && previous.optInt("backupSchemaVersion") != BACKUP_SCHEMA) {
                throw new IOException("当天的备份使用了当前应用不支持的格式。");
            }
            if (validDocument(previous)) return id;
        }
        JSONObject current = new JSONObject(library.read()).optJSONObject("state");
        if (current == null) throw new IOException("Library is not initialized");
        JSONObject clean = (JSONObject) LibraryDatabase.withoutCredentials(current);
        JSONObject document = new JSONObject().put("backupSchemaVersion", BACKUP_SCHEMA)
                .put("appVersion", appVersion).put("createdAt", now).put("state", clean);
        byte[] data = document.toString().getBytes(StandardCharsets.UTF_8);
        if (data.length > MAX_BYTES) throw new IOException("Backup exceeds size limit");
        if (!directory.isDirectory() && !directory.mkdirs()) throw new IOException("Backup directory unavailable");

        File staging = File.createTempFile("backup-", ".tmp", directory);
        try {
            try (FileOutputStream output = new FileOutputStream(staging)) {
                output.write(data);
                output.getFD().sync();
            }
            JSONObject verified = readDocument(staging);
            if (verified == null || !verified.toString().equals(document.toString())) {
                throw new IOException("Backup verification failed");
            }
            Os.rename(staging.getAbsolutePath(), target.getAbsolutePath());
        } finally {
            if (staging.exists()) staging.delete();
        }
        if ("daily".equals(reason)) rotate("daily-", DAILY_LIMIT);
        if ("restore".equals(reason)) rotate("restore-", PROTECTION_LIMIT);
        return id;
    }

    private File[] files(String prefix) {
        File[] files = directory.listFiles((dir, name) -> name.startsWith(prefix) && validId(name));
        if (files == null) return new File[0];
        Arrays.sort(files, (a, b) -> b.getName().compareTo(a.getName()));
        return files;
    }

    private void rotate(String prefix, int limit) {
        int good = 0;
        for (File candidate : files(prefix)) {
            if (readDocument(candidate) != null && ++good > limit) candidate.delete();
        }
    }

    synchronized String list() throws JSONException {
        JSONArray rows = new JSONArray();
        File[] candidates = files("");
        Arrays.sort(candidates, (a, b) -> Long.compare(b.lastModified(), a.lastModified()));
        for (File file : candidates) {
            JSONObject document = readDocument(file);
            if (document == null) continue;
            rows.put(new JSONObject().put("id", file.getName()).put("createdAt", document.getLong("createdAt"))
                    .put("version", document.optString("appVersion")).put("size", file.length())
                    .put("kind", file.getName().substring(0, file.getName().indexOf('-'))));
        }
        return rows.toString();
    }

    synchronized String read(String id) {
        if (!validId(id)) return "";
        JSONObject document = readDocument(new File(directory, id));
        return document == null ? "" : document.toString();
    }

    private static boolean validId(String id) {
        return id != null && id.matches("(?:daily-[0-9]{4}-[0-9]{2}-[0-9]{2}|(?:manual|restore)-[0-9]+-[a-f0-9-]{36})\\.json");
    }

    private JSONObject readDocument(File file) {
        JSONObject document = readRaw(file);
        return validDocument(document) ? document : null;
    }

    private boolean validDocument(JSONObject document) {
        return document != null && document.optInt("backupSchemaVersion") == BACKUP_SCHEMA
                && document.optLong("createdAt") > 0 && document.optJSONObject("state") != null;
    }

    private JSONObject readRaw(File file) {
        if (!file.isFile() || file.length() <= 0 || file.length() > MAX_BYTES) return null;
        try (FileInputStream input = new FileInputStream(file);
             ByteArrayOutputStream data = new ByteArrayOutputStream()) {
            byte[] chunk = new byte[8192];
            for (int read; (read = input.read(chunk)) != -1; ) {
                if (data.size() + read > MAX_BYTES) return null;
                data.write(chunk, 0, read);
            }
            return new JSONObject(data.toString("UTF-8"));
        } catch (Exception failure) {
            return null;
        }
    }
}
