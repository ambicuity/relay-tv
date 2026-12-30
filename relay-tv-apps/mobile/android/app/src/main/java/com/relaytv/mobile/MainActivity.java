package com.relaytv.mobile;

import android.app.PictureInPictureParams;
import android.app.UiModeManager;
import android.content.Intent;
import android.content.pm.ActivityInfo;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.os.Build;
import android.os.Bundle;
import android.os.SystemClock;
import android.speech.RecognizerIntent;
import android.util.Rational;
import android.view.KeyEvent;

import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;

import com.getcapacitor.BridgeActivity;

import java.util.ArrayList;

public class MainActivity extends BridgeActivity {
    // Android TV / Google TV / Fire TV run the landscape (desktop) interface from www/tv with remote navigation.
    private static final String TV_PAGE = "/tv/index.html";
    private static final String FIRE_TV_FEATURE = "amazon.hardware.fire_tv";
    // Debug builds only: `adb shell am start -n com.relaytv.mobile/.MainActivity --ez relay.forceTv true`
    // opens the TV interface on a phone emulator (no effect in release builds).
    private static final String EXTRA_FORCE_TV = "relay.forceTv";
    private static final Rational PIP_ASPECT = new Rational(16, 9);
    // PiP closed with its X: the activity stops right after leaving PiP mode.
    private static final long PIP_DISMISS_WINDOW_MS = 1500;

    private long pipExitedAt;
    private ActivityResultLauncher<Intent> voiceSearch;

