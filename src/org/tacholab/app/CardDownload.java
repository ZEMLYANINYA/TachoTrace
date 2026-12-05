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
    static final int CREDIT_TOPUP_AT = 101;  // reference: tops up with exactly what was consumed, ~every 101-102
    static final int MAX_BLOCKS = 4096;      // ~1 MiB guard
    // 0.4.6: ignition-on field log shows ~1 stall per 15 blocks (~33 per full card). The old cap of 20 ("~1 per 120 blocks")
    // would have cut the download near block 320. The per-block cap below is the one the spec defines.
    static final int MAX_RETRIES = 100;      // re-sent acks per download
    static final int MAX_RETRIES_PER_BLOCK = 5; // CORTE transport spec, Fig. 6: 5 timeouts for the same message -> failure
    /** CORTE transport spec 4.3: credit value 0xFF (-1) closes the flow-control connection. Never send it as a top-up. */
    static final int CREDIT_MAX = 0xFE, CREDIT_DISCONNECT = 0xFF;
    /**
     * 0.4.6: credit we hand out on top of the reference rule ("top up exactly what was consumed"). Field log (ignition on):
     * when the VU cuts a block after segment 1 its own credit counter drops by more than what we see, three sessions in a row
     * the VU went silent when granted credits (110+3x101=413) were gone. The VU's counter is one byte, so the extra is capped:
     * worst case 110 + EXTRA_CREDIT_CAP stays below 255.
     */
    static final int EXTRA_CREDIT_CAP = 120, DROP_CREDIT = 2, STALL_CREDIT = 32, STALL_CREDIT_AT_RETRY = 3;

    private final Link link;
    private final int slot;
    private State state = State.IDLE;
    private int expected = 1, consumed = 0, pendingCount = 0;
    private final ByteArrayOutputStream data = new ByteArrayOutputStream();
    private boolean retrying, eofSeen;
    private int retries, retriedBlock = -1, retriesThisBlock, duplicates, extraGranted;
    private byte[] lastAck;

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
            link.credit(Math.min(consumed, CREDIT_MAX));
            consumed = 0;
        }
    }

    /**
     * The transport discarded an unfinished message because the VU re-sent it from segment 1: the VU spent credit on a
     * segment we never saw. Give a little back so the VU's balance does not drift below ours.
     */
    void onPartialDropped() {
        if (state == State.TRANSFER) grantExtra(DROP_CREDIT, "оборванный блок");
    }

    /** Extra credit beyond the reference rule, bounded by EXTRA_CREDIT_CAP. @return what was granted */
    private int grantExtra(int want, String why) {
        int n = Math.min(want, EXTRA_CREDIT_CAP - extraGranted);
        if (n <= 0) return 0;
        extraGranted += n;
        link.credit(Math.min(n, CREDIT_MAX));
        link.progress("Кредиты ВУ: +" + n + " (" + why + ", запас " + extraGranted + "/" + EXTRA_CREDIT_CAP + ")");
        return n;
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
        if (ctr == expected - 1 && retrying && lastAck != null && duplicates < 2) {
            duplicates++;                               // VU repeated the previous block after our retry: skip it
            link.progress("ВУ повторил блок " + ctr + ", пропускаю");
            link.send(lastAck);
            return;
        }
        if (ctr != expected) { fail("блок " + ctr + " вместо " + expected, true); return; }
        data.write(d, 4, d.length - 4);
        expected++;
        retrying = false;
        if (expected > MAX_BLOCKS) { fail("слишком много блоков", true); return; }
        if (d.length == 255) {                          // full block: more data follows
            lastAck = Kwp.segment(Kwp.ackSubMessage(expected));
            link.send(lastAck);
            if (blocks() % 10 == 0) link.progress("Блок " + blocks() + ", " + (data.size() / 1024) + " КБ…");
        } else {
            eofSeen = true;                             // Appendix 7: short block = last block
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
        if (retrying) {                                 // the VU refused a repeated ack: do not guess, stop cleanly
            fail(String.format("ВУ отклонил повтор подтверждения: код 0x%02X (%s)", code, nrc(code)), true);
            return;
        }
        // 0.4.3: a negative answer is never treated as end of data. Only a short final block
        // (Appendix 7 EOF) leads to success; anything else is a failure, never a "complete" file.
        fail(String.format("отказ ВУ: запрос 0x%02X, код 0x%02X (%s)%s", req, code, nrc(code),
                state == State.TRANSFER && blocks() > 0 ? " — файл неполный, не сохранён" : ""), true);
    }

    private void finish() {
        if (!eofSeen) { fail("нет штатного конца передачи — файл не сохранён", false); return; }
        state = State.DONE;
        byte[] ddd = data.toByteArray();
        String err = Ddd.validate(ddd);
        if (err != null) { state = State.FAILED; link.failed("файл повреждён: " + err, false); return; }
        link.finished(ddd);
    }

    void timeout() {
        if (state == State.DONE || state == State.FAILED) return;
        fail("таймаут в состоянии " + state + (blocks() > 0 ? " после блока " + blocks() : ""), true);
    }

    /**
     * Called by the transport after a few seconds of silence during the data phase.
     * Re-sends the last acknowledgement: up to MAX_RETRIES_PER_BLOCK per block (spec), MAX_RETRIES per download.
     * @return true if a retry was sent, false if the caller should give up
     */
    boolean retryStall() {
        if (state != State.TRANSFER || lastAck == null || retries >= MAX_RETRIES) return false;
        if (retriedBlock != blocks()) { retriedBlock = blocks(); retriesThisBlock = 0; }
        if (retriesThisBlock >= MAX_RETRIES_PER_BLOCK) return false;
        retries++; retriesThisBlock++; retrying = true;
        // Two silent repeats in a row: besides a lost ack the VU may simply have no credit left. Credit first, then the ack.
        if (retriesThisBlock == STALL_CREDIT_AT_RETRY) grantExtra(STALL_CREDIT, "ВУ молчит");
        link.progress("ВУ молчит после блока " + blocks() + ": повтор " + retriesThisBlock + "/" + MAX_RETRIES_PER_BLOCK
                + " (всего " + retries + ")");
        link.send(lastAck);
        return true;
    }

    boolean ended() { return state == State.DONE || state == State.FAILED; }
    int retries() { return retries; }

    void cancel() { fail("отменено", state != State.IDLE); }

    /** Transport-level failure (segments, GATT): routed here so it is reported once. */
    void transportError(String why) { fail(why, true); }

    private void fail(String why, boolean sendStop) {
        if (state == State.FAILED || state == State.DONE) return;   // report once, stop once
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
