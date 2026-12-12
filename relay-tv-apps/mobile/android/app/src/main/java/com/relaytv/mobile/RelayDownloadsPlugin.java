package com.relaytv.mobile;

import android.content.ContentResolver;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.os.Environment;
import android.os.ParcelFileDescriptor;
import android.os.StatFs;
import android.provider.DocumentsContract;
import android.provider.OpenableColumns;

import androidx.activity.result.ActivityResult;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.BufferedReader;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URL;
import java.nio.channels.FileChannel;
import java.nio.charset.StandardCharsets;
import java.util.Iterator;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Offline downloads on Android. Bytes go from the provider straight to storage (never through the
 * WebView bridge); progress, completion and errors arrive as events. Files are saved in the app's
 * Movies/Relay TV folder or in a folder the user picked (Storage Access Framework). Finished files
 * are served to the player by a small loopback HTTP server with correct byte ranges (Capacitor's
 * own file URLs ignore the requested offset, which breaks seeking in videos).
 */
@CapacitorPlugin(name = "RelayDownloads")
public class RelayDownloadsPlugin extends Plugin {
    private static final int BUFFER_BYTES = 64 * 1024;
    private static final int MAX_REDIRECTS = 5;
    private static final long PROGRESS_EVERY_MS = 500;
    private final ExecutorService workers = Executors.newSingleThreadExecutor();
    private final Map<String, HttpURLConnection> running = new ConcurrentHashMap<>();
    private final Map<String, Boolean> cancelled = new ConcurrentHashMap<>();
    private final Map<String, String> served = new ConcurrentHashMap<>();
    private ServerSocket server;

    // ---- storage locations ------------------------------------------------------------------------
    private File defaultDir() {
        File base = getContext().getExternalFilesDir(Environment.DIRECTORY_MOVIES);
        if (base == null) base = new File(getContext().getFilesDir(), "Movies");
        File dir = new File(base, "Relay TV");
        if (!dir.exists()) dir.mkdirs();
        return dir;
    }

    private ContentResolver resolver() { return getContext().getContentResolver(); }

    /** Creates the destination (app folder path, or a document in the picked folder) and returns its location. */
    private String createTarget(JSObject dest) throws IOException {
        String name = sanitize(dest.getString("name", "Download.mp4"));
        String subdir = dest.getString("subdir", "");
        String tree = dest.getString("tree", "");
        if (tree.isEmpty()) {
            File dir = subdir.isEmpty() ? defaultDir() : new File(defaultDir(), sanitize(subdir));
            if (!dir.exists() && !dir.mkdirs()) throw new IOException("The download folder cannot be created.");
            return "file:" + uniqueFile(dir, name).getAbsolutePath();
        }
        Uri treeUri = Uri.parse(tree);
        Uri parent = DocumentsContract.buildDocumentUriUsingTree(treeUri, DocumentsContract.getTreeDocumentId(treeUri));
        if (!subdir.isEmpty()) {
            Uri existing = findChild(treeUri, parent, sanitize(subdir));
            parent = existing != null ? existing : DocumentsContract.createDocument(resolver(), parent, DocumentsContract.Document.MIME_TYPE_DIR, sanitize(subdir));
            if (parent == null) throw new IOException("The folder cannot be created in the chosen location.");
        }
        Uri doc = DocumentsContract.createDocument(resolver(), parent, dest.getString("mime", "video/mp4"), name);
        if (doc == null) throw new IOException("The file cannot be created in the chosen folder.");
        return doc.toString();
    }

    private Uri findChild(Uri treeUri, Uri parent, String name) {
        Uri children = DocumentsContract.buildChildDocumentsUriUsingTree(treeUri, DocumentsContract.getDocumentId(parent));
        try (Cursor c = resolver().query(children, new String[]{DocumentsContract.Document.COLUMN_DOCUMENT_ID, DocumentsContract.Document.COLUMN_DISPLAY_NAME}, null, null, null)) {
            while (c != null && c.moveToNext()) if (name.equals(c.getString(1))) return DocumentsContract.buildDocumentUriUsingTree(treeUri, c.getString(0));
        } catch (Exception ignored) { }
        return null;
    }

