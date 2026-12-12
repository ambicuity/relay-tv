package com.relaytv.mobile;

import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.system.Os;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileOutputStream;
import java.io.FileInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import org.json.JSONObject;

/** Stores the entire account/catalog as one authenticated, atomic ciphertext. */
@CapacitorPlugin(name = "RelayStore")
public class RelayStorePlugin extends Plugin {
    private static final String ALIAS = "com.relaytv.mobile.provider.v1";
    // Process-wide ordering also covers old/new bridge instances during Activity recreation.
    private static final ExecutorService operations = Executors.newSingleThreadExecutor();

    private File file() {
        return new File(getContext().getNoBackupFilesDir(), "provider.v1.enc");
    }

    private File sidecar(File target, String suffix) {
        return new File(target.getPath() + suffix);
    }

    private boolean hasStoredFile(File target) {
        return target.exists() || sidecar(target, ".bak").exists();
    }

    private void recoverLegacyBackup(File target) throws Exception {
        File backup = sidecar(target, ".bak");
        // An earlier AtomicFile version may have left its last committed account here.
        if (backup.exists()) Os.rename(backup.getPath(), target.getPath());
    }

    private void deleteIfPresent(File target) throws IOException {
        if (target.exists() && !target.delete()) throw new IOException("Delete failed");
    }

    private SecretKey key(boolean create) throws Exception {
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        if (store.containsAlias(ALIAS)) return (SecretKey) store.getKey(ALIAS, null);
        if (!create) throw new IllegalStateException("Storage key unavailable");
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        generator.init(new KeyGenParameterSpec.Builder(ALIAS,
            KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).setKeySize(256).build());
        return generator.generateKey();
    }

    @PluginMethod public void read(PluginCall call) {
        operations.execute(() -> {
            try {
                File target = file();
                recoverLegacyBackup(target);
                byte[] data;
                try (FileInputStream input = new FileInputStream(target);
                     ByteArrayOutputStream bytes = new ByteArrayOutputStream()) {
                    byte[] buffer = new byte[16384];
                    int count;
                    while ((count = input.read(buffer)) != -1) bytes.write(buffer, 0, count);
                    data = bytes.toByteArray();
                }
                catch (java.io.FileNotFoundException absent) {
                    if (target.exists()) throw absent;
                    call.resolve(new JSObject().put("value", JSONObject.NULL));
                    return;
                }
                if (data.length < 29 || data[0] != 1) throw new IllegalStateException("Invalid storage envelope");
                byte[] iv = java.util.Arrays.copyOfRange(data, 1, 13);
                Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
                cipher.init(Cipher.DECRYPT_MODE, key(false), new GCMParameterSpec(128, iv));
                String value = new String(cipher.doFinal(data, 13, data.length - 13), StandardCharsets.UTF_8);
                call.resolve(new JSObject().put("value", value));
            } catch (Exception error) { call.reject("Encrypted account read failed", "STORE_READ_FAILED"); }
        });
    }

    @PluginMethod public void write(PluginCall call) {
        String value = call.getString("value");
        if (value == null) { call.reject("value must be a string", "STORE_INVALID_VALUE"); return; }
        operations.execute(() -> {
            File target = file();
            File staging = sidecar(target, ".new");
            try {
                recoverLegacyBackup(target);
                Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
                // Never replace a missing key while an old encrypted account exists.
                cipher.init(Cipher.ENCRYPT_MODE, key(!hasStoredFile(target)));
                byte[] encrypted = cipher.doFinal(value.getBytes(StandardCharsets.UTF_8));
                byte[] envelope = ByteBuffer.allocate(1 + cipher.getIV().length + encrypted.length)
                    .put((byte) 1).put(cipher.getIV()).put(encrypted).array();
                // Unlike AtomicFile.finishWrite, each write/sync/close/rename failure throws.
                try (FileOutputStream output = new FileOutputStream(staging)) {
                    output.write(envelope);
                    output.getFD().sync();
                }
                // Same-filesystem POSIX rename atomically replaces only after successful sync/close.
                Os.rename(staging.getPath(), target.getPath());
                call.resolve();
            } catch (Exception error) {
                try { deleteIfPresent(staging); } catch (IOException ignored) { /* ciphertext only */ }
                call.reject("Encrypted account write failed", "STORE_WRITE_FAILED");
            }
        });
    }

