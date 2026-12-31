package com.bmfreemusic.app;

import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.util.LruCache;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.IOException;
import java.io.RandomAccessFile;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.Arrays;
import org.json.JSONArray;

final class CoverCache {
    static final long LIMIT = 64L * 1024 * 1024;
    private static final int MEMORY_LIMIT = 4 * 1024 * 1024;
    private static final long TTL = 24 * 60 * 60 * 1000L;
    private final File directory;
    private final LruCache<String, Entry> memory = new LruCache<String, Entry>(MEMORY_LIMIT) {
        @Override protected int sizeOf(String key, Entry entry) { return entry.bytes.length; }
    };
    private long generation;

    private static final class Entry {
        final byte[] bytes;
        final long expires;

        Entry(byte[] bytes, long expires) {
            this.bytes = bytes;
            this.expires = expires;
        }
    }

    CoverCache(File cacheDirectory) {
        directory = new File(cacheDirectory, "cover-cache-v1");
    }

    static String key(String url, String referer, int size) {
        String identity = new JSONArray().put(url).put(referer).put(size).toString();
        try {
            byte[] hash = MessageDigest.getInstance("SHA-256")
                    .digest(identity.getBytes(StandardCharsets.UTF_8));
            StringBuilder result = new StringBuilder();
            for (byte value : hash) {
                result.append(Character.forDigit((value >>> 4) & 15, 16));
                result.append(Character.forDigit(value & 15, 16));
            }
            return result.append(".webp").toString();
        } catch (NoSuchAlgorithmException error) {
            throw new IllegalStateException(error);
        }
    }

    static byte[] thumbnail(byte[] bytes, int size) {
        BitmapFactory.Options options = new BitmapFactory.Options();
        options.inJustDecodeBounds = true;
        BitmapFactory.decodeByteArray(bytes, 0, bytes.length, options);
        int largest = Math.max(options.outWidth, options.outHeight);
        if (largest <= 0) return null;
        options.inSampleSize = 1;
        while (largest / (options.inSampleSize * 2) >= size) options.inSampleSize *= 2;
        options.inJustDecodeBounds = false;
        Bitmap decoded = BitmapFactory.decodeByteArray(bytes, 0, bytes.length, options);
        if (decoded == null) return null;
        Bitmap scaled = decoded;
        try {
            float ratio = (float) size / Math.max(decoded.getWidth(), decoded.getHeight());
            if (ratio < 1) {
                scaled = Bitmap.createScaledBitmap(decoded,
                        Math.max(1, Math.round(decoded.getWidth() * ratio)),
                        Math.max(1, Math.round(decoded.getHeight() * ratio)), true);
            }
            ByteArrayOutputStream output = new ByteArrayOutputStream();
            return scaled.compress(Bitmap.CompressFormat.WEBP, 88, output) ? output.toByteArray() : null;
        } finally {
            if (scaled != decoded) scaled.recycle();
            decoded.recycle();
        }
    }

    synchronized long generation() { return generation; }

    synchronized byte[] get(String key) {
        long now = System.currentTimeMillis();
        Entry cached = memory.get(key);
        if (cached != null && cached.expires > now) return cached.bytes;
        memory.remove(key);
        File file = new File(directory, key);
        try (RandomAccessFile input = new RandomAccessFile(file, "r")) {
            long expires = input.readLong();
            long length = input.length() - Long.BYTES;
            if (expires <= now || length <= 0 || length > MEMORY_LIMIT) return null;
            byte[] bytes = new byte[(int) length];
            input.readFully(bytes);
            file.setLastModified(now);
            memory.put(key, new Entry(bytes, expires));
            return bytes;
        } catch (IOException ignored) {
            return null;
        }
    }

    synchronized void put(String key, byte[] bytes, long requestGeneration) {
        if (requestGeneration != generation || bytes.length > MEMORY_LIMIT) return;
        long expires = System.currentTimeMillis() + TTL;
        memory.put(key, new Entry(bytes, expires));
        if (!directory.isDirectory() && !directory.mkdirs()) return;
        File temporary = new File(directory, "pending");
        try {
            try (RandomAccessFile output = new RandomAccessFile(temporary, "rw")) {
                output.setLength(0);
                output.writeLong(expires);
                output.write(bytes);
            }
            if (!temporary.renameTo(new File(directory, key))) return;
            File[] files = entries();
            Arrays.sort(files, (left, right) -> Long.compare(right.lastModified(), left.lastModified()));
            long remaining = LIMIT;
            for (File file : files) {
                if (file.length() > remaining) file.delete();
                else remaining -= file.length();
            }
        } catch (IOException ignored) {
            // The memory copy is still available.
        } finally {
            temporary.delete();
        }
    }

    private File[] entries() {
        File[] files = directory.listFiles((parent, name) -> name.matches("[0-9a-f]{64}\\.webp"));
        return files == null ? new File[0] : files;
    }

    synchronized long usage() {
        long bytes = 0;
        for (File file : entries()) bytes += file.length();
        return bytes;
    }

    synchronized long clear() throws IOException {
        generation++;
        memory.evictAll();
        for (File file : entries()) {
            if (!file.delete() && file.exists()) throw new IOException("Could not remove cover cache");
        }
        return usage();
    }
}

