package com.relaytv.mobile;

import android.app.Activity;
import android.content.Context;
import android.net.Uri;
import android.view.Display;
import android.view.WindowManager;
import android.webkit.WebView;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.WebViewListener;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.File;
import java.io.IOException;

/**
 * The second video engine (shell/native-video.js) and the screen's refresh rate (shell/frame-rate.js).
 * One video at a time; every call carries the page's id for it, so late calls for a closed one do nothing.
 */
@CapacitorPlugin(name = "RelayVideo")
public class RelayVideoPlugin extends Plugin {
    private static final String DEFAULT_AGENT = "RelayTV/2.0";
    private static final String FILE_PATH = "/_capacitor_file_", CONTENT_PATH = "/_capacitor_content_";

    private NativePlayer player;
    private VideoStage stage;
    private int openId;

    @Override
    public void load() {
        getBridge().addWebViewListener(new WebViewListener() {
            @Override public void onPageStarted(WebView web) { getBridge().executeOnMainThread(() -> { closeNow(); setMode(0); }); } // a new page knows of neither
        });
    }

    @PluginMethod
    public void open(PluginCall call) {
        int id = call.getInt("id", 0);
        String url;
        try { url = playable(call.getString("url", "")); } catch (IOException e) { url = null; }
        if (url == null) { call.reject("This address cannot be played."); return; }
        String address = url, wanted = call.getString("userAgent", "");
        String agent = wanted != null && wanted.matches("[\\x20-\\x7e]{1,200}") ? wanted : DEFAULT_AGENT;
        boolean live = Boolean.TRUE.equals(call.getBoolean("live", false));
        int buffer = call.getInt("buffer", 4);
        long start = Math.round(call.getDouble("position", 0.0) * 1000);
        onMain(call, () -> {
            closeNow();
            openId = id;
            stage = new VideoStage(getActivity(), getBridge().getWebView(), isTelevision());
            player = new NativePlayer(getActivity(), stage, address, live, agent, buffer, start, (event) -> {
                if (openId != id) return;
                event.put("id", id);
                notifyListeners("video", event);
            });
        });
    }

    @PluginMethod public void close(PluginCall call) { onOpen(call, this::closeNow); }
    @PluginMethod public void play(PluginCall call) { onOpen(call, () -> player.play()); }
    @PluginMethod public void pause(PluginCall call) { onOpen(call, () -> player.pause()); }
    @PluginMethod public void seek(PluginCall call) { onOpen(call, () -> player.seek(Math.round(call.getDouble("position", 0.0) * 1000))); }
    @PluginMethod public void setRate(PluginCall call) { onOpen(call, () -> player.rate(clamp(call.getDouble("rate", 1.0), 0.25, 4))); }
    @PluginMethod public void setVolume(PluginCall call) { onOpen(call, () -> player.volume(clamp(call.getDouble("volume", 1.0), 0, 1))); }
    @PluginMethod public void selectAudio(PluginCall call) { onOpen(call, () -> player.selectAudio(call.getString("track", ""))); }
    @PluginMethod public void selectText(PluginCall call) { onOpen(call, () -> player.selectText(call.getString("track", ""))); }

    @PluginMethod
    public void place(PluginCall call) {
        VideoStage.Place place = new VideoStage.Place(call.getDouble("x", 0.0), call.getDouble("y", 0.0), call.getDouble("width", 0.0), call.getDouble("height", 0.0),
            call.getDouble("turn", 0.0), call.getDouble("zoom", 1.0), call.getDouble("view", 0.0), call.getString("fit", "contain"));
        onOpen(call, () -> stage.place(place));
    }

    // ---- the screen's refresh rate -----------------------------------------------------------------
    @PluginMethod
    public void displayModes(PluginCall call) {
        onMain(call, null, () -> {
            Display display = getActivity().getWindowManager().getDefaultDisplay();
            JSArray modes = new JSArray();
            for (Display.Mode mode : display.getSupportedModes()) modes.put(describe(mode));
            JSObject r = new JSObject();
            r.put("modes", modes);
            r.put("current", describe(display.getMode()));
            return r;
        });
    }

    /** id 0 hands the choice back to the system. */
    @PluginMethod
    public void setDisplayMode(PluginCall call) {
        int id = call.getInt("id", 0);
        onMain(call, () -> setMode(id));
    }

    private void setMode(int id) {
        Activity activity = getActivity();
        if (activity == null) return;
        WindowManager.LayoutParams p = activity.getWindow().getAttributes();
        if (p.preferredDisplayModeId == id) return;
        p.preferredDisplayModeId = id;
        activity.getWindow().setAttributes(p);
    }

    private static JSObject describe(Display.Mode mode) {
        JSObject o = new JSObject();
        o.put("id", mode.getModeId());
        o.put("width", mode.getPhysicalWidth());
        o.put("height", mode.getPhysicalHeight());
        o.put("rate", Math.round(mode.getRefreshRate() * 1000) / 1000.0);
        return o;
    }

    // ---- helpers -----------------------------------------------------------------------------------
    /** What Media3 may open: web addresses, and downloads the page names through Capacitor's file paths. */
    private String playable(String address) throws IOException {
        Uri uri = Uri.parse(address);
        String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase(java.util.Locale.ROOT), path = uri.getPath() == null ? "" : uri.getPath();
        if (!scheme.equals("http") && !scheme.equals("https")) return null;
        boolean own = Uri.parse(getBridge().getLocalUrl()).getHost().equals(uri.getHost());
        if (own && path.startsWith(CONTENT_PATH + "/")) return "content:/" + address.substring(address.indexOf(CONTENT_PATH) + CONTENT_PATH.length());
        if (!own || !path.startsWith(FILE_PATH + "/")) return address;
        File file = new File(path.substring(FILE_PATH.length())).getCanonicalFile();
        return isOwnFile(file) ? Uri.fromFile(file).toString() : null;
    }

    private boolean isOwnFile(File file) throws IOException {
        Context c = getContext();
        if (inside(file, c.getFilesDir()) || inside(file, c.getCacheDir())) return true;
        for (File dir : c.getExternalFilesDirs(null)) if (dir != null && inside(file, dir)) return true;
        return false;
    }
    private static boolean inside(File file, File dir) throws IOException { return file.getPath().startsWith(dir.getCanonicalPath() + File.separator); }
    private static float clamp(double v, double min, double max) { return (float) Math.max(min, Math.min(max, v)); }

    /** The TV version of the page is open (MainActivity picks it). */
    private boolean isTelevision() {
        String url = getBridge().getWebView().getUrl();
        return url != null && url.contains("/tv/");
    }

    private interface Answer { JSObject get(); }
    private void onMain(PluginCall call, Runnable work) { onMain(call, work, null); }
    private void onMain(PluginCall call, Runnable work, Answer answer) {
        Activity activity = getActivity();
        if (activity == null) { call.reject("The app is closing."); return; }
        activity.runOnUiThread(() -> {
            try {
                if (work != null) work.run();
                if (answer != null) call.resolve(answer.get()); else call.resolve();
            } catch (RuntimeException e) { call.reject("The video engine could not do this.", e); }
        });
    }
    private void onOpen(PluginCall call, Runnable work) {
        int id = call.getInt("id", 0);
        onMain(call, () -> { if (player != null && id == openId) work.run(); });
    }

    private void closeNow() {
        openId = 0;
        if (player != null) { player.release(); player = null; }
        if (stage != null) { stage.remove(); stage = null; }
    }

    @Override protected void handleOnDestroy() { closeNow(); }
}
