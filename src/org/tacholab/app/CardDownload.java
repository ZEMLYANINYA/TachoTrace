package org.tacholab.app;

import java.io.ByteArrayOutputStream;

/**
 * Driver card download through the VU (Annex 1C Appendix 7, TREP 06), transport-agnostic state machine.
 * The Android layer feeds received frames in and executes the requested writes/credits.
 *
 * Sequence (matches the reference HCI capture byte-for-byte for the KWP frames):
 * StopComm → StartComm → DiagnosticSession → RequestUpload → TransferData(06, slot)
 * → [7F 36 78 pending]* → 76 06 ctr data … (ack 83 76 ctr+1 after each full block)
 * → last block (len < 255) → RequestTransferExit → StopComm.
 */
final class CardDownload {
    interface Link {
        void send(byte[] segment);          // write to the data characteristic
        void credit(int n);                 // write n to the credit characteristic
        void progress(String status);
        void finished(byte[] ddd);
        void failed(String reason, boolean sendStop);
    }

    enum State { IDLE, STOP0, START, DIAG, UPLOAD, TRANSFER, EXIT, STOP, DONE, FAILED }

    static final int INITIAL_CREDIT = 0x6E;   // 110, as in the reference session
    static final int CREDIT_TOPUP_AT = 100;  // top up after this many indications were consumed
    static final int MAX_BLOCKS = 4096;      // ~1 MiB guard

    private final Link link;
    private final int slot;
    private State state = State.IDLE;
    private int expected = 1, consumed = 0, pendingCount = 0;
    private final ByteArrayOutputStream data = new ByteArrayOutputStream();
    private boolean endedByNegative;

    CardDownload(Link link, int slot) {
        if (slot != 1 && slot != 2) throw new IllegalArgumentException("slot");
        this.link = link; this.slot = slot;
    }

    State state() { return state; }
    int blocks() { return expected - 1; }
    int bytes() { return data.size(); }
    int pendingResponses() { return pendingCount; }

    void start() {
        if (state != State.IDLE) return;
        link.credit(INITIAL_CREDIT);
        state = State.STOP0;
        link.progress("Сброс прошлой сессии…");
        link.send(Kwp.segment(Kwp.stopCommunication()));
    }

    /** Count every indication on the data characteristic (each segment consumes one credit). */
    void onIndication() {
        if (++consumed >= CREDIT_TOPUP_AT && state == State.TRANSFER) {
            link.credit(Math.min(consumed, 0xFF));
            consumed = 0;
        }
    }

    /** A complete, reassembled VU frame. */
    void onFrame(byte[] frame) {
        if (state == State.DONE || state == State.FAILED) return;
        byte[] d;
        try { d = Kwp.parse(frame); }
        catch (Kwp.ProtocolException e) { fail("кадр ВУ: " + e.getMessage(), true); return; }
        int sid = d[0] & 0xFF;

        if (sid == Kwp.NEGATIVE) { onNegative(d); return; }

        switch (state) {
            case STOP0:
                // Positive or not — we only wanted a clean state.
                state = State.START;
                link.progress("Старт связи с ВУ…");
                link.send(Kwp.segment(Kwp.startCommunication()));
                break;
            case START:
                if (sid != 0xC1) { fail("StartCommunication: ответ 0x" + Integer.toHexString(sid), true); return; }
                state = State.DIAG;
                link.send(Kwp.segment(Kwp.startDiagnosticSession()));
                break;
            case DIAG:
                if (sid != 0x50) { fail("DiagnosticSession: ответ 0x" + Integer.toHexString(sid), true); return; }
                state = State.UPLOAD;
                link.send(Kwp.segment(Kwp.requestUpload()));
                break;
            case UPLOAD:
                if (sid != 0x75) { fail("RequestUpload: ответ 0x" + Integer.toHexString(sid), true); return; }
                state = State.TRANSFER;
                link.progress("Запрос карты из слота " + slot + "…");
                link.send(Kwp.segment(Kwp.transferCard(slot)));
                break;
            case TRANSFER:
                onBlock(d);
                break;
            case EXIT:
                if (sid != 0x77) { fail("TransferExit: ответ 0x" + Integer.toHexString(sid), true); return; }
                state = State.STOP;
                link.send(Kwp.segment(Kwp.stopCommunication()));
                break;
            case STOP:
                finish();
                break;
            default:
                fail("неожиданный кадр в состоянии " + state, true);
        }
    }