    private static String sanitize(String text) {
        String s = text.replaceAll("[\\\\/:*?\"<>|\\x00-\\x1f]+", " ").replaceAll("\\s+", " ").trim();
        if (s.length() > 120) s = s.substring(0, 120);
        return s.isEmpty() ? "Download" : s;
    }

    private static File uniqueFile(File dir, String name) {
        File f = new File(dir, name);
        if (!f.exists() && !new File(dir, name + ".part").exists()) return f;
        int dot = name.lastIndexOf('.');
        String stem = dot > 0 ? name.substring(0, dot) : name, ext = dot > 0 ? name.substring(dot) : "";
        for (int i = 2; i < 1000; i++) { File g = new File(dir, stem + " (" + i + ")" + ext); if (!g.exists()) return g; }
        return new File(dir, stem + " (" + System.currentTimeMillis() + ")" + ext);
    }

    private long sizeOf(String location) {
        if (location.startsWith("file:")) { File f = new File(location.substring(5)); return f.exists() ? f.length() : -1; }
        try (Cursor c = resolver().query(Uri.parse(location), new String[]{OpenableColumns.SIZE}, null, null, null)) {
            if (c != null && c.moveToFirst() && !c.isNull(0)) return c.getLong(0);
        } catch (Exception ignored) { }
        return -1;
    }

    /** Opens the destination for writing at `offset` (0 truncates). */
    private FileOutputStream openForWrite(String location, long offset) throws IOException {
        FileOutputStream out;
        if (location.startsWith("file:")) out = new FileOutputStream(location.substring(5), offset > 0);
        else {
            ParcelFileDescriptor pfd = resolver().openFileDescriptor(Uri.parse(location), offset > 0 ? "rw" : "rwt");
            if (pfd == null) throw new IOException("The download file cannot be opened.");
            out = new ParcelFileDescriptor.AutoCloseOutputStream(pfd);
        }
        if (offset > 0) out.getChannel().position(offset);
        return out;
    }

    private InputStream openForRead(String location, long offset) throws IOException {
        FileInputStream in;
        if (location.startsWith("file:")) in = new FileInputStream(location.substring(5));
        else {
            ParcelFileDescriptor pfd = resolver().openFileDescriptor(Uri.parse(location), "r");
            if (pfd == null) throw new IOException("The file cannot be opened.");
            in = new ParcelFileDescriptor.AutoCloseInputStream(pfd);
        }
        FileChannel channel = in.getChannel();
        channel.position(offset);
        return in;
    }

    // ---- downloads --------------------------------------------------------------------------------
    @PluginMethod
    public void prepare(PluginCall call) {
        try {
            JSObject result = new JSObject();
            result.put("location", createTarget(call.getObject("dest", new JSObject())));
            call.resolve(result);
        } catch (Exception error) {
            call.reject(error.getMessage() != null ? error.getMessage() : "The download file cannot be created.");
        }
    }

    @PluginMethod
    public void start(PluginCall call) {
        String id = call.getString("id"), url = call.getString("url"), location = call.getString("location");
        if (id == null || url == null || location == null || !(url.startsWith("http://") || url.startsWith("https://"))) { call.reject("Bad download request."); return; }
        JSObject headers = call.getObject("headers", new JSObject());
        cancelled.remove(id);
        call.resolve();
        workers.execute(() -> run(id, url, location, headers));
    }

