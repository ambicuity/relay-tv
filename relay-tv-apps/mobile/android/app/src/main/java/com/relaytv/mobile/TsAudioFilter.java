package com.relaytv.mobile;

import java.io.IOException;
import java.io.OutputStream;
import java.util.HashSet;
import java.util.Set;

/**
 * Removes Dolby audio (AC-3 / E-AC-3) from a live MPEG-TS stream: its entries are cut from the
 * program map table (with a recomputed CRC) and its packets are dropped. Android's WebView cannot
 * decode Dolby audio through MSE, and mpegts.js fails the whole stream when it meets it; without it
 * the picture plays, and any other audio track (e.g. AAC) becomes the one that is heard.
 */
final class TsAudioFilter {
    private static final int PACKET = 188;
    private static final int SYNC = 0x47;
    private static final int PAT_PID = 0;
    private static final int STREAM_AC3 = 0x81, STREAM_EAC3 = 0x87, STREAM_PRIVATE = 0x06;
    private static final int DESCRIPTOR_AC3 = 0x6A, DESCRIPTOR_EAC3 = 0x7A, DESCRIPTOR_REGISTRATION = 0x05;

    private final byte[] carry = new byte[PACKET];
    private int carried = 0;
    private int pmtPid = -1;
    private final Set<Integer> dropped = new HashSet<>();

    /** Filters the next chunk of the stream (any size) and writes whole packets to out. */
    void write(byte[] buf, int len, OutputStream out) throws IOException {
        int i = 0;
        if (carried > 0) {
            int need = Math.min(PACKET - carried, len);
            System.arraycopy(buf, 0, carry, carried, need);
            carried += need;
            i = need;
            if (carried < PACKET) return;
            packet(carry, 0, out);
            carried = 0;
        }
        while (i < len) {
            if ((buf[i] & 0xFF) != SYNC) { i++; continue; } // resynchronise on the next sync byte
            if (len - i < PACKET) { System.arraycopy(buf, i, carry, 0, len - i); carried = len - i; return; }
            packet(buf, i, out);
            i += PACKET;
        }
    }

    private void packet(byte[] p, int at, OutputStream out) throws IOException {
        int pid = ((p[at + 1] & 0x1F) << 8) | (p[at + 2] & 0xFF);
        if (dropped.contains(pid)) return;
        boolean start = (p[at + 1] & 0x40) != 0;
        int payload = payloadOffset(p, at);
        if (start && payload > 0) {
            if (pid == PAT_PID) readPat(p, at + payload);
            else if (pid == pmtPid) {
                byte[] copy = new byte[PACKET];
                System.arraycopy(p, at, copy, 0, PACKET);
                if (rewritePmt(copy, payload)) { out.write(copy); return; }
            }
        }
        out.write(p, at, PACKET);
    }

    /** Offset of the payload inside the packet, or -1 when the packet carries none. */
    private static int payloadOffset(byte[] p, int at) {
        int control = (p[at + 3] >> 4) & 0x3;
        if ((control & 0x1) == 0) return -1;
        int offset = 4 + ((control & 0x2) != 0 ? 1 + (p[at + 4] & 0xFF) : 0);
        return offset < PACKET ? offset : -1;
    }

    private void readPat(byte[] p, int payload) {
        int s = payload + 1 + (p[payload] & 0xFF); // pointer field
        if (s + 8 > p.length || (p[s] & 0xFF) != 0x00) return;
        int end = Math.min(s + 3 + (((p[s + 1] & 0x0F) << 8) | (p[s + 2] & 0xFF)) - 4, p.length);
        for (int i = s + 8; i + 4 <= end; i += 4) {
            int program = ((p[i] & 0xFF) << 8) | (p[i + 1] & 0xFF);
            if (program != 0) { pmtPid = ((p[i + 2] & 0x1F) << 8) | (p[i + 3] & 0xFF); return; }
        }
    }

    /** Cuts Dolby audio entries from a PMT that fits in this packet; true when the packet changed. */
    private boolean rewritePmt(byte[] p, int payload) {
        int s = payload + 1 + (p[payload] & 0xFF);
        if (s + 12 > PACKET || (p[s] & 0xFF) != 0x02) return false;
        int sectionLength = ((p[s + 1] & 0x0F) << 8) | (p[s + 2] & 0xFF);
        int end = s + 3 + sectionLength - 4; // first CRC byte
        if (end + 4 > PACKET) return false; // a PMT spanning packets is left alone
        int write = s + 12 + (((p[s + 10] & 0x0F) << 8) | (p[s + 11] & 0xFF));
        int read = write;
        boolean changed = false;
        while (read + 5 <= end) {
            int type = p[read] & 0xFF;
            int esPid = ((p[read + 1] & 0x1F) << 8) | (p[read + 2] & 0xFF);
            int infoLength = ((p[read + 3] & 0x0F) << 8) | (p[read + 4] & 0xFF);
            int entry = 5 + infoLength;
            if (read + entry > end) return false;
            if (isDolby(type, p, read + 5, infoLength)) { dropped.add(esPid); changed = true; }
            else { System.arraycopy(p, read, p, write, entry); write += entry; }
            read += entry;
        }
        if (!changed) return false;
        int newLength = write + 4 - (s + 3);
        p[s + 1] = (byte) ((p[s + 1] & 0xF0) | ((newLength >> 8) & 0x0F));
        p[s + 2] = (byte) newLength;
        long crc = crc32(p, s, write - s);
        for (int k = 0; k < 4; k++) p[write + k] = (byte) (crc >> (24 - 8 * k));
        for (int k = write + 4; k < PACKET; k++) p[k] = (byte) 0xFF;
        return true;
    }

    private static boolean isDolby(int type, byte[] p, int descriptors, int length) {
        if (type == STREAM_AC3 || type == STREAM_EAC3) return true;
        if (type != STREAM_PRIVATE) return false;
        for (int i = descriptors; i + 2 <= descriptors + length; i += 2 + (p[i + 1] & 0xFF)) {
            int tag = p[i] & 0xFF;
            if (tag == DESCRIPTOR_AC3 || tag == DESCRIPTOR_EAC3) return true;
            if (tag == DESCRIPTOR_REGISTRATION && (p[i + 1] & 0xFF) >= 4) {
                String id = new String(p, i + 2, 4, java.nio.charset.StandardCharsets.ISO_8859_1);
                if (id.equals("AC-3") || id.equals("EAC3")) return true;
            }
        }
        return false;
    }

    /** MPEG-2 CRC-32 (polynomial 0x04C11DB7, initial 0xFFFFFFFF, no reflection). */
    static long crc32(byte[] data, int from, int length) {
        long crc = 0xFFFFFFFFL;
        for (int i = from; i < from + length; i++) {
            crc ^= (long) (data[i] & 0xFF) << 24;
            for (int bit = 0; bit < 8; bit++) crc = (crc & 0x80000000L) != 0 ? ((crc << 1) ^ 0x04C11DB7L) & 0xFFFFFFFFL : (crc << 1) & 0xFFFFFFFFL;
        }
        return crc;
    }
}
