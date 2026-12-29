package com.shotgn16.hearth.vault;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.SystemClock;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import androidx.activity.result.ActivityResult;
import androidx.annotation.NonNull;
import androidx.biometric.BiometricManager;
import androidx.biometric.BiometricPrompt;
import androidx.core.content.ContextCompat;
import androidx.fragment.app.FragmentActivity;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.security.SecureRandom;
import java.util.Arrays;
import java.util.HashMap;
import java.util.Iterator;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Hearth's data on this phone, when Hearth runs here without a server (mobile/www/phone-hearth.js).
 *
 * One random 256-bit key encrypts everything. That key is itself kept only in locked form: once with a key made from
 * your password, and (if you like) once with a key inside the phone's secure hardware that needs your fingerprint,
 * face or screen lock. While Hearth is unlocked the key is in memory; it's dropped when Hearth locks.
 *
 * Only the app's own pages can use this, never the page of a Hearth server the app is connected to.
 */
@CapacitorPlugin(name = "HearthVault")
public class VaultPlugin extends Plugin {

    private static final String QUICK_KEY = "hearth_vault_quick";
    private static final String WRONG = "That password isn't right.";
    private final ExecutorService io = Executors.newSingleThreadExecutor();
    private final ExecutorService web = Executors.newCachedThreadPool();
    private volatile byte[] key;
    private volatile Store store;
    private volatile long lockAfterMs = 5 * 60 * 1000;
    private long left = 0;

    private File dir() {
        return new File(getContext().getNoBackupFilesDir(), "hearth");      // never part of a phone backup
    }

    private File keys() {
        return new File(dir(), "keys");
    }

    private interface Work {
        void run() throws Exception;
    }

    /** Runs work in the background, if one of the app's own pages asked for it. */
    private void app(PluginCall call, ExecutorService where, Work work) {
        getActivity().runOnUiThread(() -> {
            String url = getBridge().getWebView().getUrl();
            if (url == null || !url.startsWith(getBridge().getLocalUrl() + "/")) {
                call.reject("Only the Hearth app's own screens can do this.");
                return;
            }
            where.execute(() -> {
                try {
                    work.run();
                } catch (Exception e) {
                    call.reject(e.getMessage() == null ? "Something went wrong on this phone." : e.getMessage());
                }
            });
        });
    }

    private static String b64(byte[] b) {
        return Base64.encodeToString(b, Base64.NO_WRAP);
    }

    private static byte[] un64(String s) {
        return Base64.decode(s == null ? "" : s, Base64.DEFAULT);
    }

    // ------------------------------------------------------------ locking and unlocking

    private JSONObject readKeys() throws IOException, JSONException {
        return new JSONObject(new String(Store.read(keys()), StandardCharsets.UTF_8));
    }

    private void writeKeys(JSONObject o) throws IOException {
        File tmp = new File(dir(), "keys.new");
        Store.write(tmp, o.toString().getBytes(StandardCharsets.UTF_8));
        if (!tmp.renameTo(keys())) throw new IOException("The phone's storage refused the change.");
    }

    private Store opened() {
        Store s = store;
        if (s == null) throw new IllegalStateException("Hearth is locked.");
        return s;
    }

    private void unlocked(byte[] dataKey) throws IOException {
        store = new Store(new File(dir(), "data"), dataKey);
        key = dataKey;
    }

    private JSObject state() {
        Store s = store;
        JSObject o = new JSObject().put("unlocked", s != null);
        if (s != null) {
            StringBuilder hex = new StringBuilder();
            for (byte b : Store.derive(key, "hearth:app:v1")) hex.append(String.format(java.util.Locale.ROOT, "%02x", b));
            o.put("secret", hex.toString()).put("size", s.size()).put("pieces", s.count());
        }
        return o;
    }

    @PluginMethod
    public void status(PluginCall call) {
        app(call, io, () -> {
            JSObject o = state().put("platform", "android").put("exists", keys().exists()).put("canQuick", canQuick()).put("quick", false);
            if (keys().exists()) {
                JSONObject k = readKeys();
                o.put("quick", k.has("quick")).put("kdf", k.getJSONObject("kdf"));
            }
            call.resolve(o);
        });
    }

