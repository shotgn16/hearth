package com.shotgn16.hearth.localai;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Borrows the model that is loaded in PocketPal, through its "Local API server" setting. Both apps are on this phone,
 * so nothing leaves it and it works offline. (iPhones pause PocketPal in the background, so this is Android only.)
 */
final class PocketPalEngine implements Engine {

    static final String ID = "pocketpal";
    static final String ADDRESS = "http://127.0.0.1:8080/v1";
    private static final String HELP = "PocketPal isn't sharing a model. In PocketPal, load a model, then turn on Settings → Local API server and turn off Auto Offload/Load.";

    private final String address;
    private final int size;
    private final String model;
    private volatile HttpURLConnection current;
    private volatile boolean stopped;

    PocketPalEngine(String address, int contextSize) throws IOException {
        this.address = address;
        this.size = contextSize;
        String name = "";
        try {
            HttpURLConnection c = open("/models", 5000, 10000);
            try (BufferedReader in = reader(c)) {
                StringBuilder s = new StringBuilder();
                for (String l; (l = in.readLine()) != null; ) s.append(l);
                JSONArray data = new JSONObject(s.toString()).optJSONArray("data");
                if (data != null && data.length() > 0) name = data.getJSONObject(0).optString("id");
            } finally {
                c.disconnect();
            }
        } catch (IOException | JSONException e) {
            throw new IOException(HELP);
        }
        if (name.isEmpty()) throw new IOException(HELP);
        model = name;
    }

    private HttpURLConnection open(String path, int connectMs, int readMs) throws IOException {
        HttpURLConnection c = (HttpURLConnection) new URL(address + path).openConnection(java.net.Proxy.NO_PROXY);
        c.setConnectTimeout(connectMs);
        c.setReadTimeout(readMs);
        c.setInstanceFollowRedirects(false);
        return c;
    }

    private static BufferedReader reader(HttpURLConnection c) throws IOException {
        return new BufferedReader(new InputStreamReader(c.getInputStream(), StandardCharsets.UTF_8));
    }

    @Override
    public Answer generate(Request r, Listener listener) throws Exception {
        stopped = false;
        Answer a = new Answer();
        a.reason = "stop";
        long started = System.currentTimeMillis();
        long first = 0;
        HttpURLConnection c = open("/chat/completions", 5000, 10 * 60 * 1000);
        current = c;
        try {
            c.setRequestMethod("POST");
            c.setDoOutput(true);
            c.setRequestProperty("Content-Type", "application/json");
            JSONObject body = new JSONObject().put("model", model).put("messages", r.messages).put("stream", true)
                .put("max_tokens", r.maxTokens).put("temperature", (double) r.temperature).put("top_p", (double) r.topP);
            c.getOutputStream().write(body.toString().getBytes(StandardCharsets.UTF_8));
            if (c.getResponseCode() != 200) throw new IOException("PocketPal answered with an error (" + c.getResponseCode() + "). " + HELP);
            try (BufferedReader in = reader(c)) {
                for (String l; !stopped && (l = in.readLine()) != null; ) {
                    if (!l.startsWith("data:")) continue;
                    String data = l.substring(5).trim();
                    if (data.equals("[DONE]")) break;
                    JSONArray choices = new JSONObject(data).optJSONArray("choices");
                    if (choices == null || choices.length() == 0) continue;
                    JSONObject choice = choices.getJSONObject(0);
                    JSONObject delta = choice.optJSONObject("delta");
                    String text = delta == null || delta.isNull("content") ? "" : delta.optString("content");
                    String thought = delta == null || delta.isNull("reasoning_content") ? "" : delta.optString("reasoning_content");
                    if (!text.isEmpty() || !thought.isEmpty()) {
                        if (first == 0) first = System.currentTimeMillis();
                        a.tokens++;
                        if (!thought.isEmpty()) listener.onText(thought, true);
                        if (!text.isEmpty()) listener.onText(text, false);
                    }
                    if ("length".equals(choice.optString("finish_reason"))) a.reason = "length";
                }
            }
        } catch (IOException e) {
            if (!stopped) throw e;
        } finally {
            current = null;
            c.disconnect();
        }
        if (stopped) a.reason = "cancelled";
        long now = System.currentTimeMillis();
        a.promptMs = (first == 0 ? now : first) - started;
        a.writeMs = first == 0 ? 0 : now - first;
        return a;
    }

    @Override
    public void stop() {
        stopped = true;
        HttpURLConnection c = current;
        if (c != null) new Thread(c::disconnect).start();     // may touch the network, which the main thread mustn't
    }

    @Override
    public void close() {}

    @Override
    public String backend() {
        return "PocketPal";
    }

    @Override
    public int contextSize() {
        return size;
    }
}
