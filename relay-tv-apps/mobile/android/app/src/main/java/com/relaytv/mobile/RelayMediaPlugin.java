package com.relaytv.mobile;

import android.content.Intent;
import android.app.SearchManager;
import android.webkit.WebView;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.WebViewListener;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONObject;

/**
 * System media integration for the web player (shell/native-media.js): what is playing (for
 * picture-in-picture and the background-audio notification), entering PiP, PiP changes, notification
 * play/pause, and voice search (SEARCH intents, the remote's search key) forwarded to the page.
 *
 * Events reach the page as window CustomEvents: relay:pip {active}, relay:media-action {action},
 * relay:voice-search {query, key}.
 */
@CapacitorPlugin(name = "RelayMedia")
public class RelayMediaPlugin extends Plugin {
    static final String GMS_SEARCH_ACTION = "com.google.android.gms.actions.SEARCH_ACTION";
    private static final int MAX_QUERY = 200;
    private static volatile RelayMediaPlugin current;

    private volatile boolean playing;
    private volatile boolean backgroundAudio;
    private volatile String title = "Relay TV";
    private volatile boolean inPip;
    // A search that arrived before the page asked for it (launch intent, or the TV page still loading).
    private boolean webReady;
    private String pendingQuery;
    private boolean pendingKey;

    static RelayMediaPlugin current() { return current; }

    boolean isPlaying() { return playing; }
    boolean backgroundAudio() { return backgroundAudio; }
    String title() { return title; }

    @Override
    public void load() {
        current = this;
        // MainActivity replaces the phone page with the TV page on TV devices: a new page must ask again.
        getBridge().addWebViewListener(new WebViewListener() {
            @Override public void onPageStarted(WebView webView) { synchronized (RelayMediaPlugin.this) { webReady = false; } }
        });
    }

    private MainActivity activity() { return getActivity() instanceof MainActivity ? (MainActivity) getActivity() : null; }

    @PluginMethod
    public void setPlaying(PluginCall call) {
        playing = Boolean.TRUE.equals(call.getBoolean("playing", false));
        backgroundAudio = Boolean.TRUE.equals(call.getBoolean("backgroundAudio", false));
        // active: a video is open in the player (playing or paused); false once the player closes.
        boolean active = Boolean.TRUE.equals(call.getBoolean("active", playing));
        String t = call.getString("title", "Relay TV");
        title = t == null || t.trim().isEmpty() ? "Relay TV" : (t.length() > 120 ? t.substring(0, 120) : t);
        MainActivity a = activity();
        if (a != null) a.runOnUiThread(() -> a.mediaStateChanged(playing, backgroundAudio, title, active));
        call.resolve();
    }

    @PluginMethod
    public void enterPip(PluginCall call) {
        MainActivity a = activity();
        if (a == null) { call.reject("Picture in Picture is not available here."); return; }
        a.runOnUiThread(() -> {
            JSObject r = new JSObject();
            r.put("entered", a.enterPip());
            call.resolve(r);
        });
    }

    @PluginMethod
    public void ready(PluginCall call) {
        MainActivity a = activity();
        JSObject r = new JSObject();
        r.put("pipSupported", a != null && a.pipSupported());
        r.put("inPip", inPip);
        synchronized (this) {
            webReady = true;
            if (pendingQuery != null) { r.put("query", pendingQuery); r.put("searchKey", pendingKey); }
            pendingQuery = null; pendingKey = false;
        }
        call.resolve(r);
    }

    // ---- from the activity / service --------------------------------------------------------------
    void pipChanged(boolean active) {
        inPip = active;
        JSObject d = new JSObject();
        d.put("active", active);
        dispatch("relay:pip", d);
    }

    void mediaAction(String action) {
        JSObject d = new JSObject();
        d.put("action", action);
        dispatch("relay:media-action", d);
    }

    /** A voice/text search for the page; `key` = the remote's search key with no query yet. */
    void deliverSearch(String query, boolean key) {
        String q = query == null ? "" : query.trim();
        if (q.length() > MAX_QUERY) q = q.substring(0, MAX_QUERY);
        synchronized (this) {
            if (!webReady) { pendingQuery = q; pendingKey = key; return; }
        }
        JSObject d = new JSObject();
        d.put("query", q);
        d.put("key", key);
        dispatch("relay:voice-search", d);
    }

    @Override
    protected void handleOnNewIntent(Intent intent) {
        if (intent == null) return;
        String action = intent.getAction();
        if (Intent.ACTION_SEARCH.equals(action) || GMS_SEARCH_ACTION.equals(action)) {
            deliverSearch(intent.getStringExtra(SearchManager.QUERY), false);
        }
    }

    private void dispatch(String name, JSObject detail) {
        if (getBridge() == null) return;
        getBridge().eval("window.dispatchEvent(new CustomEvent(" + JSONObject.quote(name) + ", { detail: " + detail.toString() + " }))", null);
    }

    @Override
    protected void handleOnDestroy() {
        if (current == this) current = null;
    }
}
