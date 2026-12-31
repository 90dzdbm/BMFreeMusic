package com.bmfreemusic.app;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.cert.CertificateException;
import java.security.cert.X509Certificate;

import javax.net.ssl.HttpsURLConnection;
import javax.net.ssl.SSLContext;
import javax.net.ssl.TrustManager;
import javax.net.ssl.X509TrustManager;

final class RemoteClient {
    private static boolean privateAddress(String host) {
        if (!host.matches("[0-9]{1,3}(\\.[0-9]{1,3}){3}")) return false;
        String[] parts = host.split("\\.");
        for (String part : parts) {
            if (Integer.parseInt(part) > 255 || !Integer.toString(Integer.parseInt(part)).equals(part)) return false;
        }
        int first = Integer.parseInt(parts[0]);
        int second = Integer.parseInt(parts[1]);
        return first == 10 || (first == 192 && second == 168)
                || (first == 172 && second >= 16 && second <= 31);
    }

    static String request(String raw) throws Exception {
        return request(raw, null, null);
    }

    interface UploadProgress { void sent(long bytes); }

    static String request(String raw, InputStream upload, UploadProgress progress) throws Exception {
        JSONObject input = new JSONObject(raw);
        String host = input.getString("host");
        int port = input.getInt("port");
        String fingerprint = input.getString("fingerprint").replace(":", "");
        if (!privateAddress(host) || port < 1 || port > 65535 || !fingerprint.matches("[a-fA-F0-9]{64}")) {
            throw new IOException("INVALID_REMOTE");
        }
        byte[] expected = new byte[32];
        for (int i = 0; i < expected.length; i++) {
            expected[i] = (byte) Integer.parseInt(fingerprint.substring(i * 2, i * 2 + 2), 16);
        }
        String route;
        boolean readOnly = false;
        switch (input.getString("action")) {
            case "claim": route = "/pair/claim"; break;
            case "finish": route = "/pair/finish"; break;
            case "snapshot":
                route = "/playback?offset=" + Math.max(0, input.optInt("offset", 0));
                readOnly = true;
                break;
            case "command": route = "/playback/command"; break;
            case "handoff-offer": route = "/handoff/offer"; break;
            case "handoff-ready": route = "/handoff/ready"; break;
            case "handoff-finish": route = "/handoff/finish"; break;
            case "handoff-cancel": route = "/handoff/cancel"; break;
            case "handoff-push": route = "/handoff/push"; break;
            case "handoff-status": route = "/handoff/status"; break;
            case "handoff-commit": route = "/handoff/commit"; break;
            case "handoff-withdraw": route = "/handoff/withdraw"; break;
            case "file-offer": route = "/files/offer"; break;
            case "file-status": route = "/files/status"; break;
            case "file-cancel": route = "/files/cancel"; break;
            case "file-upload":
                String id = input.getJSONObject("payload").getString("id");
                if (upload == null || !id.matches("[a-zA-Z0-9_-]{1,80}")) throw new IOException("INVALID_UPLOAD");
                route = "/files/upload/" + id;
                break;
            default: throw new IOException("INVALID_REMOTE_ACTION");
        }

        SSLContext tls = SSLContext.getInstance("TLS");
        tls.init(null, new TrustManager[] { new X509TrustManager() {
            @Override public X509Certificate[] getAcceptedIssuers() { return new X509Certificate[0]; }
            @Override public void checkClientTrusted(X509Certificate[] chain, String auth)
                    throws CertificateException { throw new CertificateException("Unexpected client certificate"); }
            @Override public void checkServerTrusted(X509Certificate[] chain, String auth)
                    throws CertificateException {
                if (chain == null || chain.length == 0) throw new CertificateException("Missing certificate");
                chain[0].checkValidity();
                try {
                    byte[] digest = MessageDigest.getInstance("SHA-256").digest(chain[0].getEncoded());
                    if (!MessageDigest.isEqual(expected, digest)) throw new CertificateException("Device identity changed");
                } catch (java.security.GeneralSecurityException error) {
                    throw new CertificateException(error);
                }
            }
        } }, null);
        HttpsURLConnection connection = (HttpsURLConnection) new URL(
                "https", host, port, route).openConnection(java.net.Proxy.NO_PROXY);
        connection.setSSLSocketFactory(tls.getSocketFactory());
        connection.setInstanceFollowRedirects(false);
        connection.setConnectTimeout(5000);
        connection.setReadTimeout(5000);
        connection.setUseCaches(false);
        String token = input.optString("token", "");
        if (!token.isEmpty()) {
            if (!token.matches("[A-Za-z0-9_-]{43}")) throw new IOException("INVALID_REMOTE_TOKEN");
            connection.setRequestProperty("Authorization", "Bearer " + token);
        }
        try {
            if (upload != null) {
                long size = input.getJSONObject("payload").getLong("bytes");
                if (size < 1 || size > 1024L * 1024 * 1024) throw new IOException("INVALID_UPLOAD_SIZE");
                connection.setRequestMethod("PUT");
                connection.setRequestProperty("Content-Type", "application/octet-stream");
                connection.setDoOutput(true);
                connection.setFixedLengthStreamingMode(size);
                try (OutputStream output = connection.getOutputStream()) {
                    byte[] buffer = new byte[64 * 1024];
                    long sent = 0;
                    long reportedAt = 0;
                    int count;
                    while ((count = upload.read(buffer)) != -1) {
                        if (Thread.currentThread().isInterrupted()) throw new IOException("UPLOAD_CANCELLED");
                        output.write(buffer, 0, count);
                        sent += count;
                        long now = android.os.SystemClock.elapsedRealtime();
                        if (now - reportedAt >= 200 || sent == size) {
                            progress.sent(sent);
                            reportedAt = now;
                        }
                    }
                }
            } else if (!readOnly) {
                JSONObject payload = input.getJSONObject("payload");
                byte[] bytes = payload.toString().getBytes(StandardCharsets.UTF_8);
                if (bytes.length > 8192) throw new IOException("REMOTE_REQUEST_TOO_LARGE");
                connection.setRequestMethod("POST");
                connection.setRequestProperty("Content-Type", "application/json");
                connection.setDoOutput(true);
                connection.setFixedLengthStreamingMode(bytes.length);
                try (OutputStream output = connection.getOutputStream()) { output.write(bytes); }
            }
            int status = connection.getResponseCode();
            InputStream body = status == 200 ? connection.getInputStream() : connection.getErrorStream();
            ByteArrayOutputStream result = new ByteArrayOutputStream();
            if (body != null) {
                try (InputStream stream = body) {
                    byte[] buffer = new byte[4096];
                    int count;
                    while ((count = stream.read(buffer)) != -1) {
                        if (result.size() + count > 128 * 1024) throw new IOException("REMOTE_RESPONSE_TOO_LARGE");
                        result.write(buffer, 0, count);
                    }
                }
            }
            JSONObject data = new JSONObject(new String(result.toByteArray(), StandardCharsets.UTF_8));
            return new JSONObject().put("status", status).put("data", data).toString();
        } finally {
            connection.disconnect();
        }
    }
}