    /** A new, empty vault. kek: the key made from the password (32 bytes); kdf: how it was made. */
    @PluginMethod
    public void create(PluginCall call) {
        app(call, io, () -> {
            if (keys().exists()) throw new IllegalStateException("Hearth is already set up on this phone.");
            if (!dir().isDirectory() && !dir().mkdirs()) throw new IOException("The phone's storage isn't available.");
            wipeData();                // leftovers no key can open
            byte[] k = new byte[32];
            new SecureRandom().nextBytes(k);
            unlocked(k);
            writeKeys(new JSONObject().put("v", 1).put("kdf", call.getObject("kdf")).put("password", b64(Store.seal(kek(call), "password", k))));
            call.resolve(state());
        });
    }

    private static byte[] kek(PluginCall call) {
        byte[] b = un64(call.getString("kek"));
        if (b.length != 32) throw new IllegalArgumentException(WRONG);
        return b;
    }

    @PluginMethod
    public void unlock(PluginCall call) {
        app(call, io, () -> {
            byte[] k;
            try {
                k = Store.unseal(kek(call), "password", un64(readKeys().getString("password")));
            } catch (java.security.GeneralSecurityException e) {
                throw new IllegalArgumentException(WRONG);
            }
            unlocked(k);
            call.resolve(state());
        });
    }

    @PluginMethod
    public void changePassword(PluginCall call) {
        app(call, io, () -> {
            opened();
            writeKeys(readKeys().put("kdf", call.getObject("kdf")).put("password", b64(Store.seal(kek(call), "password", key))));
            call.resolve();
        });
    }

    private void lockNow() {
        byte[] k = key;
        key = null;
        store = null;
        if (k != null) Arrays.fill(k, (byte) 0);
    }

    @PluginMethod
    public void lock(PluginCall call) {
        app(call, io, () -> {        // (after any save that is still being written)
            lockNow();
            call.resolve();
        });
    }

    @PluginMethod
    public void setLockAfter(PluginCall call) {
        app(call, io, () -> {
            lockAfterMs = call.getInt("minutes", 5) * 60000L;
            call.resolve();
        });
    }

    @Override
    protected void handleOnStop() {
        left = SystemClock.elapsedRealtime();
    }

    @Override
    protected void handleOnStart() {
        if (left > 0 && store != null && SystemClock.elapsedRealtime() - left >= lockAfterMs) io.execute(this::lockNow);
        left = 0;
    }

    @PluginMethod
    public void destroy(PluginCall call) {
        app(call, io, () -> {
            lockNow();
            keys().delete();           // without this the rest can never be opened again
            wipeData();
            KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
            ks.load(null);
            ks.deleteEntry(QUICK_KEY);
            call.resolve();
        });
    }

    private void wipeData() {
        File[] files = new File(dir(), "data").listFiles();
        if (files != null) for (File f : files) f.delete();
    }

    // ------------------------------------------------------------ fingerprint, face or screen lock

    private static int allowed() {
        // Before Android 11, a key can only be tied to a fingerprint or face, not to the screen lock
        return Build.VERSION.SDK_INT >= 30 ? BiometricManager.Authenticators.BIOMETRIC_STRONG | BiometricManager.Authenticators.DEVICE_CREDENTIAL
            : BiometricManager.Authenticators.BIOMETRIC_STRONG;
    }

    private boolean canQuick() {
        return BiometricManager.from(getContext()).canAuthenticate(allowed()) == BiometricManager.BIOMETRIC_SUCCESS;
    }

    private static SecretKey quickKey(boolean fresh) throws Exception {
        KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
        ks.load(null);
        if (!fresh) return (SecretKey) ks.getKey(QUICK_KEY, null);
        KeyGenParameterSpec.Builder b = new KeyGenParameterSpec.Builder(QUICK_KEY, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).setKeySize(256)
            .setUserAuthenticationRequired(true);
        if (Build.VERSION.SDK_INT >= 30) b.setUserAuthenticationParameters(0, KeyProperties.AUTH_BIOMETRIC_STRONG | KeyProperties.AUTH_DEVICE_CREDENTIAL);
        KeyGenerator g = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        g.init(b.build());
        return g.generateKey();
    }

    private interface Unlocked {
        void with(Cipher c) throws Exception;
    }

