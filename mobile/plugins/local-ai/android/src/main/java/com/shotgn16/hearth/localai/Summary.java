package com.shotgn16.hearth.localai;

import android.content.Context;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.KeyStore;
import java.util.Arrays;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import org.json.JSONObject;

/**
 * The short summary of your money kept for questions away from home (only if you switch it on).
 * Encrypted with a key that never leaves the phone's secure storage, and never part of a phone backup.
 */
final class Summary {

    private static final String KEY = "hearth_summary";
    private final File file;

    Summary(Context context) {
        file = new File(context.getNoBackupFilesDir(), "summary.bin");
    }

    private static SecretKey key() throws Exception {
        KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
        ks.load(null);
        SecretKey k = (SecretKey) ks.getKey(KEY, null);
        if (k != null) return k;
        KeyGenerator g = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        g.init(new KeyGenParameterSpec.Builder(KEY, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).setKeySize(256).build());
        return g.generateKey();
    }

    synchronized void save(JSONObject value) throws Exception {
        Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
        c.init(Cipher.ENCRYPT_MODE, key());
        byte[] sealed = c.doFinal(value.toString().getBytes(StandardCharsets.UTF_8));
        File tmp = new File(file.getPath() + ".tmp");
        try (FileOutputStream out = new FileOutputStream(tmp)) {
            out.write(c.getIV().length);
            out.write(c.getIV());
            out.write(sealed);
        }
        if (!tmp.renameTo(file)) throw new java.io.IOException("The summary couldn't be saved.");
    }

    synchronized JSONObject read() {
        if (!file.exists()) return null;
        try (FileInputStream in = new FileInputStream(file)) {
            byte[] b = new byte[(int) file.length()];
            int off = 0;
            int n;
            while (off < b.length && (n = in.read(b, off, b.length - off)) > 0) off += n;
            int iv = b[0];
            Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
            c.init(Cipher.DECRYPT_MODE, key(), new GCMParameterSpec(128, Arrays.copyOfRange(b, 1, 1 + iv)));
            return new JSONObject(new String(c.doFinal(b, 1 + iv, b.length - 1 - iv), StandardCharsets.UTF_8));
        } catch (GeneralSecurityException e) {
            clear();       // the phone's key was reset: the file can't be opened any more
            return null;
        } catch (Exception e) {
            return null;
        }
    }

    synchronized void clear() {
        file.delete();
    }
}
