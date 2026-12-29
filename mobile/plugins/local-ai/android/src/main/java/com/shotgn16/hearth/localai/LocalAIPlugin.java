package com.shotgn16.hearth.localai;

import android.app.Activity;
import android.app.ActivityManager;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.provider.OpenableColumns;
import android.view.WindowManager;
import androidx.activity.result.ActivityResult;
import androidx.webkit.JavaScriptReplyProxy;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.RandomAccessFile;
import java.util.Collections;
import java.util.HashSet;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Download, keep and run AI models on this phone. Two kinds of page can use it:
 *
 *  - the app's own pages (mobile/www), through Capacitor: everything below
 *  - the Hearth you connected to, through window.hearthPhone: only run the chosen model, and leave a summary for
 *    asking questions away from home (see remote). It can't download, remove or import models, change settings, or
 *    read the summary back. Android only gives window.hearthPhone to that exact address.
 */
@CapacitorPlugin(name = "LocalAI")
public class LocalAIPlugin extends Plugin {

    private ModelStore store;
    private SharedPreferences prefs;
    private Summary summary;
    private final ExecutorService ai = Executors.newSingleThreadExecutor();      // one model, one request at a time
    private final ExecutorService files = Executors.newSingleThreadExecutor();
    private volatile Engine engine;
    private volatile String loaded = "";
    private volatile String loadedId = "";

    @Override
    public void load() {
        store = new ModelStore(getContext());
        prefs = getContext().getSharedPreferences("hearth_local_ai", Context.MODE_PRIVATE);   // never backed up, see data_extraction_rules.xml
        summary = new Summary(getContext());
        listen();
    }

    // ------------------------------------------------------------ who may use it

    /** Hearth can be at any address, so every web address opens in the app rather than in the phone's browser. */
    @Override
    public Boolean shouldOverrideLoad(Uri url) {
        return "http".equals(url.getScheme()) || "https".equals(url.getScheme()) ? Boolean.FALSE : null;
    }

    /** Runs work only if one of the app's own pages is showing. */
    private void app(PluginCall call, Runnable work) {
        getActivity().runOnUiThread(() -> {
            String url = getBridge().getWebView().getUrl();
            if (url != null && url.startsWith(getBridge().getLocalUrl() + "/")) work.run();
            else call.reject("Only the Hearth app's own screens can do this.");
        });
    }

    /** The Hearth being opened (its address, e.g. http://192.168.1.20:8484) may use window.hearthPhone. */
    @PluginMethod
    public void trust(PluginCall call) {
        app(call, () -> {
            Set<String> origins = new HashSet<>();
            JSArray given = call.getArray("origins", new JSArray());
            for (int i = 0; i < given.length(); i++) {
                String o = given.optString(i);
                if (o.matches("https?://[^/*\\s]+")) origins.add(o);
            }
            prefs.edit().putStringSet("trusted", origins).apply();
            listen();
            call.resolve();
        });
    }

