package com.relaytv.mobile;

import android.content.Context;
import android.content.SharedPreferences;
import android.os.Build;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.NetworkInterface;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.Collections;
import java.util.Locale;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Phone-as-remote on a TV (shell/remote.js, shell/remote-ui.js). A small HTTP service on the local
 * network, running while the app is open on the TV once a phone has been paired (or while the pairing
 * screen is open). A phone pairs once with the 6-digit code shown on the TV and receives a random
 * token; the TV keeps only the token's SHA-256. Commands are forwarded to the page as "command" events,
 * which apply them as the remote's own keys. Plain HTTP on the private LAN, like Send to TV.
 */
@CapacitorPlugin(name = "RelayRemote")
public class RelayRemotePlugin extends Plugin {
    private static final int PREFERRED_PORT = 47820;
    private static final int MAX_BODY_BYTES = 8 * 1024;
    private static final int MAX_WRONG_CODES = 5;
    private static final int MAX_DEVICES = 8;
    private static final long PAIRING_MS = 5 * 60 * 1000;
    private static final int SOCKET_TIMEOUT_MS = 8_000;
    private static final int MAX_COMMANDS_PER_SECOND = 30;
    private static final String PREFS = "relay_remote";

    private final SecureRandom random = new SecureRandom();
    private ServerSocket server;
    private String pairingCode;
    private long pairingUntil;
    private int wrongCodes;
    private String stateJson = "{}";
    private long windowStart;
    private int windowCount;

    @PluginMethod
    public void start(PluginCall call) {
        try {
            int port = ensureServer();
            call.resolve(info(port));
        } catch (IOException e) {
            call.reject("The remote service could not start on this TV.");
        }
    }

    @PluginMethod
    public void openPairing(PluginCall call) {
        try {
            int port = ensureServer();
            synchronized (this) {
                pairingCode = String.format(Locale.US, "%06d", random.nextInt(1_000_000));
                pairingUntil = System.currentTimeMillis() + PAIRING_MS;
                wrongCodes = 0;
            }
            JSObject out = info(port);
            out.put("code", pairingCode);
            out.put("expiresAt", pairingUntil);
            call.resolve(out);
        } catch (IOException e) {
            call.reject("The remote service could not start on this TV.");
        }
    }

    @PluginMethod
    public void closePairing(PluginCall call) {
        synchronized (this) { pairingCode = null; pairingUntil = 0; }
        if (devices().length() == 0) stopServer();
        call.resolve();
    }

    @PluginMethod
    public void list(PluginCall call) {
        JSONArray all = devices();
        JSArray out = new JSArray();
        for (int i = 0; i < all.length(); i++) {
            JSONObject d = all.optJSONObject(i);
            if (d == null) continue;
            JSObject o = new JSObject();
            o.put("id", d.optString("id"));
            o.put("name", d.optString("name"));
            o.put("pairedAt", d.optLong("pairedAt"));
            out.put(o);
        }
        JSObject res = new JSObject();
        res.put("devices", out);
        res.put("running", server != null);
        call.resolve(res);
    }

    @PluginMethod
    public void forget(PluginCall call) {
        String id = call.getString("id", "");
        JSONArray all = devices(), kept = new JSONArray();
        for (int i = 0; i < all.length(); i++) {
            JSONObject d = all.optJSONObject(i);
            if (d != null && !d.optString("id").equals(id)) kept.put(d);
        }
        saveDevices(kept);
        // The service keeps running until the app closes, so a removed phone hears "pair again" (401).
        call.resolve();
    }

    /** What the phone shows as "now playing" (title, sub, playing, live). */
    @PluginMethod
    public void setState(PluginCall call) {
        JSObject s = new JSObject();
        s.put("title", clip(call.getString("title", ""), 120));
        s.put("sub", clip(call.getString("sub", ""), 120));
        s.put("playing", Boolean.TRUE.equals(call.getBoolean("playing", false)));
        s.put("live", Boolean.TRUE.equals(call.getBoolean("live", false)));
        synchronized (this) { stateJson = s.toString(); }
        call.resolve();
    }

    @PluginMethod
    public void stop(PluginCall call) {
        stopServer();
        call.resolve();
    }

    @Override
    protected void handleOnDestroy() {
        stopServer();
    }

    // ---- server ------------------------------------------------------------------------------------
    private synchronized int ensureServer() throws IOException {
        if (server != null && !server.isClosed()) return server.getLocalPort();
        ServerSocket socket = new ServerSocket();
        socket.setReuseAddress(true);
        try {
            socket.bind(new InetSocketAddress(InetAddress.getByName("0.0.0.0"), PREFERRED_PORT), 16);
        } catch (IOException busy) {
            socket.close();
            socket = new ServerSocket();
            socket.setReuseAddress(true);
            socket.bind(new InetSocketAddress(InetAddress.getByName("0.0.0.0"), 0), 16);
        }
        server = socket;
        final ServerSocket s = socket;
        Thread accept = new Thread(() -> acceptLoop(s), "relay-remote-server");
        accept.setDaemon(true);
        accept.start();
        return socket.getLocalPort();
    }