    @Override public void onCreate(Bundle savedInstanceState) {
        boolean tv = isTelevision() || forceTv(getIntent());
        if (tv) setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE);
        registerPlugin(RelayStorePlugin.class);
        registerPlugin(RelayHttpPlugin.class);
        registerPlugin(RelayDownloadsPlugin.class);
        registerPlugin(RelayPairPlugin.class);
        registerPlugin(RelayVpnPlugin.class);
        registerPlugin(RelayMediaPlugin.class);
        registerPlugin(RelayRemotePlugin.class);
        registerPlugin(RelayVideoPlugin.class);
        super.onCreate(savedInstanceState);
        voiceSearch = registerForActivityResult(new ActivityResultContracts.StartActivityForResult(), result -> {
            ArrayList<String> said = result.getData() != null ? result.getData().getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS) : null;
            RelayMediaPlugin m = RelayMediaPlugin.current();
            if (m != null && said != null && !said.isEmpty()) m.deliverSearch(said.get(0), false);
        });
        if (tv && getBridge() != null) getBridge().getWebView().loadUrl(getBridge().getLocalUrl() + TV_PAGE);
    }

    private boolean isTelevision() {
        UiModeManager ui = (UiModeManager) getSystemService(UI_MODE_SERVICE);
        if (ui != null && ui.getCurrentModeType() == Configuration.UI_MODE_TYPE_TELEVISION) return true;
        PackageManager pm = getPackageManager();
        if (pm.hasSystemFeature(PackageManager.FEATURE_LEANBACK)) return true;
        // Fire TV: Fire OS reports this feature; older sticks/cubes are recognisable by their model (AFT…).
        return pm.hasSystemFeature(FIRE_TV_FEATURE) || (Build.MODEL != null && Build.MODEL.startsWith("AFT"));
    }

    private boolean forceTv(Intent intent) {
        boolean debuggable = (getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0;
        return debuggable && intent != null && intent.getBooleanExtra(EXTRA_FORCE_TV, false);
    }

    // ---- picture-in-picture -----------------------------------------------------------------------
    boolean pipSupported() {
        return Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && getPackageManager().hasSystemFeature(PackageManager.FEATURE_PICTURE_IN_PICTURE);
    }

    private PictureInPictureParams pipParams(boolean playing) {
        PictureInPictureParams.Builder b = new PictureInPictureParams.Builder().setAspectRatio(PIP_ASPECT);
        // Android 12+: the system enters PiP itself on Home / gesture navigation while a video plays.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) b.setAutoEnterEnabled(playing).setSeamlessResizeEnabled(true);
        return b.build();
    }

    /** Enters PiP now (the player's PiP button). */
    boolean enterPip() {
        if (!pipSupported()) return false;
        if (isInPictureInPictureMode()) return true;
        try {
            return enterPictureInPictureMode(pipParams(true));
        } catch (IllegalStateException | IllegalArgumentException e) {
            return false;
        }
    }

    /** The page reported a change in what is playing (main thread). */
    void mediaStateChanged(boolean playing, boolean backgroundAudio, String title, boolean active) {
        if (pipSupported()) {
            try { setPictureInPictureParams(pipParams(playing)); } catch (IllegalStateException | IllegalArgumentException ignored) { }
        }
        if (!active || (!playing && !backgroundAudio)) MediaPlaybackService.stop(this);
        else MediaPlaybackService.update(this, title, playing);
    }

    @Override
    protected void onUserLeaveHint() {
        super.onUserLeaveHint();
        RelayMediaPlugin m = RelayMediaPlugin.current();
        // Before Android 12 there is no auto-enter: Home / Recents with a video playing opens PiP here.
        if (m != null && m.isPlaying() && Build.VERSION.SDK_INT < Build.VERSION_CODES.S) enterPip();
    }

    @Override
    public void onPictureInPictureModeChanged(boolean active, Configuration newConfig) {
        super.onPictureInPictureModeChanged(active, newConfig);
        if (!active) pipExitedAt = SystemClock.elapsedRealtime();
        RelayMediaPlugin m = RelayMediaPlugin.current();
        if (m != null) m.pipChanged(active);
    }

    // ---- background audio -------------------------------------------------------------------------
    @Override
    public void onPause() {
        super.onPause();
        RelayMediaPlugin m = RelayMediaPlugin.current();
        // Still visible here, so starting a foreground service is allowed (it is not from onStop).
        boolean pip = Build.VERSION.SDK_INT >= Build.VERSION_CODES.N && isInPictureInPictureMode();
        if (m != null && m.isPlaying() && m.backgroundAudio() && !pip && !isChangingConfigurations() && !isFinishing()) {
            MediaPlaybackService.start(this, m.title(), true);
        }
    }

    @Override
    public void onResume() {
        super.onResume();
        MediaPlaybackService.stop(this);
    }

    @Override
    public void onStop() {
        super.onStop();
        RelayMediaPlugin m = RelayMediaPlugin.current();
        if (m != null && !isChangingConfigurations() && SystemClock.elapsedRealtime() - pipExitedAt < PIP_DISMISS_WINDOW_MS) {
            pipExitedAt = 0;
            m.mediaAction("pause");
            return;
        }
        // The screen was locked over the small window: the page still counts that as watching.
        boolean pip = Build.VERSION.SDK_INT >= Build.VERSION_CODES.N && isInPictureInPictureMode();
        if (m != null && pip && m.isPlaying() && !m.backgroundAudio()) m.mediaAction("pause");
    }

    @Override
    public void onDestroy() {
        if (isFinishing()) MediaPlaybackService.stop(this);
        super.onDestroy();
    }

    // ---- voice search (Android TV remote's search / mic key) ---------------------------------------
    @Override
    public boolean onSearchRequested() {
        RelayMediaPlugin m = RelayMediaPlugin.current();
        Intent speak = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
            .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_WEB_SEARCH)
            .putExtra(RecognizerIntent.EXTRA_PROMPT, getString(R.string.search_hint));
        if (voiceSearch != null && speak.resolveActivity(getPackageManager()) != null) {
            try { voiceSearch.launch(speak); return true; } catch (RuntimeException ignored) { /* falls back to the search field */ }
        }
        if (m != null) m.deliverSearch("", true);
        return true;
    }

    // Caught before the WebView, which would otherwise swallow the key.
    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
        if (event.getKeyCode() == KeyEvent.KEYCODE_SEARCH) {
            if (event.getAction() == KeyEvent.ACTION_UP && !event.isCanceled()) onSearchRequested();
            return true;
        }
        return super.dispatchKeyEvent(event);
    }
}
