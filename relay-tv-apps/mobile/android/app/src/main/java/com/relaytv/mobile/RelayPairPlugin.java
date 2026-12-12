package com.relaytv.mobile;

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

/**
 * "Set up from phone or computer" on a TV (shell/pair-ui.js): a short-lived HTTP server on the local
 * network. GET / serves the setup page (www/pair.html) for any phone or desktop browser; POST /pair with
 * the one-time code delivers a setup bundle (playlist connection and synced settings) to the app.
 * The server only runs while the pairing screen is open, accepts the code a few times at most, and
 * stops after a successful transfer or ten minutes.
 */
@CapacitorPlugin(name = "RelayPair")
public class RelayPairPlugin extends Plugin {
    private static final int MAX_BODY_BYTES = 1024 * 1024;
    private static final int MAX_WRONG_CODES = 5;
    private static final long LIFETIME_MS = 10 * 60 * 1000;
    private static final int SOCKET_TIMEOUT_MS = 15_000;

    private final SecureRandom random = new SecureRandom();
    private ServerSocket server;
    private String code;
    private long expiresAt;
    private int wrongCodes;

    @PluginMethod
    public void start(PluginCall call) {
        stopServer(null);
        String address = lanAddress();
        if (address == null) { call.reject("This TV is not connected to a local network."); return; }
        try {
            ServerSocket socket = new ServerSocket();
            socket.setReuseAddress(true);
            socket.bind(new InetSocketAddress(InetAddress.getByName("0.0.0.0"), 0), 8);
            synchronized (this) {
                server = socket;
                code = String.format(Locale.US, "%06d", random.nextInt(1_000_000));
                expiresAt = System.currentTimeMillis() + LIFETIME_MS;
                wrongCodes = 0;
            }
            Thread accept = new Thread(() -> acceptLoop(socket), "relay-pair-server");
            accept.setDaemon(true);
            accept.start();
            JSObject out = new JSObject();
            out.put("address", address);
            out.put("port", socket.getLocalPort());
            out.put("code", code);
            out.put("expiresAt", expiresAt);
            call.resolve(out);
        } catch (IOException e) {
            call.reject("The setup service could not start on this TV.");
        }
    }

    @PluginMethod
    public void stop(PluginCall call) {
        stopServer(null);
        call.resolve();
    }

    @Override
    protected void handleOnDestroy() {
        stopServer(null);
    }

    private void acceptLoop(ServerSocket socket) {
        while (!socket.isClosed()) {
            try {
                Socket client = socket.accept();
                new Thread(() -> serve(client), "relay-pair-request").start();
            } catch (IOException e) {
                break;
            }
            if (System.currentTimeMillis() > expiresAt) stopServer("expired");
        }
    }

    private void serve(Socket socket) {
        try (Socket s = socket; InputStream in = s.getInputStream(); OutputStream out = s.getOutputStream()) {
            s.setSoTimeout(SOCKET_TIMEOUT_MS);
            String head = readHead(in);
            if (head == null) return;
            String[] lines = head.split("\r\n");
            String[] request = lines[0].split(" ");
            if (request.length < 2) { respond(out, 400, "text/plain", "Bad request"); return; }
            String method = request[0], path = request[1];
            int length = 0;
            for (String line : lines) {
                int colon = line.indexOf(':');
                if (colon > 0 && line.substring(0, colon).trim().equalsIgnoreCase("content-length")) {
                    try { length = Integer.parseInt(line.substring(colon + 1).trim()); } catch (NumberFormatException e) { length = -1; }
                }
            }
            if (System.currentTimeMillis() > expiresAt) { respond(out, 410, "application/json", "{\"ok\":false,\"error\":\"This setup code has expired. Open the setup screen on the TV again.\"}"); stopServer("expired"); return; }
            if (method.equals("GET") && (path.equals("/") || path.startsWith("/?"))) { respond(out, 200, "text/html; charset=utf-8", page()); return; }
            if (method.equals("POST") && path.equals("/pair")) {
                if (length < 0 || length > MAX_BODY_BYTES) { respond(out, 413, "application/json", "{\"ok\":false,\"error\":\"The setup data is too large.\"}"); return; }
                byte[] body = readBody(in, length);
                String json = new String(body, StandardCharsets.UTF_8);
                JSObject message;
                try { message = new JSObject(json); } catch (Exception e) { respond(out, 400, "application/json", "{\"ok\":false,\"error\":\"The setup data could not be read.\"}"); return; }
                if (!codeMatches(message.optString("code", ""))) {
                    boolean exhausted;
                    synchronized (this) { wrongCodes++; exhausted = wrongCodes >= MAX_WRONG_CODES; }
                    respond(out, 403, "application/json", "{\"ok\":false,\"error\":\"That code does not match the one on the TV.\"}");
                    if (exhausted) stopServer("attempts");
                    return;
                }
                Object bundle = message.opt("bundle");
                if (bundle == null) { respond(out, 400, "application/json", "{\"ok\":false,\"error\":\"No setup data was sent.\"}"); return; }
                JSObject event = new JSObject();
                event.put("bundle", bundle.toString());
                notifyListeners("received", event);
                respond(out, 200, "application/json", "{\"ok\":true}");
                stopServer(null); // one transfer per code
                return;
            }
            respond(out, 404, "text/plain", "Not found");
        } catch (IOException ignored) {
            // The sender went away: nothing to report.
        }
    }

    private synchronized boolean codeMatches(String candidate) {
        if (code == null) return false;
        return MessageDigest.isEqual(code.getBytes(StandardCharsets.UTF_8), String.valueOf(candidate).trim().getBytes(StandardCharsets.UTF_8));
    }

    private void stopServer(String reason) {
        ServerSocket socket;
        synchronized (this) { socket = server; server = null; code = null; }
        if (socket != null) {
            try { socket.close(); } catch (IOException ignored) { }
            if (reason != null) {
                JSObject event = new JSObject();
                event.put("reason", reason);
                notifyListeners("stopped", event);
            }
        }
    }

    // Request line and headers, up to the blank line (ISO-8859-1, at most 16 KB).
    private static String readHead(InputStream in) throws IOException {
        ByteArrayOutputStream buf = new ByteArrayOutputStream();
        int matched = 0;
        while (buf.size() < 16 * 1024) {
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
        while (read < length) {
            int n = in.read(body, read, length - read);
            if (n < 0) break;
            read += n;
        }
        return body;
    }

    private static void respond(OutputStream out, int status, String type, String body) throws IOException {
        byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
        String reason = status == 200 ? "OK" : status == 404 ? "Not Found" : status == 403 ? "Forbidden" : status == 410 ? "Gone" : status == 413 ? "Payload Too Large" : "Bad Request";
        String head = "HTTP/1.1 " + status + " " + reason + "\r\nContent-Type: " + type + "\r\nContent-Length: " + bytes.length
            + "\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nConnection: close\r\n\r\n";
        out.write(head.getBytes(StandardCharsets.ISO_8859_1));
        out.write(bytes);
        out.flush();
    }

    private String page() {
        try (InputStream in = getContext().getAssets().open("public/pair.html")) {
            ByteArrayOutputStream buf = new ByteArrayOutputStream();
            byte[] chunk = new byte[8192];
            for (int n; (n = in.read(chunk)) > 0; ) buf.write(chunk, 0, n);
            return new String(buf.toByteArray(), StandardCharsets.UTF_8);
        } catch (IOException e) {
            return "<!doctype html><title>Relay TV</title><p>The setup page is missing from this build.</p>";
        }
    }

    // The TV's IPv4 address on the local network (Wi-Fi or Ethernet).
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