    private void listen() {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) return;   // very old phones: no on-phone AI inside Hearth
        android.webkit.WebView view = getBridge().getWebView();
        WebViewCompat.removeWebMessageListener(view, "hearthPhone");
        Set<String> origins = prefs.getStringSet("trusted", Collections.emptySet());
        if (origins.isEmpty()) return;
        try {
            WebViewCompat.addWebMessageListener(view, "hearthPhone", origins, (v, message, origin, mainFrame, proxy) -> {
                if (mainFrame && message.getData() != null) remote(message.getData(), origin.toString(), proxy);
            });
        } catch (IllegalArgumentException e) {
            prefs.edit().remove("trusted").apply();      // an address Android doesn't understand
        }
    }

    /** One request from Hearth's own page: {id, method, params} -> {id, result} | {id, error}, and {text} while writing. */
    private void remote(String data, String origin, JavaScriptReplyProxy proxy) {
        try {
            JSObject m = new JSObject(data);
            JSObject p = m.getJSObject("params", new JSObject());
            int id = m.getInteger("id", 0);
            Reply reply = new Reply() {
                private void send(JSObject o) {
                    Activity a = getActivity();
                    if (a == null) return;
                    a.runOnUiThread(() -> {
                        try {
                            proxy.postMessage(o.toString());
                        } catch (RuntimeException gone) {
                            // that page has closed
                        }
                    });
                }

                @Override public void done(JSObject result) { send(new JSObject().put("id", id).put("result", result)); }

                @Override public void failed(String why) { send(new JSObject().put("id", id).put("error", why)); }

                @Override public void text(JSObject piece) { send(new JSObject().put("text", piece)); }
            };
            switch (m.getString("method", "")) {
                case "info":
                    files.execute(() -> {
                        JSArray ready = new JSArray();
                        for (JSONObject x : store.list()) {
                            if ("ready".equals(x.optString("state"))) {
                                ready.put(new JSObject().put("id", x.optString("id")).put("name", x.optString("name")).put("size", x.optLong("size")));
                            }
                        }
                        reply.done(about().put("config", config()).put("models", ready));
                    });
                    break;
                case "loadModel": loadModel(p, reply); break;
                case "generate": generate(p, reply); break;
                case "stop": stopNow(); reply.done(new JSObject()); break;
                case "unload": ai.execute(() -> { unloadNow(); reply.done(new JSObject()); }); break;
                case "saveSummary":
                    files.execute(() -> {
                        try {
                            if (!config().optBoolean("summary")) throw new IllegalStateException("Keeping a summary on this phone is switched off.");
                            summary.save(new JSONObject().put("origin", origin).put("name", p.optString("name")).put("at", System.currentTimeMillis()).put("text", p.optString("text")));
                            reply.done(new JSObject());
                        } catch (Exception e) {
                            reply.failed(e.getMessage());
                        }
                    });
                    break;
                case "clearSummary": summary.clear(); reply.done(new JSObject()); break;
                default: reply.failed("This version of the Hearth app can't do that. Please update it.");
            }
        } catch (JSONException e) {
            // not something Hearth sent
        }
    }

    /** Where an answer goes: a Capacitor call, or Hearth's own page. */
    private interface Reply {
        void done(JSObject result);
        void failed(String why);
        void text(JSObject piece);
    }

    private Reply reply(PluginCall call) {
        return new Reply() {
            @Override public void done(JSObject result) { call.resolve(result); }

            @Override public void failed(String why) { call.reject(why); }

            @Override public void text(JSObject piece) { notifyListeners("text", piece); }
        };
    }

    // ------------------------------------------------------------ choices and the summary

    private JSObject config() {
        try {
            return new JSObject(prefs.getString("config", "{}"));
        } catch (JSONException e) {
            return new JSObject();
        }
    }

    @PluginMethod
    public void getConfig(PluginCall call) {
        app(call, () -> call.resolve(config()));
    }

    /** Which model to use and how to run it. Switching the summary off deletes it. */
    @PluginMethod
    public void setConfig(PluginCall call) {
        app(call, () -> {
            prefs.edit().putString("config", call.getData().toString()).apply();
            if (!config().optBoolean("summary")) summary.clear();
            call.resolve();
        });
    }

    @PluginMethod
    public void getSummary(PluginCall call) {
        app(call, () -> files.execute(() -> {
            JSONObject s = summary.read();
            call.resolve(new JSObject().put("summary", s == null ? JSONObject.NULL : s));
        }));
    }

    @PluginMethod
    public void clearSummary(PluginCall call) {
        app(call, () -> {
            summary.clear();
            call.resolve();
        });
    }

    private static boolean is64Bit() {
        return android.os.Process.is64Bit();
    }

    // ------------------------------------------------------------ about this phone

    @PluginMethod
    public void info(PluginCall call) {
        app(call, () -> call.resolve(about().put("free", store.freeSpace()).put("token", !prefs.getString("token", "").isEmpty())));
    }

    private JSObject about() {
        ActivityManager am = (ActivityManager) getContext().getSystemService(Context.ACTIVITY_SERVICE);
        ActivityManager.MemoryInfo mem = new ActivityManager.MemoryInfo();
        am.getMemoryInfo(mem);
        return new JSObject()
            .put("platform", "android")
            .put("memory", Build.VERSION.SDK_INT >= 34 ? mem.advertisedMem : mem.totalMem)
            .put("gguf", is64Bit())
            .put("litertlm", is64Bit() && Build.VERSION.SDK_INT >= 26)
            .put("threads", threads());
    }

    /** The number of fast processor cores: using the slow ones too makes answers slower, not faster. */
    private static int threads() {
        int cores = Runtime.getRuntime().availableProcessors();
        long[] speed = new long[cores];
        long slowest = Long.MAX_VALUE;
        for (int i = 0; i < cores; i++) {
            try (RandomAccessFile f = new RandomAccessFile("/sys/devices/system/cpu/cpu" + i + "/cpufreq/cpuinfo_max_freq", "r")) {
                speed[i] = Long.parseLong(f.readLine().trim());
                slowest = Math.min(slowest, speed[i]);
            } catch (Exception e) {
                return Math.max(2, Math.min(6, cores / 2));
            }
        }
        int fast = 0;
        for (long s : speed) if (s > slowest) fast++;
        return fast == 0 ? Math.max(2, Math.min(6, cores)) : Math.max(2, Math.min(6, fast));
    }

    @PluginMethod
    public void setToken(PluginCall call) {
        app(call, () -> {
            prefs.edit().putString("token", call.getString("token", "").trim()).apply();
            call.resolve();
        });
    }

    // ------------------------------------------------------------ models on this phone

    @PluginMethod
    public void list(PluginCall call) {
        app(call, () -> files.execute(() -> {
            JSArray out = new JSArray();
            for (JSONObject m : store.list()) out.put(m);
            call.resolve(new JSObject().put("models", out).put("free", store.freeSpace()));
        }));
    }

    @PluginMethod
    public void download(PluginCall call) {
        app(call, () -> files.execute(() -> {
            try {
                JSONObject m = new JSONObject(call.getObject("model").toString());
                store.download(m, prefs.getString("token", ""), call.getBoolean("wifiOnly", true));
                call.resolve();
            } catch (Exception e) {
                call.reject(e.getMessage());
            }
        }));
    }

    @PluginMethod
    public void remove(PluginCall call) {
        app(call, () -> {
            Engine e = engine;
            if (e != null && loadedId.equals(call.getString("id"))) e.stop();
            removeNow(call);
        });
    }

    private void removeNow(PluginCall call) {
        String id = call.getString("id");
        ai.execute(() -> {
            try {
                if (loadedId.equals(id)) unloadNow();
                store.remove(id);
                call.resolve();
            } catch (Exception ex) {
                call.reject(ex.getMessage());
            }
        });
    }

    @PluginMethod
    public void importModel(PluginCall call) {
        Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*");
        app(call, () -> startActivityForResult(call, i, "picked"));
    }

    @ActivityCallback
    private void picked(PluginCall call, ActivityResult result) {
        if (call == null) return;
        Uri uri = result.getResultCode() == Activity.RESULT_OK && result.getData() != null ? result.getData().getData() : null;
        if (uri == null) {
            call.resolve(new JSObject().put("cancelled", true));
            return;
        }
        files.execute(() -> {
            try {
                String name = "";
                long size = 0;
                try (Cursor c = getContext().getContentResolver().query(uri, null, null, null, null)) {
                    if (c != null && c.moveToFirst()) {
                        int n = c.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                        int s = c.getColumnIndex(OpenableColumns.SIZE);
                        if (n >= 0) name = c.getString(n);
                        if (s >= 0 && !c.isNull(s)) size = c.getLong(s);
                    }
                }
                String id = name.replaceAll("[^A-Za-z0-9._-]+", "-").replaceAll("^[^A-Za-z0-9]+", "").replaceAll("(?i)\\.gguf$", ".gguf").replaceAll("(?i)\\.litertlm$", ".litertlm");
                store.importFile(uri, id, name.replaceAll("(?i)\\.(gguf|litertlm)$", ""), size);
                call.resolve(new JSObject().put("id", id));
            } catch (Exception e) {
                call.reject(e.getMessage());
            }
        });
    }

    // ------------------------------------------------------------ run a model

    @PluginMethod
    public void loadModel(PluginCall call) {
        app(call, () -> loadModel(call.getData(), reply(call)));
    }

    private void loadModel(JSObject o, Reply reply) {
        ai.execute(() -> {
            String id = o.optString("id");
            int context = Math.max(1024, Math.min(32768, o.optInt("contextSize", 4096)));
            int threads = o.optInt("threads") > 0 ? Math.min(16, o.optInt("threads")) : threads();
            String accelerator = o.optString("accelerator", "auto");
            String key = id + "|" + context + "|" + threads + "|" + accelerator;
            try {
                if (!key.equals(loaded) || engine == null) {
                    unloadNow();
                    if (id.equals(PocketPalEngine.ID)) {
                        engine = new PocketPalEngine(PocketPalEngine.ADDRESS, context);
                    } else if (!store.ready(id)) {
                        throw new IllegalStateException("This model isn't on this device. Open AI models in the Hearth app to download it.");
                    } else if (id.endsWith(".gguf")) {
                        engine = new LlamaEngine(getContext().getApplicationInfo().nativeLibraryDir, store.file(id).getPath(), context, threads);
                    } else {
                        File cache = new File(getContext().getCacheDir(), "litertlm");
                        cache.mkdirs();
                        engine = new LiteRtEngine(store.file(id).getPath(), cache.getPath(), context, threads, accelerator);
                    }
                    loaded = key;
                    loadedId = id;
                }
                JSObject out = new JSObject().put("backend", engine.backend()).put("contextSize", engine.contextSize());
                if (engine instanceof LlamaEngine) {
                    for (String k : new String[] { "template", "bos", "eos", "description" }) out.put(k, ((LlamaEngine) engine).info(k));
                }
                reply.done(out);
            } catch (Exception | LinkageError e) {
                engine = null;
                loaded = "";
                loadedId = "";
                reply.failed(e.getMessage() == null ? "This model couldn't be started." : e.getMessage());
            }
        });
    }

    @PluginMethod
    public void generate(PluginCall call) {
        app(call, () -> generate(call.getData(), reply(call)));
    }

    private void generate(JSObject o, Reply reply) {
        ai.execute(() -> {
            Engine e = engine;
            if (e == null) {
                reply.failed("No model is loaded.");
                return;
            }
            keepAwake(true);
            try {
                Engine.Request r = new Engine.Request();
                r.prompt = o.optString("prompt");
                r.messages = o.optJSONArray("messages") == null ? new JSArray() : o.optJSONArray("messages");
                r.thinking = o.optBoolean("thinking");
                r.maxTokens = o.optInt("maxTokens", 1024);
                r.topK = o.optInt("topK", 40);
                r.topP = (float) o.optDouble("topP", 0.95);
                r.temperature = (float) o.optDouble("temperature", 0.6);
                r.repeatPenalty = (float) o.optDouble("repeatPenalty", 1.1);
                Writer w = new Writer(o.optInt("request"), reply);
                Engine.Answer a = e.generate(r, w);
                w.flush();
                reply.done(new JSObject()
                    .put("text", w.text.toString()).put("thinking", w.thinking.toString()).put("reason", a.reason)
                    .put("tokens", a.tokens).put("promptTokens", a.promptTokens).put("promptMs", a.promptMs).put("writeMs", a.writeMs));
            } catch (Exception | LinkageError ex) {
                reply.failed(ex.getMessage() == null ? "The model stopped unexpectedly." : ex.getMessage());
            } finally {
                keepAwake(false);
            }
        });
    }

    /** Collects the answer and sends it to the screen a few times a second (not per word, which is slow). */
    private final class Writer implements Engine.Listener {

        final StringBuilder text = new StringBuilder();
        final StringBuilder thinking = new StringBuilder();
        private final int request;
        private final Reply reply;
        private int sentText = 0;
        private int sentThinking = 0;
        private long last = 0;

        Writer(int request, Reply reply) {
            this.request = request;
            this.reply = reply;
        }

        @Override
        public synchronized void onText(String s, boolean thought) {
            (thought ? thinking : text).append(s);
            if (System.currentTimeMillis() - last > 150) flush();
        }

        synchronized void flush() {
            last = System.currentTimeMillis();
            reply.text(new JSObject().put("request", request)
                .put("text", text.substring(sentText)).put("thinking", thinking.substring(sentThinking)));
            sentText = text.length();
            sentThinking = thinking.length();
        }
    }

    @PluginMethod
    public void stop(PluginCall call) {
        app(call, () -> {
            stopNow();
            call.resolve();
        });
    }

    private void stopNow() {
        Engine e = engine;
        if (e != null) e.stop();
    }

    @PluginMethod
    public void unload(PluginCall call) {
        app(call, () -> ai.execute(() -> {
            unloadNow();
            call.resolve();
        }));
    }

    private void unloadNow() {
        Engine e = engine;
        engine = null;
        loaded = "";
        loadedId = "";
        if (e != null) e.close();
    }

    private void keepAwake(boolean on) {
        Activity a = getActivity();
        if (a == null) return;
        a.runOnUiThread(() -> {
            if (on) a.getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            else a.getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        });
    }

    @Override
    protected void handleOnDestroy() {
        Engine e = engine;
        if (e != null) e.stop();
        ai.execute(this::unloadNow);
    }
}