    private void run(String id, String url, String location, JSObject headers) {
        HttpURLConnection connection = null;
        try {
            long offset = Math.max(0, sizeOf(location));
            URL current = new URL(url);
            int status;
            for (int hop = 0; ; hop++) {
                connection = (HttpURLConnection) current.openConnection();
                connection.setInstanceFollowRedirects(false);
                connection.setConnectTimeout(30000);
                connection.setReadTimeout(60000);
                for (Iterator<String> it = headers.keys(); it.hasNext(); ) { String k = it.next(); connection.setRequestProperty(k, headers.getString(k)); }
                if (offset > 0) connection.setRequestProperty("Range", "bytes=" + offset + "-");
                running.put(id, connection);
                if (Boolean.TRUE.equals(cancelled.get(id))) return;
                status = connection.getResponseCode();
                if (status < 300 || status >= 400 || hop >= MAX_REDIRECTS) break;
                String next = connection.getHeaderField("Location");
                if (next == null) break;
                current = new URL(current, next);
                connection.disconnect();
            }
            if (status == 416 && offset > 0) { finish(id, location, offset); return; } // already complete
            if (status != 200 && status != 206) { error(id, "The provider answered HTTP " + status + ".", status, status == 401 || status == 403 || status == 404); return; }
            if (status == 200) offset = 0; // range ignored: start over
            long length = connection.getContentLengthLong();
            long total = length >= 0 ? offset + length : -1;
            long received = offset, lastEvent = 0, lastBytes = offset, lastAt = System.currentTimeMillis();
            try (InputStream body = connection.getInputStream(); OutputStream out = openForWrite(location, offset)) {
                byte[] buffer = new byte[BUFFER_BYTES];
                for (int n; (n = body.read(buffer)) != -1; ) {
                    if (Boolean.TRUE.equals(cancelled.get(id))) return;
                    out.write(buffer, 0, n);
                    received += n;
                    long now = System.currentTimeMillis();
                    if (now - lastEvent >= PROGRESS_EVERY_MS) {
                        JSObject p = new JSObject();
                        p.put("id", id); p.put("received", received); p.put("total", total);
                        p.put("speed", (received - lastBytes) * 1000 / Math.max(1, now - lastAt));
                        notifyListeners("downloadProgress", p);
                        lastEvent = now; lastBytes = received; lastAt = now;
                    }
                }
            }
            if (total >= 0 && received < total) { error(id, "The connection ended before the download finished.", 0, false); return; }
            finish(id, location, received);
        } catch (Exception e) {
            if (!Boolean.TRUE.equals(cancelled.get(id))) error(id, "Could not reach the provider (" + e.getClass().getSimpleName() + ").", 0, false);
        } finally {
            running.remove(id);
            if (connection != null) connection.disconnect();
        }
    }

    private void finish(String id, String location, long size) {
        JSObject d = new JSObject();
        d.put("id", id); d.put("location", location); d.put("size", size);
        notifyListeners("downloadDone", d);
    }

    private void error(String id, String message, int status, boolean permanent) {
        JSObject e = new JSObject();
        e.put("id", id); e.put("message", message); e.put("status", status); e.put("permanent", permanent);
        notifyListeners("downloadError", e);
    }

    @PluginMethod
    public void cancel(PluginCall call) {
        String id = call.getString("id", "");
        cancelled.put(id, true);
        HttpURLConnection connection = running.remove(id);
        // Not on `workers`: that thread is the one blocked reading this connection.
        if (connection != null) new Thread(connection::disconnect, "relay-download-cancel").start();
        call.resolve();
    }

    @PluginMethod
    public void remove(PluginCall call) {
        String location = call.getString("location", "");
        try {
            if (location.startsWith("file:")) {
                File f = new File(location.substring(5)).getCanonicalFile();
                // Only files inside this app's download folder are deleted by path.
                if (f.getPath().startsWith(defaultDir().getCanonicalPath() + File.separator)) {
                    f.delete();
                    File parent = f.getParentFile();
                    if (parent != null && !parent.equals(defaultDir().getCanonicalFile())) { String[] left = parent.list(); if (left != null && left.length == 0) parent.delete(); }
                }
            } else if (location.startsWith("content:")) {
                Uri doc = Uri.parse(location);
                DocumentsContract.deleteDocument(resolver(), doc);
                removeEmptyShowFolder(doc);
            }
            call.resolve();
        } catch (Exception error) {
            call.reject("The file could not be deleted.");
        }
    }

