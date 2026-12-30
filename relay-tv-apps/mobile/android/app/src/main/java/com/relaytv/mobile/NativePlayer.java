package com.relaytv.mobile;

import android.content.Context;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.view.SurfaceView;
import android.view.TextureView;

import androidx.annotation.NonNull;
import androidx.annotation.OptIn;
import androidx.media3.common.AudioAttributes;
import androidx.media3.common.C;
import androidx.media3.common.Format;
import androidx.media3.common.MediaItem;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.Player;
import androidx.media3.common.TrackGroup;
import androidx.media3.common.TrackSelectionOverride;
import androidx.media3.common.Tracks;
import androidx.media3.common.VideoSize;
import androidx.media3.common.text.Cue;
import androidx.media3.common.text.CueGroup;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.datasource.DefaultDataSource;
import androidx.media3.datasource.DefaultHttpDataSource;
import androidx.media3.exoplayer.DefaultLoadControl;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;

import org.json.JSONException;

import java.util.Locale;

/** One opened video in Media3. Reports to the page as events { type, … }. Main thread only. */
@OptIn(markerClass = UnstableApi.class)
final class NativePlayer implements Player.Listener {
    interface Reporter { void report(JSObject event); }

    private static final long TICK_MS = 250;
    private static final int RATE_FRAMES = 97; // what shell/frame-rate.js needs to tell 23.976 from 24
    private static final int MAX_BUFFER_MS = 50_000;

    private final ExoPlayer player;
    private final VideoStage stage;
    private final Reporter reporter;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final Runnable tick = this::tick;
    private final double[] frames = new double[RATE_FRAMES];
    private int frameCount; // playback thread only
    private boolean isReady, isReleased;

    NativePlayer(Context context, VideoStage stage, String url, boolean live, String userAgent, int bufferSeconds, long startMs, Reporter reporter) {
        this.stage = stage;
        this.reporter = reporter;
        DefaultHttpDataSource.Factory http = new DefaultHttpDataSource.Factory().setUserAgent(userAgent).setAllowCrossProtocolRedirects(true);
        DefaultLoadControl.Builder load = new DefaultLoadControl.Builder();
        if (live) {
            int buffer = Math.max(1, bufferSeconds) * 1000;
            load.setBufferDurationsMs(buffer, Math.max(buffer, MAX_BUFFER_MS), Math.min(1500, buffer), buffer);
        }
        player = new ExoPlayer.Builder(context)
            .setMediaSourceFactory(new DefaultMediaSourceFactory(new DefaultDataSource.Factory(context, PatientDataSource.around(http))).setLoadErrorHandlingPolicy(PatientDataSource.POLICY))
            .setLoadControl(load.build())
            .setAudioAttributes(new AudioAttributes.Builder().setUsage(C.USAGE_MEDIA).setContentType(C.AUDIO_CONTENT_TYPE_MOVIE).build(), true)
            .setHandleAudioBecomingNoisy(true)
            .build();
        // The screen's rate is matched by the app's own setting (RelayVideoPlugin.setDisplayMode).
        player.setVideoChangeFrameRateStrategy(C.VIDEO_CHANGE_FRAME_RATE_STRATEGY_OFF);
        player.addListener(this);
        player.setVideoFrameMetadataListener((timeUs, releaseNs, format, mediaFormat) -> frame(timeUs));
        // Subtitles start off, as in the page's own player; the viewer or the page chooses one.
        player.setTrackSelectionParameters(player.getTrackSelectionParameters().buildUpon().setTrackTypeDisabled(C.TRACK_TYPE_TEXT, true).build());
        if (stage.surface() instanceof SurfaceView) player.setVideoSurfaceView((SurfaceView) stage.surface());
        else player.setVideoTextureView((TextureView) stage.surface());
        player.setMediaItem(MediaItem.fromUri(Uri.parse(url)), startMs);
        player.prepare();
        main.postDelayed(tick, TICK_MS);
    }

    void play() { player.play(); }
    void pause() { player.pause(); }
    void seek(long ms) { frameReset(); player.seekTo(ms); }
    void rate(float rate) { player.setPlaybackSpeed(rate); }
    void volume(float volume) { player.setVolume(volume); }

    void release() {
        isReleased = true;
        main.removeCallbacksAndMessages(null);
        player.release();
        stage.keepAwake(false);
    }

    // ---- tracks: ids are "group:track" in the current list --------------------------------------
    void selectAudio(String id) { select(C.TRACK_TYPE_AUDIO, id); }

    void selectText(String id) {
        if (id.isEmpty()) player.setTrackSelectionParameters(player.getTrackSelectionParameters().buildUpon().clearOverridesOfType(C.TRACK_TYPE_TEXT).setTrackTypeDisabled(C.TRACK_TYPE_TEXT, true).build());
        else select(C.TRACK_TYPE_TEXT, id);
    }

    private void select(int type, String id) {
        int at = id.indexOf(':');
        if (at < 1) return;
        int group = Integer.parseInt(id.substring(0, at)), track = Integer.parseInt(id.substring(at + 1));
        if (group >= player.getCurrentTracks().getGroups().size()) return;
        TrackGroup found = player.getCurrentTracks().getGroups().get(group).getMediaTrackGroup();
        if (found.type != type || track < 0 || track >= found.length) return;
        player.setTrackSelectionParameters(player.getTrackSelectionParameters().buildUpon().setTrackTypeDisabled(type, false).setOverrideForType(new TrackSelectionOverride(found, track)).build());
    }