    private synchronized void stopServer() {
        if (server != null) { try { server.close(); } catch (IOException ignored) { } }
        server = null;
    }

    private void acceptLoop(ServerSocket socket) {
        while (!socket.isClosed()) {
            try {
                Socket client = socket.accept();
                new Thread(() -> serve(client), "relay-remote-request").start();
            } catch (IOException e) {
                break;
            }
        }
    }

    private void serve(Socket socket) {
        try (Socket s = socket; InputStream in = s.getInputStream(); OutputStream out = s.getOutputStream()) {
            s.setSoTimeout(SOCKET_TIMEOUT_MS);
            String head = readHead(in);
            if (head == null) return;
            String[] lines = head.split("\r\n");
            String[] request = lines[0].split(" ");
            if (request.length < 2) { respond(out, 400, "{\"ok\":false,\"error\":\"Bad request\"}"); return; }
            String method = request[0], path = request[1];
            if (method.equals("OPTIONS")) { respond(out, 204, ""); return; }
            if (!method.equals("POST")) { respond(out, 404, "{\"ok\":false,\"error\":\"Not found\"}"); return; }
            int length = 0;
            for (String line : lines) {
                int colon = line.indexOf(':');
                if (colon > 0 && line.substring(0, colon).trim().equalsIgnoreCase("content-length")) {
                    try { length = Integer.parseInt(line.substring(colon + 1).trim()); } catch (NumberFormatException e) { length = -1; }
                }
            }
            if (length < 0 || length > MAX_BODY_BYTES) { respond(out, 413, "{\"ok\":false,\"error\":\"Too large\"}"); return; }
            JSONObject body;
            try { body = new JSONObject(new String(readBody(in, length), StandardCharsets.UTF_8)); }
            catch (Exception e) { respond(out, 400, "{\"ok\":false,\"error\":\"The request could not be read.\"}"); return; }
            if (path.equals("/remote/pair")) { pair(out, body); return; }
            if (deviceFor(body.optString("token", "")) == null) { respond(out, 401, "{\"ok\":false,\"error\":\"This phone is not paired with the TV. Pair it again.\"}"); return; }
            if (path.equals("/remote/cmd")) {
                if (!allowCommand()) { respond(out, 429, "{\"ok\":false,\"error\":\"Too many commands.\"}"); return; }
                JSONObject cmd = body.optJSONObject("cmd");
                if (cmd == null) { respond(out, 400, "{\"ok\":false,\"error\":\"No command.\"}"); return; }
                JSObject event = new JSObject();
                event.put("cmd", cmd.toString());
                notifyListeners("command", event);
                respond(out, 200, "{\"ok\":true}");
                return;
            }
            if (path.equals("/remote/state")) {
                String state;
                synchronized (this) { state = stateJson; }
                respond(out, 200, "{\"ok\":true,\"state\":" + state + "}");
                return;
            }
            respond(out, 404, "{\"ok\":false,\"error\":\"Not found\"}");
        } catch (IOException ignored) {
            // The phone went away.
        }
    }

    private void pair(OutputStream out, JSONObject body) throws IOException {
        String code = body.optString("code", "").trim();
        boolean open, matches;
        synchronized (this) {
            open = pairingCode != null && System.currentTimeMillis() < pairingUntil;
            matches = open && MessageDigest.isEqual(pairingCode.getBytes(StandardCharsets.UTF_8), code.getBytes(StandardCharsets.UTF_8));
            if (open && !matches && ++wrongCodes >= MAX_WRONG_CODES) { pairingCode = null; pairingUntil = 0; }
        }
        if (!open) { respond(out, 403, "{\"ok\":false,\"error\":\"Open Phone remote ▸ Pair a phone on the TV first.\"}"); return; }
        if (!matches) { respond(out, 403, "{\"ok\":false,\"error\":\"That code does not match the one on the TV.\"}"); return; }
        byte[] raw = new byte[32];
        random.nextBytes(raw);
        String token = hex(raw);
        JSONArray all = devices(), next = new JSONArray();
        JSONObject device = new JSONObject();
        try {
            device.put("id", hex(java.util.Arrays.copyOf(raw, 6)));
            device.put("name", clip(body.optString("name", "Phone").replaceAll("[\\p{Cntrl}<>]", ""), 40));
            device.put("hash", sha256(token));
            device.put("pairedAt", System.currentTimeMillis());
        } catch (Exception e) { respond(out, 500, "{\"ok\":false,\"error\":\"Pairing failed.\"}"); return; }
        next.put(device);
        for (int i = 0; i < all.length() && next.length() < MAX_DEVICES; i++) next.put(all.optJSONObject(i));
        saveDevices(next);
        synchronized (this) { pairingCode = null; pairingUntil = 0; }
        JSObject event = new JSObject();
        event.put("name", device.optString("name"));
        notifyListeners("paired", event);
        JSONObject res = new JSONObject();
        try { res.put("ok", true); res.put("token", token); res.put("tv", tvName()); } catch (Exception ignored) { }
        respond(out, 200, res.toString());
    }