    /** Deletes the per-show folder a removed episode lived in once it is empty (never the picked folder itself). */
    private void removeEmptyShowFolder(Uri doc) {
        try {
            String treeId = DocumentsContract.getTreeDocumentId(doc);
            String docId = DocumentsContract.getDocumentId(doc);
            int slash = docId.lastIndexOf('/');
            if (slash < 0) return;
            String parentId = docId.substring(0, slash);
            // Path-style IDs (external storage): only a folder strictly inside the picked one qualifies.
            if (!parentId.startsWith(treeId + "/")) return;
            Uri parent = DocumentsContract.buildDocumentUriUsingTree(doc, parentId);
            Uri children = DocumentsContract.buildChildDocumentsUriUsingTree(doc, parentId);
            try (Cursor c = resolver().query(children, new String[]{DocumentsContract.Document.COLUMN_DOCUMENT_ID}, null, null, null)) {
                if (c == null || c.getCount() > 0) return;
            }
            DocumentsContract.deleteDocument(resolver(), parent);
        } catch (Exception ignored) {
            // Leaving an empty folder behind is harmless.
        }
    }

    @PluginMethod
    public void stat(PluginCall call) {
        JSObject r = new JSObject();
        r.put("size", sizeOf(call.getString("location", "")));
        call.resolve(r);
    }

    @PluginMethod
    public void info(PluginCall call) {
        JSObject r = new JSObject();
        File dir = defaultDir();
        r.put("defaultLabel", "Relay TV (app storage)");
        r.put("defaultPath", dir.getAbsolutePath());
        try { r.put("free", new StatFs(dir.getAbsolutePath()).getAvailableBytes()); } catch (Exception e) { r.put("free", -1); }
        String tree = call.getString("tree", "");
        if (!tree.isEmpty()) r.put("treeLabel", labelOf(Uri.parse(tree)));
        call.resolve(r);
    }

    private String labelOf(Uri treeUri) {
        try {
            String docId = DocumentsContract.getTreeDocumentId(treeUri);
            int colon = docId.indexOf(':');
            String volume = colon > 0 ? docId.substring(0, colon) : docId;
            String path = colon > 0 ? docId.substring(colon + 1) : "";
            return ("primary".equals(volume) ? "Internal storage" : volume) + (path.isEmpty() ? "" : "/" + path);
        } catch (Exception e) {
            return treeUri.getLastPathSegment();
        }
    }

