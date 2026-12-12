package com.relaytv.mobile;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.media.MediaMetadata;
import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;
import android.util.Log;

/**
 * "Keep playing audio in the background": while Relay is in the background and the WebView keeps
 * playing, this media-playback foreground service keeps the process alive (with CPU and Wi-Fi locks
 * so a stream survives the screen turning off) and shows a MediaSession notification with play/pause.
 * Started by MainActivity when it leaves the foreground with something playing, stopped when it
 * returns or playback ends. The buttons go to the page as relay:media-action (RelayMediaPlugin).
 */
public class MediaPlaybackService extends Service {
    private static final String TAG = "RelayMedia";
    private static final String CHANNEL = "relay_playback";
    private static final int NOTIFICATION_ID = 4107;
    static final String ACTION_UPDATE = "com.relaytv.mobile.media.UPDATE";
    static final String ACTION_PLAY = "com.relaytv.mobile.media.PLAY";
    static final String ACTION_PAUSE = "com.relaytv.mobile.media.PAUSE";
    private static final String EXTRA_TITLE = "title";
    private static final String EXTRA_PLAYING = "playing";
    private static final long LOCK_TIMEOUT_MS = 6 * 60 * 60 * 1000L;
    private static volatile boolean running;

    private MediaSession session;
    private PowerManager.WakeLock cpuLock;
    private WifiManager.WifiLock wifiLock;
    private String title = "Relay TV";
    private boolean playing = true;

    static boolean isRunning() { return running; }

    /** Starts (or updates) the service. Only call while the app may still start foreground services. */
    static void start(Context context, String title, boolean playing) {
        Intent i = new Intent(context, MediaPlaybackService.class).setAction(ACTION_UPDATE)
            .putExtra(EXTRA_TITLE, title).putExtra(EXTRA_PLAYING, playing);
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) context.startForegroundService(i); else context.startService(i);
        } catch (RuntimeException e) {
            // ForegroundServiceStartNotAllowedException (API 31+) and friends: audio may still play a while.
            Log.w(TAG, "background playback service not started: " + e.getClass().getSimpleName());
        }
    }

    /** Updates a running service (title, play/pause state); does nothing when it is not running. */
    static void update(Context context, String title, boolean playing) {
        if (!running) return;
        try {
            context.startService(new Intent(context, MediaPlaybackService.class).setAction(ACTION_UPDATE)
                .putExtra(EXTRA_TITLE, title).putExtra(EXTRA_PLAYING, playing));
        } catch (RuntimeException e) {
            Log.w(TAG, "background playback update failed: " + e.getClass().getSimpleName());
        }
    }

    static void stop(Context context) {
        if (running) context.stopService(new Intent(context, MediaPlaybackService.class));
    }

    @Override
    public void onCreate() {
        super.onCreate();
        running = true;
        session = new MediaSession(this, "RelayTV");
        session.setCallback(new MediaSession.Callback() {
            @Override public void onPlay() { action("play"); }
            @Override public void onPause() { action("pause"); }
            @Override public void onStop() { action("pause"); }
        });
        session.setSessionActivity(openAppIntent());
        session.setActive(true);
        PowerManager pm = (PowerManager) getSystemService(POWER_SERVICE);
        if (pm != null) { cpuLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "RelayTV:playback"); cpuLock.setReferenceCounted(false); }
        WifiManager wm = (WifiManager) getApplicationContext().getSystemService(WIFI_SERVICE);
        if (wm != null) { wifiLock = wm.createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "RelayTV:playback"); wifiLock.setReferenceCounted(false); }
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String action = intent != null ? intent.getAction() : null;
        if (ACTION_PLAY.equals(action)) { action("play"); playing = true; }
        else if (ACTION_PAUSE.equals(action)) { action("pause"); playing = false; }
        else if (intent != null) {
            String t = intent.getStringExtra(EXTRA_TITLE);
            if (t != null && !t.isEmpty()) title = t;
            playing = intent.getBooleanExtra(EXTRA_PLAYING, playing);
        }
        publish();
        return START_NOT_STICKY;
    }

    private void action(String name) {
        RelayMediaPlugin p = RelayMediaPlugin.current();
        if (p != null) p.mediaAction(name);
    }

    private void publish() {
        session.setMetadata(new MediaMetadata.Builder().putString(MediaMetadata.METADATA_KEY_TITLE, title)
            .putString(MediaMetadata.METADATA_KEY_ARTIST, "Relay TV").build());
        session.setPlaybackState(new PlaybackState.Builder()
            .setActions(PlaybackState.ACTION_PLAY | PlaybackState.ACTION_PAUSE | PlaybackState.ACTION_PLAY_PAUSE | PlaybackState.ACTION_STOP)
            .setState(playing ? PlaybackState.STATE_PLAYING : PlaybackState.STATE_PAUSED, PlaybackState.PLAYBACK_POSITION_UNKNOWN, playing ? 1f : 0f)
            .build());
        Notification n = buildNotification();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) startForeground(NOTIFICATION_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
        else startForeground(NOTIFICATION_ID, n);
        holdLocks(playing);
    }

    private Notification buildNotification() {
        Notification.Builder b;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
            if (nm != null && nm.getNotificationChannel(CHANNEL) == null) {
                NotificationChannel ch = new NotificationChannel(CHANNEL, getString(R.string.playback_channel), NotificationManager.IMPORTANCE_LOW);
                ch.setShowBadge(false);
                nm.createNotificationChannel(ch);
            }
            b = new Notification.Builder(this, CHANNEL);
        } else {
            b = new Notification.Builder(this);
        }
        Notification.Action toggle = new Notification.Action.Builder(
            playing ? android.R.drawable.ic_media_pause : android.R.drawable.ic_media_play,
            getString(playing ? R.string.playback_pause : R.string.playback_play),
            serviceIntent(playing ? ACTION_PAUSE : ACTION_PLAY)).build();
        return b.setSmallIcon(R.drawable.ic_stat_playback)
            .setContentTitle(title)
            .setContentText(getString(R.string.app_name))
            .setContentIntent(openAppIntent())
            .setOngoing(playing)
            .setVisibility(Notification.VISIBILITY_PUBLIC)
            .setCategory(Notification.CATEGORY_TRANSPORT)
            .addAction(toggle)
            .setStyle(new Notification.MediaStyle().setMediaSession(session.getSessionToken()).setShowActionsInCompactView(0))
            .build();
    }

    private PendingIntent serviceIntent(String action) {
        Intent i = new Intent(this, MediaPlaybackService.class).setAction(action);
        return PendingIntent.getService(this, action.hashCode(), i, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    private PendingIntent openAppIntent() {
        Intent i = new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
        return PendingIntent.getActivity(this, 0, i, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    private void holdLocks(boolean on) {
        try {
            if (on) {
                if (cpuLock != null && !cpuLock.isHeld()) cpuLock.acquire(LOCK_TIMEOUT_MS);
                if (wifiLock != null && !wifiLock.isHeld()) wifiLock.acquire();
            } else {
                if (cpuLock != null && cpuLock.isHeld()) cpuLock.release();
                if (wifiLock != null && wifiLock.isHeld()) wifiLock.release();
            }
        } catch (RuntimeException e) {
            Log.w(TAG, "playback locks: " + e.getClass().getSimpleName());
        }
    }

    @Override
    public void onDestroy() {
        running = false;
        holdLocks(false);
        if (session != null) { session.setActive(false); session.release(); }
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) { return null; }
}
