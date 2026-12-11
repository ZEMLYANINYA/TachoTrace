package org.tacholab.app;

import java.io.ByteArrayOutputStream;

/**
 * Annex 1C Appendix 7 (KWP 2000) frames + Stoneridge SE5000 BLE segmentation.
 * Pure Java: no Android dependencies, tested on the JVM against a real HCI capture.
 *
 * SAFETY: only the services needed to download a driver card can be built.
 * Anything else (security access, write data, routines, PIN, calibration…) throws.
 */
final class Kwp {
    static final int TGT_VU = 0xEE, SRC_IDE = 0xF0;
    static final int SID_START_COMM = 0x81, SID_STOP_COMM = 0x82, SID_ACK_SUB = 0x83,
            SID_DIAG_SESSION = 0x10, SID_REQ_UPLOAD = 0x35, SID_TRANSFER = 0x36, SID_TRANSFER_EXIT = 0x37;
    static final int TREP_CARD_DOWNLOAD = 0x06;
    static final int NEGATIVE = 0x7F, RESPONSE_PENDING = 0x78;
    /** Max ATT payload with MTU 247 is 244; minus 2-byte segment header. */
    static final int MAX_SEGMENT_DATA = 242;

    private Kwp() { }

    static final class ProtocolException extends Exception {
        ProtocolException(String m) { super(m); }
    }

    /** The one RequestUpload of the reference session (Appendix 7): SID + 9 fixed parameter bytes. */
    private static final int[] REQ_UPLOAD = {SID_REQ_UPLOAD, 0, 0, 0, 0, 0, 0xFF, 0xFF, 0xFF, 0xFF};

    private static boolean allowed(int[] data) {
        if (data.length == 0) return false;
        for (int b : data) if (b < 0 || b > 0xFF) return false;                   // TT-AUD-017: bytes only, no silent masking
        switch (data[0]) {
            case SID_STOP_COMM: case SID_START_COMM: case SID_TRANSFER_EXIT:
                return data.length == 1;
            case SID_DIAG_SESSION:
                return data.length == 2 && data[1] == 0x81;                       // standard diagnostic session only
            case SID_REQ_UPLOAD:                                                  // TT-AUD-017: exact bytes, not just the length
                if (data.length != REQ_UPLOAD.length) return false;
                for (int i = 0; i < data.length; i++) if (data[i] != REQ_UPLOAD[i]) return false;
                return true;
            case SID_TRANSFER:
                return data.length == 3 && data[1] == TREP_CARD_DOWNLOAD && (data[2] == 1 || data[2] == 2);
            case SID_ACK_SUB:
                return data.length == 4 && data[1] == 0x76;
            default:
                return false;
        }
    }

    /** Builds one KWP frame, IDE -> VU. StartCommunication uses the short header form, like the reference session. */
    static byte[] frame(int... data) {
        if (!allowed(data)) throw new IllegalArgumentException("KWP request not on whitelist: SID 0x" + Integer.toHexString(data.length > 0 ? data[0] : -1));
        ByteArrayOutputStream o = new ByteArrayOutputStream();
        if (data[0] == SID_START_COMM) {
            o.write(0x80 | data.length);
            o.write(TGT_VU); o.write(SRC_IDE);
        } else {
            o.write(0x80); o.write(TGT_VU); o.write(SRC_IDE); o.write(data.length);
        }
        for (int b : data) o.write(b & 0xFF);
        byte[] f = o.toByteArray();
        byte[] out = new byte[f.length + 1];
        System.arraycopy(f, 0, out, 0, f.length);
        out[f.length] = (byte) checksum(f, f.length);
        return out;
    }

    static byte[] stopCommunication() { return frame(SID_STOP_COMM); }
    static byte[] startCommunication() { return frame(SID_START_COMM); }
    static byte[] startDiagnosticSession() { return frame(SID_DIAG_SESSION, 0x81); }
    static byte[] requestUpload() { return frame(REQ_UPLOAD.clone()); }
    static byte[] transferCard(int slot) { return frame(SID_TRANSFER, TREP_CARD_DOWNLOAD, slot); }
    static byte[] ackSubMessage(int next) { return frame(SID_ACK_SUB, 0x76, (next >> 8) & 0xFF, next & 0xFF); }
    static byte[] transferExit() { return frame(SID_TRANSFER_EXIT); }

    static int checksum(byte[] b, int len) {
        int s = 0;
        for (int i = 0; i < len; i++) s += b[i] & 0xFF;
        return s & 0xFF;
    }

    /** Wraps a short request into a single BLE segment: [01 01] + frame. */
    static byte[] segment(byte[] frame) {
        if (frame.length > MAX_SEGMENT_DATA) throw new IllegalArgumentException("request too long for one segment");
        byte[] out = new byte[frame.length + 2];
        out[0] = 1; out[1] = 1;
        System.arraycopy(frame, 0, out, 2, frame.length);
        return out;
    }

