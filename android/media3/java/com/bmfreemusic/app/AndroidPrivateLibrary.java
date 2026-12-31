package com.bmfreemusic.app;

import android.content.Context;
import android.util.AtomicFile;
import org.json.JSONArray;
import org.json.JSONObject;
import okhttp3.Call;
import okhttp3.HttpUrl;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;
import okhttp3.ResponseBody;
import javax.crypto.Cipher;
import javax.crypto.spec.GCMParameterSpec;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.*;
import java.util.concurrent.*;

public final class AndroidPrivateLibrary implements PrivateLibraryBridge {
    private static final String ALIAS = "bmfm-private-library-v1";
    private static final int LIMIT = 8 * 1024 * 1024;
    private final AtomicFile file;
    private final ExecutorService worker = Executors.newFixedThreadPool(4);
    private final Semaphore slots = new Semaphore(16);
    private final OkHttpClient client = new OkHttpClient.Builder().followRedirects(false)
            .followSslRedirects(false).readTimeout(20, TimeUnit.SECONDS).build();
    private final Map<String, Call> calls = new ConcurrentHashMap<>();
    private final Set<String> pending = ConcurrentHashMap.newKeySet();
    private final Set<String> cancelled = ConcurrentHashMap.newKeySet();
    private final Map<String, Grant> grants = new LinkedHashMap<>();

    public AndroidPrivateLibrary(Context context) {
        file = new AtomicFile(new File(context.getNoBackupFilesDir(), "private-libraries.bin"));
    }

    private static String hex(byte[] bytes) {
        StringBuilder result = new StringBuilder();
        for (byte b : bytes) result.append(String.format(Locale.ROOT, "%02x", b & 255));
        return result.toString();
    }

    private static String token() { return UUID.randomUUID().toString().replace("-", ""); }

