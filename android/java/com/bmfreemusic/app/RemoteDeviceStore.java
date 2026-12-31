package com.bmfreemusic.app;

import android.content.Context;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.AtomicFile;

import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.Arrays;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

final class RemoteDeviceStore {
    private static final String ALIAS = "bmfm-remote-device";
    private static final int IV_BYTES = 12;
    private final AtomicFile file;

    RemoteDeviceStore(Context context) {
        file = new AtomicFile(new File(context.getNoBackupFilesDir(), "remote-device.bin"));
    }

    private SecretKey key(boolean create) throws Exception {
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        if (store.containsAlias(ALIAS)) return (SecretKey) store.getKey(ALIAS, null);
        if (!create) throw new IOException("REMOTE_DEVICE_KEY_UNAVAILABLE");
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        generator.init(new KeyGenParameterSpec.Builder(ALIAS,
                KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build());
        return generator.generateKey();
    }

    synchronized String read() throws Exception {
        if (!file.getBaseFile().exists() && !new File(file.getBaseFile().getPath() + ".bak").exists()) return null;
        byte[] bytes = file.readFully();
        if (bytes.length <= IV_BYTES || bytes.length > 8192) throw new IOException("INVALID_REMOTE_DEVICE");
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.DECRYPT_MODE, key(false), new GCMParameterSpec(128, Arrays.copyOf(bytes, IV_BYTES)));
        JSONObject device = new JSONObject(new String(
                cipher.doFinal(bytes, IV_BYTES, bytes.length - IV_BYTES), StandardCharsets.UTF_8));
        if (device.optLong("expiresAt") <= System.currentTimeMillis()) {
            file.delete();
            return null;
        }
        return device.toString();
    }

    synchronized void save(String value) throws Exception {
        if (value == null) {
            file.delete();
            return;
        }
        JSONObject device = new JSONObject(value);
        if (!device.optString("token").matches("[A-Za-z0-9_-]{43}")
                || device.optJSONObject("address") == null
                || device.optLong("expiresAt") <= System.currentTimeMillis()) {
            throw new IOException("INVALID_REMOTE_DEVICE");
        }
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE, key(true));
        byte[] iv = cipher.getIV();
        if (iv.length != IV_BYTES) throw new IOException("INVALID_REMOTE_DEVICE_KEY");
        byte[] ciphertext = cipher.doFinal(value.getBytes(StandardCharsets.UTF_8));
        FileOutputStream output = file.startWrite();
        try {
            output.write(iv);
            output.write(ciphertext);
            file.finishWrite(output);
        } catch (IOException error) {
            file.failWrite(output);
            throw error;
        }
    }
}
