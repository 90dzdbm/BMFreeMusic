package com.bmfreemusic.app;

import android.content.Context;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.AtomicFile;
import android.util.Base64;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.Arrays;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.TimeUnit;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

import okhttp3.Call;
import okhttp3.Callback;
import okhttp3.HttpUrl;
import okhttp3.MediaType;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;
import okhttp3.ResponseBody;

public final class AndroidWebDav implements WebDavBridge {
    private static final String KEY_ALIAS = "bmfm-webdav-v1";
    private static final String DIRECTORY = "BMFreeMusic-sync-v1/";
    private static final int MAX_BYTES = 8 * 1024 * 1024;
    private static final int IV_BYTES = 12;
    private static final Object KEY_LOCK = new Object();
    private static final MediaType JSON = MediaType.get("application/json");

    private final AtomicFile credentialFile;
    private final Listener listener;
    private final Map<String, Call> calls = new ConcurrentHashMap<>();
    private final OkHttpClient client = new OkHttpClient.Builder()
            .followRedirects(false).followSslRedirects(false).retryOnConnectionFailure(false)
            .callTimeout(20, TimeUnit.SECONDS).build();

    public AndroidWebDav(Context context, Listener listener) {
        this.listener = listener;
        credentialFile = new AtomicFile(new File(context.getNoBackupFilesDir(), "sync-credentials.bin"));
    }

    static SecretKey key(String alias, boolean create) throws Exception {
        synchronized (KEY_LOCK) {
            KeyStore store = KeyStore.getInstance("AndroidKeyStore");
            store.load(null);
            if (store.containsAlias(alias)) return (SecretKey) store.getKey(alias, null);
            if (!create) throw new IOException("SECURE_STORAGE");
            KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
            generator.init(new KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                    .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                    .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build());
            return generator.generateKey();
        }
    }