    /** Length of a single-segment acknowledge: BLE prefix 2 + header 4 + data 4 + checksum 1 (TT-AUD-018: it is 11, not 10). */
    static final int ACK_SEGMENT_LEN = 11;

    /**
     * Structural decoder for our own AcknowledgeSubMessage segment.
     * @return the block counter it asks for, or -1 if this segment is not an ack
     */
    static int ackCounter(byte[] s) {
        if (s == null || s.length != ACK_SEGMENT_LEN) return -1;
        if (s[0] != 1 || s[1] != 1) return -1;
        if ((s[2] & 0xFF) != 0x80 || (s[3] & 0xFF) != TGT_VU || (s[4] & 0xFF) != SRC_IDE || (s[5] & 0xFF) != 4) return -1;
        if ((s[6] & 0xFF) != SID_ACK_SUB || (s[7] & 0xFF) != 0x76) return -1;
        return ((s[8] & 0xFF) << 8) | (s[9] & 0xFF);
    }

    /** SID of one of our own single-segment requests (long or short header), -1 if malformed. */
    static int requestSid(byte[] s) {
        if (s == null || s.length < 4 || s[0] != 1 || s[1] != 1) return -1;
        int fmt = s[2] & 0xFF;
        int i = fmt == 0x80 ? 6 : 5;
        return s.length > i ? s[i] & 0xFF : -1;
    }

    /** ATT payload = MTU - 3. All our requests are at most 17 bytes, so even the default MTU 23 (payload 20) fits (TT-AUD-013). */
    static boolean fitsMtu(byte[] segment, int mtu) { return segment != null && segment.length <= mtu - 3; }

    /** Collects BLE segments ([N,1] first, [0,k] continuation) into complete KWP frames. */
    static final class Reassembler {
        private ByteArrayOutputStream buf;
        private int total, next;
        /** Incomplete messages replaced by a retransmission (CORTE spec Fig. 6/7: the sender repeats packet N). */
        private int dropped;

        int dropped() { return dropped; }

        /** @return complete frame or null if more segments are expected */
        byte[] feed(byte[] seg) throws ProtocolException {
            if (seg == null || seg.length < 3) throw new ProtocolException("короткий сегмент");
            int a = seg[0] & 0xFF, b = seg[1] & 0xFF;
            if (a != 0) {
                if (b != 1) throw new ProtocolException("первый сегмент с индексом " + b);
                // Field test 0.4.4 (ignition on): the VU sent segment 1 of a block, stalled, and after our
                // retry re-sent the whole block from segment 1. The unfinished copy is discarded, not an error.
                // Integrity is still guaranteed downstream: checksum, block counter and DDD validation.
                if (buf != null) dropped++;
                buf = new ByteArrayOutputStream(); total = a; next = 2;
            } else {
                if (buf == null || b != next) throw new ProtocolException("сегмент вне порядка: " + b);
                next++;
            }
            buf.write(seg, 2, seg.length - 2);
            if (next > total) {
                byte[] f = buf.toByteArray();
                buf = null;
                return f;
            }
            return null;
        }

        void reset() { buf = null; }
    }

    /** Validates a VU -> IDE frame and returns its data field (SID…). */
    static byte[] parse(byte[] f) throws ProtocolException {
        if (f.length < 4) throw new ProtocolException("кадр слишком короткий");
        int fmt = f[0] & 0xFF, hdr, len;
        if (fmt == 0x80) { if (f.length < 5) throw new ProtocolException("кадр слишком короткий"); hdr = 4; len = f[3] & 0xFF; }
        else if ((fmt & 0xC0) == 0x80 && (fmt & 0x3F) != 0) { hdr = 3; len = fmt & 0x3F; }
        else throw new ProtocolException("неизвестный формат 0x" + Integer.toHexString(fmt));
        if ((f[1] & 0xFF) != SRC_IDE || (f[2] & 0xFF) != TGT_VU) throw new ProtocolException("чужой адрес в кадре");
        if (f.length != hdr + len + 1) throw new ProtocolException("длина кадра " + f.length + " ≠ " + (hdr + len + 1));
        if (len == 0) throw new ProtocolException("пустое поле данных");                // every VU reply carries at least a SID
        if (checksum(f, hdr + len) != (f[hdr + len] & 0xFF)) throw new ProtocolException("ошибка контрольной суммы");
        byte[] d = new byte[len];
        System.arraycopy(f, hdr, d, 0, len);
        return d;
    }

    static String hex(byte[] b) {
        StringBuilder s = new StringBuilder();
        for (byte x : b) s.append(String.format("%02X ", x & 0xFF));
        return s.toString().trim();
    }
}