    @Override
    public void onTracksChanged(@NonNull Tracks tracks) {
        JSArray audio = new JSArray(), text = new JSArray();
        boolean playable = false;
        for (int g = 0; g < tracks.getGroups().size(); g++) {
            Tracks.Group group = tracks.getGroups().get(g);
            int type = group.getType();
            if (type != C.TRACK_TYPE_AUDIO && type != C.TRACK_TYPE_TEXT) continue;
            for (int t = 0; t < group.length; t++) {
                if (!group.isTrackSupported(t)) continue;
                if (type == C.TRACK_TYPE_AUDIO) playable = true;
                (type == C.TRACK_TYPE_AUDIO ? audio : text).put(describe(group.getTrackFormat(t), g + ":" + t, group.isTrackSelected(t)));
            }
        }
        JSObject e = event("tracks");
        e.put("audio", audio);
        e.put("text", text);
        reporter.report(e);
        if (tracks.containsType(C.TRACK_TYPE_AUDIO) && !playable) reporter.report(event("silent"));
    }

    private static JSObject describe(Format format, String id, boolean selected) {
        String language = format.language == null || C.LANGUAGE_UNDETERMINED.equals(format.language) ? "" : format.language;
        String name = format.label != null ? format.label : language.isEmpty() ? "" : new Locale(language).getDisplayLanguage();
        JSObject o = new JSObject();
        o.put("id", id);
        o.put("label", name);
        o.put("language", language);
        o.put("selected", selected);
        return o;
    }

    // ---- what happens ----------------------------------------------------------------------------
    @Override
    public void onPlaybackStateChanged(int state) {
        if (state == Player.STATE_READY) {
            if (!isReady) {
                isReady = true;
                JSObject e = event("ready");
                e.put("position", seconds(player.getCurrentPosition()));
                e.put("duration", duration());
                reporter.report(e);
            }
            reporter.report(event(player.isPlaying() ? "playing" : "canplay"));
        } else if (state == Player.STATE_BUFFERING) {
            if (isReady) reporter.report(event("waiting"));
        } else if (state == Player.STATE_ENDED) {
            reporter.report(event("ended"));
        }
    }

    @Override
    public void onIsPlayingChanged(boolean playing) {
        stage.keepAwake(playing);
        if (playing) reporter.report(event("playing"));
    }

    @Override
    public void onPlayWhenReadyChanged(boolean play, int reason) {
        if (play || reason == Player.PLAY_WHEN_READY_CHANGE_REASON_USER_REQUEST || reason == Player.PLAY_WHEN_READY_CHANGE_REASON_END_OF_MEDIA_ITEM) return;
        JSObject e = event("paused"); // a call, another app's sound, or headphones unplugged
        e.put("position", seconds(player.getCurrentPosition()));
        reporter.report(e);
    }

    @Override
    public void onPositionDiscontinuity(@NonNull Player.PositionInfo from, @NonNull Player.PositionInfo to, int reason) {
        if (reason != Player.DISCONTINUITY_REASON_SEEK) return;
        JSObject e = event("seeked");
        e.put("position", seconds(to.positionMs));
        reporter.report(e);
    }

    @Override
    public void onVideoSizeChanged(@NonNull VideoSize size) {
        if (size.width == 0 || size.height == 0) return;
        stage.aspect(size.width * size.pixelWidthHeightRatio / size.height);
        JSObject e = event("size");
        e.put("width", size.width);
        e.put("height", size.height);
        reporter.report(e);
    }

    @Override
    public void onCues(@NonNull CueGroup group) {
        StringBuilder text = new StringBuilder();
        for (Cue cue : group.cues) if (cue.text != null) text.append(text.length() > 0 ? "\n" : "").append(cue.text);
        JSObject e = event("cue");
        e.put("text", escape(text.toString()));
        reporter.report(e);
    }

    @Override
    public void onPlayerError(@NonNull PlaybackException error) {
        // The code's name only: messages can contain the provider's address with the login in it.
        JSObject e = event("failed");
        e.put("message", error.getErrorCodeName());
        reporter.report(e);
    }

    private void tick() {
        if (isReleased) return;
        if (isReady && player.isPlaying()) {
            JSObject e = event("time");
            e.put("position", seconds(player.getCurrentPosition()));
            e.put("buffered", seconds(player.getBufferedPosition()));
            e.put("duration", duration());
            if (player.getVideoDecoderCounters() != null) e.put("dropped", player.getVideoDecoderCounters().droppedBufferCount);
            reporter.report(e);
        }
        main.postDelayed(tick, TICK_MS);
    }

    // ---- frame times -----------------------------------------------------------------------------
    private void frame(long timeUs) {
        if (frameCount >= RATE_FRAMES) return;
        frames[frameCount++] = timeUs / 1e6;
        if (frameCount < RATE_FRAMES) return;
        JSArray times = new JSArray();
        try { for (double f : frames) times.put(f); } catch (JSONException e) { return; }
        JSObject e = event("frames");
        e.put("times", times);
        main.post(() -> { if (!isReleased) reporter.report(e); });
    }

    private void frameReset() { new Handler(player.getPlaybackLooper()).post(() -> { if (frameCount < RATE_FRAMES) frameCount = 0; }); }

    private double duration() { long ms = player.getDuration(); return ms == C.TIME_UNSET || player.isCurrentMediaItemLive() ? 0 : ms / 1000.0; }
    private static double seconds(long ms) { return Math.max(0, ms) / 1000.0; }
    private static String escape(String text) { return text.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;"); }
    private static JSObject event(String type) { JSObject o = new JSObject(); o.put("type", type); return o; }
}