    private void prompt(PluginCall call, String title, Cipher cipher, Unlocked then) {
        getActivity().runOnUiThread(() -> {
            BiometricPrompt p = new BiometricPrompt((FragmentActivity) getActivity(), ContextCompat.getMainExecutor(getContext()), new BiometricPrompt.AuthenticationCallback() {
                @Override
                public void onAuthenticationSucceeded(@NonNull BiometricPrompt.AuthenticationResult r) {
                    io.execute(() -> {
                        try {
                            then.with(r.getCryptoObject().getCipher());
                        } catch (Exception e) {
                            call.reject(e.getMessage() == null ? "That didn't work. Use your password." : e.getMessage());
                        }
                    });
                }

                @Override
                public void onAuthenticationError(int code, @NonNull CharSequence text) {
                    boolean chose = code == BiometricPrompt.ERROR_USER_CANCELED || code == BiometricPrompt.ERROR_NEGATIVE_BUTTON || code == BiometricPrompt.ERROR_CANCELED;
                    call.reject(chose ? "cancelled" : text.toString());
                }
            });
            BiometricPrompt.PromptInfo.Builder info = new BiometricPrompt.PromptInfo.Builder().setTitle(title).setAllowedAuthenticators(allowed());
            if (Build.VERSION.SDK_INT < 30) info.setNegativeButtonText("Use password");
            p.authenticate(info.build(), new BiometricPrompt.CryptoObject(cipher));
        });
    }

    @PluginMethod
    public void setQuick(PluginCall call) {
        app(call, io, () -> {
            opened();
            if (!call.getBoolean("on", false)) {
                JSONObject k = readKeys();
                k.remove("quick");
                writeKeys(k);
                KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
                ks.load(null);
                ks.deleteEntry(QUICK_KEY);
                call.resolve();
                return;
            }
            Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
            c.init(Cipher.ENCRYPT_MODE, quickKey(true));
            prompt(call, "Unlock Hearth this way", c, (ok) -> {
                byte[] sealed = ok.doFinal(key);
                writeKeys(readKeys().put("quick", new JSONObject().put("iv", b64(ok.getIV())).put("data", b64(sealed))));
                call.resolve();
            });
        });
    }

    @PluginMethod
    public void unlockQuick(PluginCall call) {
        app(call, io, () -> {
            JSONObject k = readKeys();
            JSONObject quick = k.getJSONObject("quick");
            Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
            try {
                c.init(Cipher.DECRYPT_MODE, quickKey(false), new GCMParameterSpec(128, un64(quick.getString("iv"))));
            } catch (Exception e) {
                // The phone cancels this key when a fingerprint is added or the screen lock is removed. The password still works.
                k.remove("quick");
                writeKeys(k);
                throw new IllegalStateException("Your phone's lock has changed, so use your password this time. You can switch this on again in Settings.");
            }
            prompt(call, "Unlock Hearth", c, (ok) -> {
                unlocked(ok.doFinal(un64(quick.getString("data"))));
                call.resolve(state());
            });
        });
    }

    // ------------------------------------------------------------ the database

    @PluginMethod
    public void read(PluginCall call) {
        app(call, io, () -> call.resolve(new JSObject().put("data", b64(opened().read(call.getInt("i", 0))))));
    }

    @PluginMethod
    public void commit(PluginCall call) {
        app(call, io, () -> {
            Map<Integer, byte[]> changed = new HashMap<>();
            JSArray chunks = call.getArray("chunks", new JSArray());
            for (int i = 0; i < chunks.length(); i++) {
                JSONObject c = chunks.getJSONObject(i);
                changed.put(c.getInt("i"), un64(c.getString("data")));
            }
            opened().commit(call.getInt("size", 0), call.getInt("pieces", 0), changed);
            call.resolve();
        });
    }

    // ------------------------------------------------------------ files and links

    /** Save a file (a backup, a CSV, a receipt) where the person chooses. */
    @PluginMethod
    public void saveFile(PluginCall call) {
        app(call, io, () -> {
            Intent i = new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
                .setType(call.getString("type", "application/octet-stream")).putExtra(Intent.EXTRA_TITLE, call.getString("name", "hearth"));
            left = 0;
            startActivityForResult(call, i, "chosen");
        });
    }

