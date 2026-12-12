package com.relaytv.mobile;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.Iterator;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Downloads a provider response straight to a cache file. Large catalog lists (tens of MB of JSON)
 * never enter the Java heap: CapacitorHttp held the whole body, parsed it and copied it across the
 * bridge, which ran 256 MB phones out of memory. The web layer reads the file through Capacitor's
 * local file URL and parses it in the WebView.
 */
@CapacitorPlugin(name = "RelayHttp")
public class RelayHttpPlugin extends Plugin {
    private static final int BUFFER_BYTES = 64 * 1024;
    private static final int MAX_REDIRECTS = 5;
    private final ExecutorService pool = Executors.newFixedThreadPool(2);
    private final Map<String, HttpURLConnection> running = new ConcurrentHashMap<>();

    private File dir() {
        File d = new File(getContext().getCacheDir(), "relay-http");
        if (!d.exists()) d.mkdirs();
        return d;
    }

    @PluginMethod
    public void download(PluginCall call) {
        String url = call.getString("url");
        if (url == null || !(url.startsWith("http://") || url.startsWith("https://"))) { call.reject("Only http(s) URLs can be downloaded."); return; }
        int connectTimeout = call.getInt("connectTimeout", 30000);
        int readTimeout = call.getInt("readTimeout", 300000);
        JSObject headers = call.getObject("headers", new JSObject());
        String id = call.getString("id", UUID.randomUUID().toString());
        pool.execute(() -> {
            File target = new File(dir(), UUID.randomUUID() + ".body");
            HttpURLConnection connection = null;
            try {
                URL current = new URL(url);
                int status;
                // Follow redirects ourselves: HttpURLConnection will not switch between http and https.
                for (int hop = 0; ; hop++) {
                    connection = (HttpURLConnection) current.openConnection();
                    connection.setInstanceFollowRedirects(false);
                    connection.setConnectTimeout(connectTimeout);
                    connection.setReadTimeout(readTimeout);
                    for (Iterator<String> it = headers.keys(); it.hasNext(); ) { String k = it.next(); connection.setRequestProperty(k, headers.getString(k)); }
                    running.put(id, connection);
                    status = connection.getResponseCode();
                    if (status < 300 || status >= 400 || hop >= MAX_REDIRECTS) break;
                    String location = connection.getHeaderField("Location");
                    if (location == null) break;
                    current = new URL(current, location);
                    connection.disconnect();
                }
                long size = 0;
                InputStream body = status >= 400 ? connection.getErrorStream() : connection.getInputStream();
                try (OutputStream out = new FileOutputStream(target)) {
                    if (body != null) {
                        byte[] buffer = new byte[BUFFER_BYTES];
                        for (int n; (n = body.read(buffer)) != -1; ) { out.write(buffer, 0, n); size += n; }
                        body.close();
                    }
                }
                JSObject result = new JSObject();
                result.put("status", status);
                result.put("path", target.getAbsolutePath());
                result.put("size", size);
                call.resolve(result);
            } catch (Exception error) {
                target.delete();
                // Exception messages can contain the request URL (and so the account credentials): name the type only.
                call.reject(running.containsKey(id) ? "Could not reach the provider (" + error.getClass().getSimpleName() + ")." : "Download cancelled.");
            } finally {
                running.remove(id);
                if (connection != null) connection.disconnect();
            }
        });
    }

    @PluginMethod
    public void cancel(PluginCall call) {
        HttpURLConnection connection = running.remove(call.getString("id", ""));
        if (connection != null) connection.disconnect();
        call.resolve();
    }

    /** Deletes a file this plugin wrote (and nothing else). */
    @PluginMethod
    public void remove(PluginCall call) {
        try {
            File file = new File(call.getString("path", "")).getCanonicalFile();
            if (file.getParentFile() != null && file.getParentFile().equals(dir().getCanonicalFile())) file.delete();
            call.resolve();
        } catch (IOException error) {
            call.reject(error.getMessage());
        }
    }
}