    private synchronized JSONArray read() throws Exception {
        if (!file.getBaseFile().exists()) return new JSONArray();
        byte[] data = file.readFully();
        if (data.length < 28 || data.length > 512 * 1024) throw new IOException("SECURE_STORAGE");
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.DECRYPT_MODE, AndroidWebDav.key(ALIAS, false),
                new GCMParameterSpec(128, Arrays.copyOf(data, 12)));
        return new JSONArray(new String(cipher.doFinal(data, 12, data.length - 12), StandardCharsets.UTF_8));
    }

    private void write(JSONArray records) throws Exception {
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE, AndroidWebDav.key(ALIAS, true));
        byte[] encrypted = cipher.doFinal(records.toString().getBytes(StandardCharsets.UTF_8));
        byte[] iv = cipher.getIV();
        if (iv.length != 12) throw new IOException("SECURE_STORAGE");
        FileOutputStream stream = file.startWrite();
        try {
            stream.write(iv);
            stream.write(encrypted);
            file.finishWrite(stream);
        } catch (IOException error) {
            file.failWrite(stream);
            throw error;
        }
    }

    private static JSONObject find(JSONArray entries, String id) throws Exception {
        for (int i = 0; i < entries.length(); i++) {
            JSONObject profile = entries.getJSONObject(i);
            if (profile.getString("id").equals(id)) return profile;
        }
        return null;
    }

    private static JSONObject publicProfile(JSONObject profile) throws Exception {
        JSONObject result = new JSONObject();
        for (String key : new String[]{"id", "name", "type", "endpoint", "account"}) {
            if (profile.has(key)) result.put(key, profile.get(key));
        }
        return result;
    }

    private JSONObject requireProfile(String id) throws Exception {
        JSONObject profile = find(read(), id);
        if (profile == null) throw new IOException("MISSING");
        return profile;
    }

    private static HttpUrl endpoint(String raw) throws IOException {
        HttpUrl url = raw.length() <= 2048 ? HttpUrl.parse(raw.trim()) : null;
        if (url == null || !url.isHttps() || !url.username().isEmpty() || !url.password().isEmpty()
                || url.query() != null || url.fragment() != null) throw new IOException("BAD_ENDPOINT");
        return url.encodedPath().endsWith("/") ? url : url.newBuilder().addPathSegment("").build();
    }

    private static String itemId(String id) throws IOException {
        if (!id.matches("[a-zA-Z0-9_.:+@=~-]{1,192}") || id.equals(".") || id.equals("..")) {
            throw new IOException("INVALID_ITEM_ID");
        }
        return id;
    }

    private static void params(HttpUrl.Builder builder, JSONObject input, String fields) throws IOException {
        for (String key : fields.split(" ")) {
            if (key.isEmpty() || input.isNull(key)) continue;
            Object value = input.opt(key);
            if (key.equals("id") || key.equals("parentId") || key.equals("musicFolderId")) itemId(String.valueOf(value));
            if (!(value instanceof String || value instanceof Number || value instanceof Boolean)
                    || String.valueOf(value).length() > 512) throw new IOException("INVALID_REQUEST");
            builder.addQueryParameter(key, String.valueOf(value));
        }
    }

    private Request.Builder request(JSONObject profile, String operation, JSONObject input, String kind) throws Exception {
        HttpUrl base = endpoint(profile.getString("endpoint"));
        String secret = profile.getString("secret");
        String id = kind.equals("metadata") ? "" : itemId(input.optString("id"));
        HttpUrl.Builder url;
        Request.Builder request = new Request.Builder();
        if ("subsonic".equals(profile.getString("type"))) {
            String fields;
            if (kind.equals("audio")) { operation = "stream"; fields = "id"; }
            else if (kind.equals("artwork")) { operation = "getCoverArt"; fields = "id"; }
            else switch (operation) {
                case "ping": case "getMusicFolders": case "getPlaylists": fields = ""; break;
                case "getPlaylist": case "getAlbum": fields = "id"; break;
                case "getAlbumList2": fields = "type offset size musicFolderId"; break;
                case "search3": fields = "query artistCount albumCount songCount songOffset musicFolderId"; break;
                default: throw new IOException("INVALID_REQUEST");
            }
            url = Objects.requireNonNull(base.resolve("rest/" + operation + ".view")).newBuilder();
            params(url, input, fields);
            if (kind.equals("audio")) url.addQueryParameter("format", "raw");
            if (kind.equals("artwork")) url.addQueryParameter("size", "320");
            url.addQueryParameter("v", "1.16.1").addQueryParameter("c", "BMFreeMusic").addQueryParameter("f", "json");
            String account = profile.optString("account");
            if (account.isEmpty()) url.addQueryParameter("apiKey", secret);
            else {
                String salt = token();
                String hash = hex(MessageDigest.getInstance("MD5").digest((secret + salt).getBytes(StandardCharsets.UTF_8)));
                url.addQueryParameter("u", account).addQueryParameter("s", salt).addQueryParameter("t", hash);
            }
        } else {
            if (!secret.matches("[a-zA-Z0-9_.~+/=-]{1,1024}")) throw new IOException("AUTH");
            String resource;
            boolean user = false;
            if (kind.equals("audio")) resource = "Audio/" + android.net.Uri.encode(id) + "/stream";
            else if (kind.equals("artwork")) resource = "Items/" + android.net.Uri.encode(id) + "/Images/Primary";
            else switch (operation) {
                case "currentUser": resource = "Users/Me"; break;
                case "views": resource = "UserViews"; user = true; break;
                case "items": resource = "Items"; user = true; break;
                case "playlistItems": resource = "Playlists/" + android.net.Uri.encode(itemId(input.optString("id"))) + "/Items"; user = true; break;
                default: throw new IOException("INVALID_REQUEST");
            }
            url = Objects.requireNonNull(base.resolve(resource)).newBuilder();
            if (user) url.addQueryParameter("userId", itemId(profile.optString("userId")));
            params(url, input, "includeItemTypes recursive parentId searchTerm startIndex limit");
            if (kind.equals("audio")) url.addQueryParameter("static", "true");
            if (kind.equals("artwork")) url.addQueryParameter("maxWidth", "320");
            request.header("Authorization", "MediaBrowser Client=\"BMFreeMusic\", Device=\"Android\", DeviceId=\""
                    + profile.getString("id") + "\", Version=\"3.0.0\", Token=\"" + secret + "\"");
        }
        return request.url(url.build());
    }

    private JSONObject metadata(String requestId, JSONObject profile, String operation, JSONObject params) throws Exception {
        Call call = client.newCall(request(profile, operation, params, "metadata").header("Accept", "application/json").build());
        call.timeout().timeout(15, TimeUnit.SECONDS);
        calls.put(requestId, call);
        if (cancelled.contains(requestId)) call.cancel();
        try (Response response = call.execute()) {
            int status = response.code();
            if (!response.isSuccessful()) throw new IOException(status == 401 ? "AUTH" : status == 403 ? "FORBIDDEN"
                    : status == 404 ? "MISSING" : "SERVER_ERROR");
            ResponseBody body = response.body();
            if (body == null || body.contentLength() > LIMIT) throw new IOException("INVALID_RESPONSE");
            ByteArrayOutputStream bytes = new ByteArrayOutputStream();
            copy(body.byteStream(), bytes, LIMIT);
            return new JSONObject(new String(bytes.toByteArray(), StandardCharsets.UTF_8));
        } catch (IOException error) {
            if (call.isCanceled()) throw new IOException("CANCELLED");
            if (error.getMessage() != null && error.getMessage().matches("[A-Z_]+")) throw error;
            throw new IOException("NETWORK");
        } finally { calls.remove(requestId, call); }
    }

    private JSONObject connect(String requestId, JSONObject form) throws Exception {
        String type = form.optString("type");
        String secret = form.optString("secret");
        String account = form.optString("account").trim();
        String endpoint = endpoint(form.optString("endpoint")).toString();
        if (!type.equals("subsonic") && !type.equals("jellyfin")) throw new IOException("INVALID_SERVER");
        if (secret.isEmpty() || secret.length() > 4096 || account.length() > 256) throw new IOException("AUTH");
        String formerId = form.optString("id");
        JSONObject former = formerId.isEmpty() ? null : requireProfile(formerId);
        if (former != null && (!type.equals(former.optString("type")) || !endpoint.equals(former.optString("endpoint"))
                || (type.equals("subsonic") && !account.equals(former.optString("account"))))) throw new IOException("WRONG_SERVER");
        String id = former == null ? token() : formerId;
        String name = form.optString("name").trim();
        if (name.isEmpty()) name = endpoint(endpoint).host();
        JSONObject profile = new JSONObject().put("id", id).put("type", type).put("endpoint", endpoint)
                .put("name", name.substring(0, Math.min(100, name.length()))).put("secret", secret).put("account", account);
        JSONObject test = metadata(requestId, profile, type.equals("jellyfin") ? "currentUser" : "ping", new JSONObject());
        if (type.equals("jellyfin")) {
            String user = itemId(test.optString("Id"));
            if (former != null && !user.equals(former.optString("userId"))) throw new IOException("WRONG_SERVER");
            profile.put("userId", user);
        } else {
            JSONObject root = test.optJSONObject("subsonic-response");
            if (root == null || !"ok".equals(root.optString("status"))) throw new IOException("AUTH");
        }
        synchronized (this) {
            if (cancelled.contains(requestId)) throw new IOException("CANCELLED");
            JSONArray records = read();
            if (former != null && find(records, id) == null) throw new IOException("MISSING");
            if (former == null && records.length() >= 24) throw new IOException("TOO_MANY_SERVERS");
            replace(records, id, profile);
        }
        return publicProfile(profile);
    }

    private void replace(JSONArray old, String id, JSONObject profile) throws Exception {
        JSONArray next = new JSONArray();
        for (int i = 0; i < old.length(); i++) {
            JSONObject entry = old.getJSONObject(i);
            if (!id.equals(entry.optString("id"))) next.put(entry);
        }
        if (profile != null) next.put(profile);
        write(next);
        Iterator<Grant> iterator = grants.values().iterator();
        while (iterator.hasNext()) if (iterator.next().server.equals(id)) iterator.remove();
    }

    private Object dispatch(String requestId, String action, JSONArray params) throws Exception {
        if (action.equals("list")) {
            JSONArray records = read();
            JSONArray result = new JSONArray();
            for (int i = 0; i < records.length(); i++) result.put(publicProfile(records.getJSONObject(i)));
            return result;
        }
        if (action.equals("connect")) return connect(requestId, params.getJSONObject(0));
        String id = params.getString(0);
        if (action.equals("metadata")) return metadata(requestId, requireProfile(id), params.getString(1), params.getJSONObject(2));
        synchronized (this) {
            JSONArray records = read();
            if (action.equals("remove")) {
                if (find(records, id) != null) replace(records, id, null);
                return true;
            }
            if (action.equals("resource") && find(records, id) != null) {
                String kind = params.getString(1);
                if (!kind.equals("audio") && !kind.equals("artwork")) throw new IOException("INVALID_REQUEST");
                String token = token() + token();
                grants.put(token, new Grant(id, kind, itemId(params.getString(2))));
                if (grants.size() > 512) grants.remove(grants.keySet().iterator().next());
                return new JSONObject().put("url", "/api/private-media/" + token);
            }
        }
        throw new IOException("MISSING");
    }

    private static String reply(String key, Object value) {
        try { return new JSONObject().put(key, value).toString(); }
        catch (Exception ignored) { return "{\"error\":\"INVALID_RESPONSE\"}"; }
    }

    @Override public void invoke(String id, String action, String args, WebDavBridge.Listener callback) {
        if (id == null || !id.matches("[a-f0-9]{32}") || action == null || args == null || args.length() > 16384) return;
        if (action.equals("cancel")) {
            if (pending.contains(id)) {
                cancelled.add(id);
                Call call = calls.get(id);
                if (call != null) call.cancel();
            }
            return;
        }
        if (!slots.tryAcquire()) { callback.onResult(id, reply("error", "BUSY")); return; }
        if (!pending.add(id)) { slots.release(); return; }
        worker.execute(() -> {
            try {
                if (cancelled.contains(id)) throw new IOException("CANCELLED");
                callback.onResult(id, reply("value", dispatch(id, action, new JSONArray(args))));
            } catch (Exception error) {
                String code = error.getMessage();
                callback.onResult(id, reply("error", code != null && code.matches("[A-Z_]+") ? code : "INVALID_RESPONSE"));
            } finally {
                pending.remove(id);
                cancelled.remove(id);
                slots.release();
            }
        });
    }

    private static final class Grant {
        final String server, kind, id;
        long until = System.currentTimeMillis() + 3600000;
        Grant(String server, String kind, String id) { this.server = server; this.kind = kind; this.id = id; }
    }

    @Override public boolean serve(String token, String method, String range, OutputStream out) throws IOException {
        if (!method.equals("GET") && !method.equals("HEAD")) return false;
        Grant grant;
        synchronized (this) {
            grant = grants.get(token);
            if (grant == null || grant.until < System.currentTimeMillis()) return false;
        }
        Request.Builder request;
        try {
            request = request(requireProfile(grant.server), "", new JSONObject().put("id", grant.id), grant.kind);
        } catch (Exception failure) { return false; }
        if (range != null) {
            if (range.length() > 80 || !range.matches("bytes=(?:\\d+-\\d*|-\\d+)")) return false;
            if (grant.kind.equals("audio")) request.header("Range", range);
        }
        Response response;
        try { response = client.newCall(request.method(method, null).build()).execute(); }
        catch (IOException failed) { return false; }
        try (Response upstream = response) {
            int code = upstream.code();
            if (code != 200 && code != 206) {
                int status = code == 401 || code == 403 || code == 404 || code == 416 ? code : 502;
                out.write(("HTTP/1.1 " + status + " Unavailable\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").getBytes(StandardCharsets.US_ASCII));
                return true;
            }
            String mime = upstream.header("Content-Type", "").split(";", 2)[0].trim().toLowerCase(Locale.ROOT);
            boolean artwork = grant.kind.equals("artwork");
            if (!(artwork ? mime.matches("image/(jpeg|png|webp|gif|avif)")
                    : mime.matches("audio/[a-z0-9.+_-]+|application/octet-stream|video/mp4"))) return false;
            ResponseBody body = upstream.body();
            if (artwork && body != null && body.contentLength() > LIMIT) return false;
            synchronized (this) { grant.until = System.currentTimeMillis() + 3600000; }
            StringBuilder header = new StringBuilder("HTTP/1.1 ").append(code).append(code == 206 ? " Partial Content" : " OK")
                    .append("\r\nContent-Type: ").append(mime).append("\r\nCache-Control: no-store\r\nConnection: close\r\n");
            for (String key : new String[]{"Content-Range", "Accept-Ranges", "Content-Length"}) {
                String value = upstream.header(key);
                if (value != null && value.matches("[a-zA-Z0-9 */-]+")) header.append(key).append(": ").append(value).append("\r\n");
            }
            out.write(header.append("\r\n").toString().getBytes(StandardCharsets.US_ASCII));
            if (!method.equals("HEAD") && body != null) copy(body.byteStream(), out, artwork ? LIMIT : Long.MAX_VALUE);
            return true;
        }
    }

    private static void copy(InputStream in, OutputStream out, long max) throws IOException {
        byte[] bytes = new byte[16384];
        long written = 0;
        int length;
        while ((length = in.read(bytes)) != -1) {
            written += length;
            if (written > max) throw new IOException("INVALID_RESPONSE");
            out.write(bytes, 0, length);
        }
    }
}