    @ActivityCallback
    private void chosen(PluginCall call, ActivityResult result) {
        if (call == null) return;
        Uri uri = result.getResultCode() == Activity.RESULT_OK && result.getData() != null ? result.getData().getData() : null;
        if (uri == null) {
            call.resolve(new JSObject().put("saved", false));
            return;
        }
        io.execute(() -> {
            try (OutputStream out = getContext().getContentResolver().openOutputStream(uri)) {
                out.write(un64(call.getString("data")));
                call.resolve(new JSObject().put("saved", true));
            } catch (Exception e) {
                call.reject("The file couldn't be saved there.");
            }
        });
    }

    @PluginMethod
    public void openUrl(PluginCall call) {
        app(call, io, () -> {
            Uri u = Uri.parse(call.getString("url", ""));
            if (!"https".equals(u.getScheme()) && !"http".equals(u.getScheme())) throw new IllegalArgumentException("Hearth can only open web pages.");
            try {
                getActivity().startActivity(new Intent(Intent.ACTION_VIEW, u));
                call.resolve();
            } catch (ActivityNotFoundException e) {
                call.reject("There's no browser on this phone.");
            }
        });
    }

    // ------------------------------------------------------------ the internet: bank sync, Outlook, price checks

    @PluginMethod
    public void http(PluginCall call) {
        app(call, web, () -> {
            String method = call.getString("method", "GET");
            byte[] body = call.getString("body") == null ? null : un64(call.getString("body"));
            URL url = new URL(call.getString("url", ""));
            JSObject headers = call.getObject("headers", new JSObject());
            for (int hop = 0; ; hop++) {
                if (!url.getProtocol().equals("https") && !url.getProtocol().equals("http")) throw new IOException("That isn't a web address.");
                HttpURLConnection c = (HttpURLConnection) url.openConnection();
                try {
                    c.setConnectTimeout(20000);
                    c.setReadTimeout(120000);
                    c.setInstanceFollowRedirects(false);
                    c.setRequestMethod(method);
                    for (Iterator<String> it = headers.keys(); it.hasNext(); ) {
                        String h = it.next();
                        c.setRequestProperty(h, headers.getString(h));
                    }
                    if (body != null) {
                        c.setDoOutput(true);
                        c.setFixedLengthStreamingMode(body.length);
                        c.getOutputStream().write(body);
                    }
                    int status = c.getResponseCode();
                    String to = c.getHeaderField("Location");
                    if (status >= 301 && status <= 308 && status != 304 && to != null && call.getBoolean("follow", true)) {
                        if (hop == 5) throw new IOException("Too many redirects.");
                        URL next = new URL(url, to);
                        if (url.getProtocol().equals("https") && !next.getProtocol().equals("https")) throw new IOException("That site moved to an address that isn't secure.");
                        if (!next.getHost().equals(url.getHost())) headers.remove("authorization");      // never hand a sign-in to another site
                        if (status <= 303 && !method.equals("HEAD")) {
                            method = "GET";
                            body = null;
                            headers.remove("content-type");
                        }
                        url = next;
                        continue;
                    }
                    JSObject got = new JSObject();
                    for (Map.Entry<String, List<String>> h : c.getHeaderFields().entrySet()) {
                        if (h.getKey() != null) got.put(h.getKey().toLowerCase(java.util.Locale.ROOT), String.join(", ", h.getValue()));
                    }
                    got.remove("content-encoding");      // already unpacked
                    call.resolve(new JSObject().put("status", status).put("headers", got).put("url", url.toString())
                        .put("body", b64(all(status >= 400 ? c.getErrorStream() : c.getInputStream()))));
                    return;
                } catch (java.net.UnknownHostException e) {
                    throw new IOException("Can't find " + url.getHost() + ". Is this phone online?");
                } finally {
                    c.disconnect();
                }
            }
        });
    }

    private static byte[] all(InputStream in) throws IOException {
        if (in == null) return new byte[0];
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] b = new byte[65536];
        int n;
        while ((n = in.read(b)) > 0) {
            out.write(b, 0, n);
            if (out.size() > 60_000_000) throw new IOException("That answer was too big.");
        }
        return out.toByteArray();
    }
}