    private void onBlock(byte[] d) {
        if ((d[0] & 0xFF) != 0x76 || d.length < 4 || (d[1] & 0xFF) != Kwp.TREP_CARD_DOWNLOAD) {
            fail("TransferData: неожиданный ответ " + Kwp.hex(head(d)), true); return;
        }
        int ctr = ((d[2] & 0xFF) << 8) | (d[3] & 0xFF);
        if (ctr != expected) { fail("блок " + ctr + " вместо " + expected, true); return; }
        data.write(d, 4, d.length - 4);
        expected++;
        if (expected > MAX_BLOCKS) { fail("слишком много блоков", true); return; }
        if (d.length == 255) {                          // full block: more data follows
            link.send(Kwp.segment(Kwp.ackSubMessage(expected)));
            if (blocks() % 10 == 0) link.progress("Блок " + blocks() + ", " + (data.size() / 1024) + " КБ…");
        } else {
            endTransfer();
        }
    }

    private void endTransfer() {
        state = State.EXIT;
        link.progress("Завершение передачи…");
        link.send(Kwp.segment(Kwp.transferExit()));
    }

    private void onNegative(byte[] d) {
        int req = d.length > 1 ? d[1] & 0xFF : -1, code = d.length > 2 ? d[2] & 0xFF : -1;
        if (code == Kwp.RESPONSE_PENDING) {             // VU is still reading the card
            pendingCount++;
            link.progress("ВУ читает карту… (" + pendingCount + ")");
            return;
        }
        if (state == State.STOP0) {                     // nothing to stop is fine
            state = State.START;
            link.send(Kwp.segment(Kwp.startCommunication()));
            return;
        }
        if (state == State.STOP) { finish(); return; }
        // Edge case not seen in the capture: data length was an exact multiple of a full block
        // and the VU rejects the ack for a non-existing next block. Treat as end of data.
        if (state == State.TRANSFER && blocks() > 0 && (req == Kwp.SID_ACK_SUB || req == Kwp.SID_TRANSFER) && !endedByNegative) {
            endedByNegative = true;
            endTransfer();
            return;
        }
        fail(String.format("отказ ВУ: запрос 0x%02X, код 0x%02X (%s)", req, code, nrc(code)), true);
    }

    private void finish() {
        state = State.DONE;
        byte[] ddd = data.toByteArray();
        String err = Ddd.validate(ddd);
        if (err != null) { state = State.FAILED; link.failed("файл повреждён: " + err, false); return; }
        link.finished(ddd);
    }

    void timeout() {
        if (state == State.DONE || state == State.FAILED) return;
        fail("таймаут в состоянии " + state, true);
    }

    void cancel() { fail("отменено", state != State.IDLE); }

    private void fail(String why, boolean sendStop) {
        state = State.FAILED;
        link.failed(why, sendStop);
    }

    private static byte[] head(byte[] d) {
        byte[] h = new byte[Math.min(6, d.length)];
        System.arraycopy(d, 0, h, 0, h.length);
        return h;
    }

    static String nrc(int c) {
        switch (c) {
            case 0x10: return "общий отказ";
            case 0x11: return "сервис не поддерживается";
            case 0x12: return "подфункция не поддерживается";
            case 0x22: return "условия не выполнены (карта? зажигание? согласие?)";
            case 0x31: return "вне диапазона";
            case 0x33: return "нет доступа";
            case 0x50: return "выгрузка не принята";
            case 0xFA: return "данные недоступны";
            default: return "код " + c;
        }
    }
}