    private JSONObject readConfig() throws Exception {
        if (!credentialFile.getBaseFile().exists()) return null;
        byte[] payload = credentialFile.readFully();
        if (payload.length <= IV_BYTES || payload.length > 32768) throw new IOException("SECURE_STORAGE");
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.DECRYPT_MODE, key(KEY_ALIAS, false), new GCMParameterSpec(128, Arrays.copyOf(payload, IV_BYTES)));
        byte[] decrypted = cipher.doFinal(payload, IV_BYTES, payload.length - IV_BYTES);
        return new JSONObject(new String(decrypted, StandardCharsets.UTF_8));
    }

    private void writeConfig(JSONObject config) throws Exception {
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE, key(KEY_ALIAS, true));
        byte[] iv = cipher.getIV();
        if (iv.length != IV_BYTES) throw new IOException("SECURE_STORAGE");
        byte[] protectedBytes = cipher.doFinal(config.toString().getBytes(StandardCharsets.UTF_8));
        FileOutputStream file = credentialFile.startWrite();
        try {
            file.write(iv);
            file.write(protectedBytes);
            credentialFile.finishWrite(file);
        } catch (IOException error) {
            credentialFile.failWrite(file);
            throw error;
        }
    }

    private static String wrap(String key, Object value) {
        try { return new JSONObject().put(key, value).toString(); }
        catch (JSONException impossible) { return "{\"error\":\"BAD_REQUEST\"}"; }
    }

    private static String status(JSONObject config) throws JSONException {
        return wrap("value", new JSONObject().put("configured", config != null)
                .put("endpoint", config == null ? "" : config.getString("endpoint")));
    }

    @Override public synchronized String status() {
        try { return status(readConfig()); }
        catch (Exception ignored) { return wrap("error", "SECURE_STORAGE"); }
    }

    @Override public synchronized String configure(String payload) {
        if (payload == null || payload.length() > 8192) return wrap("error", "BAD_REQUEST");
        try {
            JSONObject input = new JSONObject(payload);
            String endpoint = input.optString("endpoint");
            String account = input.optString("account");
            String password = input.optString("password");
            HttpUrl url = HttpUrl.parse(endpoint.trim());
            if (url == null || endpoint.length() > 2048 || !url.isHttps() || !url.username().isEmpty() ||
                    !url.password().isEmpty() || url.query() != null || url.fragment() != null) {
                return wrap("error", "BAD_ENDPOINT");
            }
            if (account.trim().isEmpty() || account.length() > 256 || account.matches("(?s).*[:\\x00-\\x1f\\x7f].*") ||
                    password.isEmpty() || password.length() > 4096) return wrap("error", "BAD_CREDENTIALS");
            String address = url.toString();
            if (!address.endsWith("/")) address += "/";
            JSONObject value = new JSONObject().put("endpoint", address).put("account", account).put("password", password);
            writeConfig(value);
            close();
            return status(value);
        } catch (Exception ignored) { return wrap("error", "SECURE_STORAGE"); }
    }

    @Override public synchronized String disconnect() {
        close();
        credentialFile.delete();
        if (credentialFile.getBaseFile().exists()) return wrap("error", "SECURE_STORAGE");
        try { return status(null); }
        catch (JSONException impossible) { return wrap("error", "SECURE_STORAGE"); }
    }

    @Override public synchronized void request(String id, String method, String name, String rawOptions) {
        if (id == null || !id.matches("[a-f0-9]{32}")) return;
        try {
            if (method == null || name == null || rawOptions == null || rawOptions.length() > MAX_BYTES * 2 ||
                    calls.size() >= 8 || calls.containsKey(id) || !allows(method, name)) {
                listener.onResult(id, wrap("error", "BAD_REQUEST"));
                return;
            }
            JSONObject options = new JSONObject(rawOptions);
            JSONObject config = readConfig();
            if (config == null) { listener.onResult(id, wrap("error", "NOT_CONFIGURED")); return; }
            String credentials = config.getString("account") + ":" + config.getString("password");
            String token = Base64.encodeToString(credentials.getBytes(StandardCharsets.UTF_8), Base64.NO_WRAP);
            Request.Builder builder = new Request.Builder().url(config.getString("endpoint") + DIRECTORY + name)
                    .header("Authorization", "Basic " + token)
                    .header("Accept", "application/json").header("Cache-Control", "no-store");
            RequestBody body = null;
            if ("PUT".equals(method)) {
                Object payload = options.opt("body");
                if (!(payload instanceof String) || !condition(builder, options, name)) {
                    listener.onResult(id, wrap("error", "BAD_CONDITION"));
                    return;
                }
                byte[] bytes = ((String) payload).getBytes(StandardCharsets.UTF_8);
                if (bytes.length > MAX_BYTES) { listener.onResult(id, wrap("error", "BAD_REQUEST")); return; }
                body = RequestBody.create(bytes, JSON);
            }
            Call call = client.newCall(builder.method(method, body).build());
            calls.put(id, call);
            call.enqueue(new Callback() {
                @Override public void onFailure(Call failure, IOException error) {
                    reply(id, call, wrap("error", call.isCanceled() ? "CANCELLED" : "NETWORK"));
                }

                @Override public void onResponse(Call completed, Response response) {
                    try (Response closed = response) {
                        String body = "GET".equals(method) && closed.code() == 200 ? readBody(closed.body()) : "";
                        String etag = closed.header("ETag", "");
                        JSONObject value = new JSONObject().put("status", closed.code()).put("body", body)
                                .put("etag", etag != null && etag.length() <= 1024 ? etag : "");
                        reply(id, call, wrap("value", value));
                    } catch (Exception error) {
                        reply(id, call, wrap("error", "RESPONSE_TOO_LARGE".equals(error.getMessage())
                                ? "RESPONSE_TOO_LARGE" : (call.isCanceled() ? "CANCELLED" : "NETWORK")));
                    }
                }
            });
        } catch (Exception ignored) {
            calls.remove(id);
            listener.onResult(id, wrap("error", "SECURE_STORAGE"));
        }
    }

    private static boolean allows(String method, String name) {
        if ("MKCOL".equals(method)) return name.isEmpty();
        if (!name.matches("(?:manifest\\.json|(?:b|probe)-[a-f0-9]{32}\\.json)")) return false;
        return "GET".equals(method) || "PUT".equals(method) || ("DELETE".equals(method) && name.startsWith("probe-"));
    }

    private static boolean condition(Request.Builder builder, JSONObject options, String name) {
        Object ifMatch = options.opt("ifMatch");
        Object ifNoneMatch = options.opt("ifNoneMatch");
        if ("*".equals(ifNoneMatch) && ifMatch == null) {
            builder.header("If-None-Match", "*");
            return true;
        }
        if (("manifest.json".equals(name) || name.startsWith("probe-")) && ifNoneMatch == null && ifMatch instanceof String) {
            String tag = (String) ifMatch;
            if (tag.length() <= 1024 && tag.matches("\"[\\x21\\x23-\\x7e\\x80-\\xff]*\"")) {
                builder.header("If-Match", tag);
                return true;
            }
        }
        return false;
    }

    private static String readBody(ResponseBody body) throws IOException {
        if (body == null) return "";
        if (body.contentLength() > MAX_BYTES) throw new IOException("RESPONSE_TOO_LARGE");
        try (InputStream stream = body.byteStream(); ByteArrayOutputStream bytes = new ByteArrayOutputStream()) {
            byte[] buffer = new byte[8192];
            int count;
            while ((count = stream.read(buffer)) != -1) {
                if (count > MAX_BYTES - bytes.size()) throw new IOException("RESPONSE_TOO_LARGE");
                bytes.write(buffer, 0, count);
            }
            return new String(bytes.toByteArray(), StandardCharsets.UTF_8);
        }
    }

    private void reply(String id, Call call, String result) {
        if (calls.remove(id, call)) listener.onResult(id, result);
    }

    @Override public void cancel(String id) {
        if (id == null) return;
        Call call = calls.get(id);
        if (call != null) call.cancel();
    }

    @Override public void close() {
        for (Call call : calls.values()) call.cancel();
    }
}