    private synchronized boolean allowCommand() {
        long now = System.currentTimeMillis();
        if (now - windowStart >= 1000) { windowStart = now; windowCount = 0; }
        return ++windowCount <= MAX_COMMANDS_PER_SECOND;
    }

    private JSONObject deviceFor(String token) {
        if (token == null || token.length() < 32) return null;
        String hash = sha256(token);
        JSONArray all = devices();
        for (int i = 0; i < all.length(); i++) {
            JSONObject d = all.optJSONObject(i);
            if (d != null && MessageDigest.isEqual(d.optString("hash").getBytes(StandardCharsets.UTF_8), hash.getBytes(StandardCharsets.UTF_8))) return d;
        }
        return null;
    }

    private JSONArray devices() {
        try { return new JSONArray(prefs().getString("devices", "[]")); } catch (Exception e) { return new JSONArray(); }
    }
    private void saveDevices(JSONArray list) { prefs().edit().putString("devices", list.toString()).apply(); }
    private SharedPreferences prefs() { return getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE); }

    private JSObject info(int port) {
        JSObject out = new JSObject();
        out.put("address", lanAddress());
        out.put("port", port);
        out.put("name", tvName());
        return out;
    }
    private static String tvName() { String m = Build.MODEL == null ? "" : Build.MODEL.trim(); return m.isEmpty() ? "TV" : clip(m, 40); }
    private static String clip(String s, int max) { s = s == null ? "" : s.trim(); return s.length() > max ? s.substring(0, max) : s; }

    private static String sha256(String text) {
        try { return hex(MessageDigest.getInstance("SHA-256").digest(text.getBytes(StandardCharsets.UTF_8))); }
        catch (Exception e) { return ""; }
    }
    private static String hex(byte[] bytes) {
        StringBuilder sb = new StringBuilder();
        for (byte b : bytes) sb.append(String.format(Locale.US, "%02x", b));
        return sb.toString();
    }

    private static String readHead(InputStream in) throws IOException {
        ByteArrayOutputStream buf = new ByteArrayOutputStream();
        int matched = 0;
        while (buf.size() < 8 * 1024) {
            int b = in.read();
            if (b < 0) return null;
            buf.write(b);
            matched = (b == '\r' && (matched == 0 || matched == 2)) || (b == '\n' && (matched == 1 || matched == 3)) ? matched + 1 : 0;
            if (matched == 4) return new String(buf.toByteArray(), StandardCharsets.ISO_8859_1);
        }
        return null;
    }
    private static byte[] readBody(InputStream in, int length) throws IOException {
        byte[] body = new byte[length];
        int read = 0;
        while (read < length) { int n = in.read(body, read, length - read); if (n < 0) break; read += n; }
        return body;
    }
    private static void respond(OutputStream out, int status, String body) throws IOException {
        byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
        String reason = status == 200 ? "OK" : status == 204 ? "No Content" : status == 401 ? "Unauthorized" : status == 403 ? "Forbidden" : status == 404 ? "Not Found" : status == 413 ? "Payload Too Large" : status == 429 ? "Too Many Requests" : status == 500 ? "Internal Server Error" : "Bad Request";
        // CORS: a phone browser (or the web build) may call from another origin; every call needs a token.
        String head = "HTTP/1.1 " + status + " " + reason + "\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: " + bytes.length
            + "\r\nAccess-Control-Allow-Origin: *\r\nAccess-Control-Allow-Methods: POST, OPTIONS\r\nAccess-Control-Allow-Headers: Content-Type\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nConnection: close\r\n\r\n";
        out.write(head.getBytes(StandardCharsets.ISO_8859_1));
        out.write(bytes);
        out.flush();
    }
    private static String lanAddress() {
        try {
            for (NetworkInterface nif : Collections.list(NetworkInterface.getNetworkInterfaces())) {
                if (!nif.isUp() || nif.isLoopback() || nif.isVirtual()) continue;
                for (InetAddress addr : Collections.list(nif.getInetAddresses())) {
                    if (addr instanceof Inet4Address && addr.isSiteLocalAddress()) return addr.getHostAddress();
                }
            }
        } catch (Exception ignored) { }
        return null;
    }
}
