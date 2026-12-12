package com.relaytv.mobile;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;

import org.junit.Test;

/** TsAudioFilter removes Dolby (AC-3/E-AC-3) audio from a live MPEG-TS stream, keeping everything else. */
public class TsAudioFilterTest {
    private static final int PMT_PID = 0x1000, VIDEO_PID = 0x100, AC3_PID = 0x101, AAC_PID = 0x102;

    @Test
    public void dropsAc3StreamFromThePmtAndItsPackets() throws IOException {
        byte[] pat = pat(PMT_PID);
        byte[] pmt = pmt(new int[][]{{0x24, VIDEO_PID}, {0x81, AC3_PID}}, new byte[][]{{}, {}});
        byte[] video = pes(VIDEO_PID, (byte) 1), audio = pes(AC3_PID, (byte) 2);
        List<byte[]> out = packets(run(concat(pat, pmt, video, audio, video), 7));

        assertEquals(4, out.size());
        assertArrayEquals(pat, out.get(0));
        assertEquals(List.of(VIDEO_PID), esPids(out.get(1)));
        assertTrue("PMT CRC must be valid", crcValid(out.get(1)));
        assertArrayEquals(video, out.get(2));
        assertArrayEquals(video, out.get(3));
    }

    @Test
    public void dropsPrivateStreamsTaggedAsAc3OrEac3ButKeepsAac() throws IOException {
        byte[] ac3Descriptor = {0x6A, 1, 0}, eac3Descriptor = {0x7A, 1, 0};
        byte[] pmt = pmt(new int[][]{{0x1B, VIDEO_PID}, {0x06, AC3_PID}, {0x0F, AAC_PID}, {0x06, 0x103}},
            new byte[][]{{}, ac3Descriptor, {}, eac3Descriptor});
        List<byte[]> out = packets(run(concat(pat(PMT_PID), pmt, pes(AAC_PID, (byte) 3), pes(0x103, (byte) 4)), 188));

        assertEquals(List.of(VIDEO_PID, AAC_PID), esPids(out.get(1)));
        assertTrue(crcValid(out.get(1)));
        assertEquals(3, out.size());
        assertEquals(AAC_PID, pid(out.get(2)));
    }

    @Test
    public void passesStreamsWithoutDolbyAudioThroughUnchanged() throws IOException {
        byte[] input = concat(pat(PMT_PID), pmt(new int[][]{{0x1B, VIDEO_PID}, {0x0F, AAC_PID}}, new byte[][]{{}, {}}), pes(VIDEO_PID, (byte) 1), pes(AAC_PID, (byte) 2));
        assertArrayEquals(input, run(input, 100));
    }

    // ---- helpers ------------------------------------------------------------------------------------
    private static byte[] run(byte[] input, int chunk) throws IOException {
        TsAudioFilter filter = new TsAudioFilter();
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        for (int i = 0; i < input.length; i += chunk) {
            byte[] part = Arrays.copyOfRange(input, i, Math.min(input.length, i + chunk));
            filter.write(part, part.length, out);
        }
        return out.toByteArray();
    }

    private static byte[] packet(int pid, boolean start, byte[] payload) {
        byte[] p = new byte[188];
        Arrays.fill(p, (byte) 0xFF);
        p[0] = 0x47;
        p[1] = (byte) ((start ? 0x40 : 0) | ((pid >> 8) & 0x1F));
        p[2] = (byte) pid;
        p[3] = 0x10;
        System.arraycopy(payload, 0, p, 4, payload.length);
        return p;
    }

    private static byte[] pat(int pmtPid) {
        byte[] s = {0x00, (byte) 0xB0, 13, 0x00, 0x01, (byte) 0xC1, 0, 0, 0x00, 0x01, (byte) (0xE0 | (pmtPid >> 8)), (byte) pmtPid, 0, 0, 0, 0};
        crc(s);
        return packet(0, true, concat(new byte[]{0}, s));
    }

    private static byte[] pmt(int[][] streams, byte[][] descriptors) {
        ByteArrayOutputStream es = new ByteArrayOutputStream();
        for (int i = 0; i < streams.length; i++) {
            byte[] d = descriptors[i];
            es.write(streams[i][0]);
            es.write(0xE0 | (streams[i][1] >> 8)); es.write(streams[i][1] & 0xFF);
            es.write(0xF0 | (d.length >> 8)); es.write(d.length & 0xFF);
            es.write(d, 0, d.length);
        }
        byte[] loop = es.toByteArray();
        int sectionLength = 9 + loop.length + 4;
        byte[] s = new byte[3 + sectionLength];
        s[0] = 0x02; s[1] = (byte) (0xB0 | (sectionLength >> 8)); s[2] = (byte) sectionLength;
        s[3] = 0x00; s[4] = 0x01; s[5] = (byte) 0xC1; s[6] = 0; s[7] = 0;
        s[8] = (byte) (0xE0 | (VIDEO_PID >> 8)); s[9] = (byte) VIDEO_PID; s[10] = (byte) 0xF0; s[11] = 0;
        System.arraycopy(loop, 0, s, 12, loop.length);
        crc(s);
        return packet(PMT_PID, true, concat(new byte[]{0}, s));
    }

    private static byte[] pes(int pid, byte marker) { return packet(pid, true, new byte[]{0, 0, 1, (byte) 0xE0, 0, 0, marker}); }

    private static void crc(byte[] section) {
        long c = TsAudioFilter.crc32(section, 0, section.length - 4);
        for (int i = 0; i < 4; i++) section[section.length - 4 + i] = (byte) (c >> (24 - 8 * i));
    }

    private static boolean crcValid(byte[] packet) {
        int start = 5 + (packet[4] & 0xFF);
        int length = 3 + (((packet[start + 1] & 0x0F) << 8) | (packet[start + 2] & 0xFF));
        return TsAudioFilter.crc32(packet, start, length) == 0;
    }

    private static int pid(byte[] p) { return ((p[1] & 0x1F) << 8) | (p[2] & 0xFF); }

    private static List<Integer> esPids(byte[] pmtPacket) {
        int s = 5 + (pmtPacket[4] & 0xFF);
        int end = s + 3 + (((pmtPacket[s + 1] & 0x0F) << 8) | (pmtPacket[s + 2] & 0xFF)) - 4;
        int i = s + 12 + (((pmtPacket[s + 10] & 0x0F) << 8) | (pmtPacket[s + 11] & 0xFF));
        List<Integer> pids = new ArrayList<>();
        while (i + 5 <= end) {
            pids.add(((pmtPacket[i + 1] & 0x1F) << 8) | (pmtPacket[i + 2] & 0xFF));
            i += 5 + (((pmtPacket[i + 3] & 0x0F) << 8) | (pmtPacket[i + 4] & 0xFF));
        }
        return pids;
    }

    private static List<byte[]> packets(byte[] stream) {
        assertEquals("whole packets only", 0, stream.length % 188);
        List<byte[]> out = new ArrayList<>();
        for (int i = 0; i < stream.length; i += 188) out.add(Arrays.copyOfRange(stream, i, i + 188));
        return out;
    }

    private static byte[] concat(byte[]... parts) {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        for (byte[] p : parts) out.write(p, 0, p.length);
        return out.toByteArray();
    }
}
