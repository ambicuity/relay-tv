package com.relaytv.mobile;

import android.net.Uri;

import androidx.annotation.NonNull;
import androidx.annotation.OptIn;
import androidx.media3.common.C;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.datasource.DataSource;
import androidx.media3.datasource.DataSpec;
import androidx.media3.datasource.HttpDataSource;
import androidx.media3.datasource.TransferListener;
import androidx.media3.exoplayer.upstream.DefaultLoadErrorHandlingPolicy;
import androidx.media3.exoplayer.upstream.LoadErrorHandlingPolicy;

import java.io.IOException;
import java.io.InterruptedIOException;
import java.util.List;
import java.util.Map;

/**
 * Accounts with one connection answer "busy" (406 and others) for a moment after the previous stream closed,
 * which every jump in a film runs into. Waits here, inside the connection: when an open fails, Media3 goes
 * back to where it was before the jump and would close and reopen for ever.
 */
@OptIn(markerClass = UnstableApi.class)
final class PatientDataSource implements DataSource {
    static final int TRIES = 12;
    static final int TRIES_REFUSED = 3; // 403 is mostly a real refusal (expired account), sometimes "busy"
    static final long WAIT_MS = 500;
    /** Once the wait here is over, Media3's own retries would only repeat it. */
    static final LoadErrorHandlingPolicy POLICY = new DefaultLoadErrorHandlingPolicy() {
        @Override
        public long getRetryDelayMsFor(@NonNull LoadErrorInfo info) {
            boolean isBusy = info.exception instanceof HttpDataSource.InvalidResponseCodeException && isBusy(((HttpDataSource.InvalidResponseCodeException) info.exception).responseCode);
            return isBusy ? C.TIME_UNSET : super.getRetryDelayMsFor(info);
        }
    };

    private final DataSource source;

    private PatientDataSource(DataSource source) { this.source = source; }

    static DataSource.Factory around(DataSource.Factory factory) { return () -> new PatientDataSource(factory.createDataSource()); }

    /** Answers that pass by themselves; a refused login or a missing file does not. */
    static boolean isBusy(int status) { return status == 403 || status == 406 || status == 423 || status == 429 || status == 458 || status == 503; }

    static int triesFor(int status) { return status == 403 ? TRIES_REFUSED : isBusy(status) ? TRIES : 1; }

    @Override
    public long open(@NonNull DataSpec spec) throws IOException {
        for (int attempt = 1; ; attempt++) {
            try {
                return source.open(spec);
            } catch (HttpDataSource.InvalidResponseCodeException e) {
                if (attempt >= triesFor(e.responseCode)) throw e;
                source.close();
            }
            try {
                Thread.sleep(WAIT_MS);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt(); // closed or moved on while waiting
                throw new InterruptedIOException();
            }
        }
    }

    @Override public int read(@NonNull byte[] buffer, int offset, int length) throws IOException { return source.read(buffer, offset, length); }
    @Override public void addTransferListener(@NonNull TransferListener listener) { source.addTransferListener(listener); }
    @Override public Uri getUri() { return source.getUri(); }
    @NonNull @Override public Map<String, List<String>> getResponseHeaders() { return source.getResponseHeaders(); }
    @Override public void close() throws IOException { source.close(); }
}
