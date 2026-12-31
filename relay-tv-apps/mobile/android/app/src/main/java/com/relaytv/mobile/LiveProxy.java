package com.relaytv.mobile;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;

/**
 * Relays a provider's live MPEG-TS stream to the WebView from the loopback server. Provider stream
 * hosts send no CORS headers, so the WebView's fetch() (used by mpegts.js) could not read them
 * directly; mpegts.js plays through MSE, which decodes HEVC on devices whose WebView HLS player shows
 * no HEVC picture. The upstream connection closes as soon as the player disconnects: the account
 * usually allows a single stream. Also relays pictures from servers without a name (shell/art-url.js),
 * which the WebView refuses to load itself.
 */
final class LiveProxy {
    private static final int BUFFER_BYTES = 64 * 1024;
    private static final int MAX_REDIRECTS = 5;
    private static final int CONNECT_TIMEOUT_MS = 15000;
    private static final int READ_TIMEOUT_MS = 30000;
    private static final String USER_AGENT = "RelayTV/2.0";

    private LiveProxy() { }

    /** dropDolby: remove AC-3/E-AC-3 audio on the way (see TsAudioFilter). */
    static void relay(String target, boolean dropDolby, OutputStream out) throws IOException {
        if (target == null || !(target.startsWith("http://") || target.startsWith("https://"))) {
            out.write(head(400, "text/plain", "Bad stream URL").getBytes(StandardCharsets.ISO_8859_1));
            return;
        }
        HttpURLConnection connection = null;
        boolean started = false;
        try {
            URL current = new URL(target);
            int status;
            // Follow redirects ourselves: HttpURLConnection will not switch between http and https.
            for (int hop = 0; ; hop++) {
                connection = (HttpURLConnection) current.openConnection();
                connection.setInstanceFollowRedirects(false);
                connection.setConnectTimeout(CONNECT_TIMEOUT_MS);
                connection.setReadTimeout(READ_TIMEOUT_MS);
                connection.setRequestProperty("User-Agent", USER_AGENT);
                status = connection.getResponseCode();
                if (status < 300 || status >= 400 || hop >= MAX_REDIRECTS) break;
                String location = connection.getHeaderField("Location");
                if (location == null) break;
                current = new URL(current, location);
                connection.disconnect();
            }
            String type = connection.getContentType() != null ? connection.getContentType() : "video/mp2t";
            if (status >= 400) {
                started = true;
                // The provider refused (e.g. 406 while the account's one stream is busy): pass the status on.
                out.write(head(status, "text/plain", "").getBytes(StandardCharsets.ISO_8859_1));
                return;
            }
            started = true;
            out.write(head(200, type, null).getBytes(StandardCharsets.ISO_8859_1));
            out.flush();
            TsAudioFilter filter = dropDolby ? new TsAudioFilter() : null;
            try (InputStream in = connection.getInputStream()) {
                byte[] buffer = new byte[BUFFER_BYTES];
                for (int n; (n = in.read(buffer)) != -1; ) {
                    if (filter != null) filter.write(buffer, n, out); else out.write(buffer, 0, n);
                    out.flush();
                }
            }
        } catch (IOException error) {
            // Reaching the provider failed before any bytes were sent: report it; otherwise the player
            // closed the connection (channel change, player closed) and the stream simply ends.
            if (!started) out.write(head(502, "text/plain", "").getBytes(StandardCharsets.ISO_8859_1));
        } finally {
            if (connection != null) connection.disconnect();
        }
    }

    /** Response head; a null body means a streamed body that ends when the connection closes. */
    private static String head(int status, String type, String body) {
        String reason = status == 200 ? "OK" : status == 400 ? "Bad Request" : status == 502 ? "Bad Gateway" : "Error";
        return "HTTP/1.1 " + status + " " + reason + "\r\n"
            + "Content-Type: " + type + "\r\n"
            + "Access-Control-Allow-Origin: *\r\n"
            + "Cache-Control: " + (type.startsWith("image/") ? "max-age=86400" : "no-store") + "\r\n"
            + (body != null ? "Content-Length: " + body.getBytes(StandardCharsets.ISO_8859_1).length + "\r\n" : "")
            + "Connection: close\r\n\r\n"
            + (body != null ? body : "");
    }
}