    // ---- folder picker (Storage Access Framework) -------------------------------------------------
    @PluginMethod
    public void pickFolder(PluginCall call) {
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION);
        startActivityForResult(call, intent, "pickFolderResult");
    }

    @ActivityCallback
    private void pickFolderResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        Intent data = result.getData();
        if (data == null || data.getData() == null) { call.resolve(new JSObject()); return; }
        Uri tree = data.getData();
        try {
            resolver().takePersistableUriPermission(tree, Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
        } catch (SecurityException e) {
            call.reject("Relay could not get permission to save in that folder.");
            return;
        }
        JSObject r = new JSObject();
        r.put("tree", tree.toString());
        r.put("label", labelOf(tree));
        call.resolve(r);
    }

    // ---- loopback server: offline playback (/d/) and live streams for mpegts.js (/p/, see LiveProxy) ---
    /** Per-run secret in live proxy paths, so other apps on the device cannot use the proxy. */
    private final String liveSecret = UUID.randomUUID().toString().replace("-", "");

    /** Base URL for live streams: append "?u=" + the encoded provider stream URL. */
    @PluginMethod
    public void liveBase(PluginCall call) {
        try {
            ensureServer();
            JSObject r = new JSObject();
            r.put("base", "http://127.0.0.1:" + server.getLocalPort() + "/p/" + liveSecret + "/live.ts");
            call.resolve(r);
        } catch (IOException e) {
            call.reject("Live playback could not start.");
        }
    }

    @PluginMethod
    public void playUrl(PluginCall call) {
        String location = call.getString("location", "");
        if (sizeOf(location) < 0) { call.reject("The downloaded file is missing."); return; }
        try {
            ensureServer();
            String token = UUID.randomUUID().toString().replace("-", "");
            served.put(token, location);
            String name = call.getString("name", "video.mp4");
            JSObject r = new JSObject();
            r.put("url", "http://127.0.0.1:" + server.getLocalPort() + "/d/" + token + "/" + Uri.encode(sanitize(name)));
            call.resolve(r);
        } catch (IOException e) {
            call.reject("Offline playback could not start.");
        }
    }

    private synchronized void ensureServer() throws IOException {
        if (server != null && !server.isClosed()) return;
        server = new ServerSocket(0, 16, InetAddress.getByName("127.0.0.1"));
        Thread accept = new Thread(() -> {
            while (server != null && !server.isClosed()) {
                try { Socket socket = server.accept(); new Thread(() -> serve(socket)).start(); } catch (IOException e) { break; }
            }
        }, "relay-offline-server");
        accept.setDaemon(true);
        accept.start();
    }

    private void serve(Socket socket) {
        try (Socket s = socket; OutputStream out = s.getOutputStream()) {
            BufferedReader reader = new BufferedReader(new InputStreamReader(s.getInputStream(), StandardCharsets.ISO_8859_1));
            String request = reader.readLine();
            if (request == null) return;
            String range = null;
            for (String line; (line = reader.readLine()) != null && !line.isEmpty(); ) if (line.toLowerCase().startsWith("range:")) range = line.substring(6).trim();
            String[] parts = request.split(" ");
            boolean head = parts[0].equals("HEAD");
            String[] path = parts.length > 1 ? parts[1].split("[/?]") : new String[0];
            if (path.length > 2 && path[1].equals("p")) {
                if (!path[2].equals(liveSecret)) { out.write("HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".getBytes(StandardCharsets.ISO_8859_1)); return; }
                LiveProxy.relay(queryParam(parts[1], "u"), "drop".equals(queryParam(parts[1], "dolby")), out);
                return;
            }
            String location = path.length > 2 && path[1].equals("d") ? served.get(path[2]) : null;
            long size = location != null ? sizeOf(location) : -1;
            if (size < 0) { out.write("HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".getBytes(StandardCharsets.ISO_8859_1)); return; }
            long start = 0, end = size - 1;
            boolean partial = false;
            if (range != null && range.startsWith("bytes=")) {
                String[] r = range.substring(6).split("-", 2);
                try {
                    if (r[0].isEmpty()) { start = Math.max(0, size - Long.parseLong(r[1])); }
                    else { start = Long.parseLong(r[0]); if (r.length > 1 && !r[1].isEmpty()) end = Math.min(Long.parseLong(r[1]), size - 1); }
                    partial = true;
                } catch (NumberFormatException ignored) { }
                if (start >= size || end < start) { out.write(("HTTP/1.1 416 Range Not Satisfiable\r\nContent-Range: bytes */" + size + "\r\nConnection: close\r\n\r\n").getBytes(StandardCharsets.ISO_8859_1)); return; }
            }
            String type = location.toLowerCase().endsWith(".mkv") ? "video/x-matroska" : location.toLowerCase().endsWith(".ts") ? "video/mp2t" : "video/mp4";
            String headersOut = (partial ? "HTTP/1.1 206 Partial Content\r\n" : "HTTP/1.1 200 OK\r\n")
                + "Content-Type: " + type + "\r\nAccept-Ranges: bytes\r\nContent-Length: " + (end - start + 1) + "\r\n"
                + (partial ? "Content-Range: bytes " + start + "-" + end + "/" + size + "\r\n" : "") + "Cache-Control: no-store\r\nConnection: close\r\n\r\n";
            out.write(headersOut.getBytes(StandardCharsets.ISO_8859_1));
            if (head) return;
            try (InputStream in = openForRead(location, start)) {
                byte[] buffer = new byte[BUFFER_BYTES];
                long left = end - start + 1;
                for (int n; left > 0 && (n = in.read(buffer, 0, (int) Math.min(buffer.length, left))) != -1; ) { out.write(buffer, 0, n); left -= n; }
            }
        } catch (IOException ignored) {
            // The player closed the connection (seek or close): nothing to report.
        }
    }

    private static String queryParam(String target, String name) {
        int q = target.indexOf('?');
        if (q < 0) return null;
        for (String pair : target.substring(q + 1).split("&")) {
            int eq = pair.indexOf('=');
            if (eq > 0 && pair.substring(0, eq).equals(name)) return Uri.decode(pair.substring(eq + 1));
        }
        return null;
    }

    @Override
    protected void handleOnDestroy() {
        try { if (server != null) server.close(); } catch (IOException ignored) { }
        workers.shutdownNow();
    }
}