    // ---- named secret slots (integration keys, Trakt tokens) ---------------------------------------
    // A separate Keystore key and one file per slot: the account above is never touched, and clearing a
    // slot deletes only its file.
    private static final String SECRETS_ALIAS = "com.relaytv.mobile.secrets.v1";
    private static final java.util.regex.Pattern SLOT = java.util.regex.Pattern.compile("^[a-z][a-z0-9-]{0,31}$");
    private static final int MAX_SLOT_VALUE = 64 * 1024;

    private File slotFile(String slot) { return new File(getContext().getNoBackupFilesDir(), "secret-" + slot + ".v1.enc"); }

    private SecretKey secretsKey() throws Exception {
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        if (store.containsAlias(SECRETS_ALIAS)) return (SecretKey) store.getKey(SECRETS_ALIAS, null);
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        generator.init(new KeyGenParameterSpec.Builder(SECRETS_ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).setKeySize(256).build());
        return generator.generateKey();
    }

    @PluginMethod public void readSlot(PluginCall call) {
        String slot = call.getString("slot", "");
        if (!SLOT.matcher(slot).matches()) { call.reject("Unknown secret slot", "STORE_INVALID_SLOT"); return; }
        operations.execute(() -> {
            try {
                File target = slotFile(slot);
                if (!target.exists()) { call.resolve(new JSObject().put("value", JSONObject.NULL)); return; }
                byte[] data = java.nio.file.Files.readAllBytes(target.toPath());
                if (data.length < 29 || data[0] != 1) throw new IllegalStateException("Invalid storage envelope");
                Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
                cipher.init(Cipher.DECRYPT_MODE, secretsKey(), new GCMParameterSpec(128, java.util.Arrays.copyOfRange(data, 1, 13)));
                call.resolve(new JSObject().put("value", new String(cipher.doFinal(data, 13, data.length - 13), StandardCharsets.UTF_8)));
            } catch (Exception error) { call.reject("Secret read failed", "STORE_READ_FAILED"); }
        });
    }

    @PluginMethod public void writeSlot(PluginCall call) {
        String slot = call.getString("slot", "");
        String value = call.getString("value");
        if (!SLOT.matcher(slot).matches()) { call.reject("Unknown secret slot", "STORE_INVALID_SLOT"); return; }
        if (value != null && value.length() > MAX_SLOT_VALUE) { call.reject("Value too large", "STORE_INVALID_VALUE"); return; }
        operations.execute(() -> {
            File target = slotFile(slot);
            File staging = sidecar(target, ".new");
            try {
                if (value == null || value.isEmpty()) { deleteIfPresent(target); call.resolve(); return; }
                Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
                cipher.init(Cipher.ENCRYPT_MODE, secretsKey());
                byte[] encrypted = cipher.doFinal(value.getBytes(StandardCharsets.UTF_8));
                byte[] envelope = ByteBuffer.allocate(1 + cipher.getIV().length + encrypted.length).put((byte) 1).put(cipher.getIV()).put(encrypted).array();
                try (FileOutputStream output = new FileOutputStream(staging)) { output.write(envelope); output.getFD().sync(); }
                Os.rename(staging.getPath(), target.getPath());
                call.resolve();
            } catch (Exception error) {
                try { deleteIfPresent(staging); } catch (IOException ignored) { /* ciphertext only */ }
                call.reject("Secret write failed", "STORE_WRITE_FAILED");
            }
        });
    }

    @PluginMethod public void clear(PluginCall call) {
        operations.execute(() -> {
            try {
                File target = file();
                deleteIfPresent(target);
                deleteIfPresent(sidecar(target, ".bak"));
                deleteIfPresent(sidecar(target, ".new"));
                KeyStore store = KeyStore.getInstance("AndroidKeyStore");
                store.load(null);
                store.deleteEntry(ALIAS);
                call.resolve();
            } catch (Exception error) { call.reject("Encrypted account removal failed", "STORE_CLEAR_FAILED"); }
        });
    }
}
