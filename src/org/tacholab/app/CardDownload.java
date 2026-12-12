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
 *
 * 0.4.7 (independent audit 2026-12-11): the first StopComm is best-effort (3 s, then StartCommunication goes out anyway),
 * every reply is checked against what the state expects, ResponsePending is only accepted for the request in flight and
 * has absolute deadlines, a duplicate block must match the previous one and is counted per block, and a complete file is not
 * thrown away because the VU never confirmed the closing exchange (TransferExit / StopCommunication).
 *
 * 0.4.8 (independent review round 2, 2026-12-12), request lifecycle: every request has an id and four separate phases.
 * (1) handed to the transport (queue: credits, GATT busy), (2) write confirmed by the stack, (3) answer awaited, (4) answered.
 * A response deadline starts at the CONFIRMED write of the first attempt of a step (TT-R2-001) and is never moved by a retry,
 * a repeated block or a foreign write confirmation (TT-R2-002/003). The wait in phase (1) is bounded on its own (QUEUE_MS).
 * Vendor compensation (extra credits) exists only in TransportPolicy.SE5000_LAB (TT-R2-005).
 */
final class CardDownload {
    interface Link {
        void send(byte[] segment);          // write to the data characteristic
        void credit(int n);                 // write n to the credit characteristic
        void progress(String status);
        void finished(byte[] ddd);
        void failed(String reason, boolean sendStop);
    }

    /** Monotonic milliseconds; a fake in the tests. */
    interface Clock { long now(); }
    static final Clock SYSTEM_CLOCK = new Clock() { @Override public long now() { return System.nanoTime() / 1000000L; } };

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
     * worst case 110 + EXTRA_CREDIT_CAP stays below 255. 0.4.7: also bounded by the LIVE outstanding balance
     * (written minus indications seen: an upper bound of what the VU still holds), not only by the running total.
     * This is a hypothesis of the field log, not a proven VU behaviour: lab/vendor knob, never assume it on another VU.
     * 0.4.8 (TT-R2-005): these values are used ONLY by TransportPolicy.SE5000_LAB; TransportPolicy.STRICT never grants extra credit.
     */
    static final int EXTRA_CREDIT_CAP = 120, DROP_CREDIT = 2, STALL_CREDIT = 32, STALL_CREDIT_AT_RETRY = 3;
    /**
     * Deadlines (ms). STOP0/STEP/FIRST_BLOCK/BLOCK/CLOSE count from the CONFIRMED write of the first attempt of the step and are
     * independent of any traffic from the VU. They are local policy limits: CORTE and Appendix 7 define none of them (see
     * docs/AUDIT_RESPONSE_2026-12-12.md). DownloadActivity has its own, shorter VU-silence limits: they end a session earlier
     * on purpose; the absolute limits here only bound a VU that keeps talking without progress.
     */
    static final long STOP0_MS = 3000, STEP_MS = 20000, FIRST_BLOCK_MS = 180000, BLOCK_MS = 60000, CLOSE_MS = 4000;
    /** TT-R2-001: a request that the transport has not confirmed written within this time (no credits, GATT stuck) fails the step. */
    static final long QUEUE_MS = 20000;
    static final int MAX_STRAY_FRAMES = 20;

    private final Link link;
    private final int slot;
    private final Clock clock;
    private final TransportPolicy policy;
    private State state = State.IDLE;
    private int expected = 1, consumed = 0, pendingCount = 0;
    private final ByteArrayOutputStream data = new ByteArrayOutputStream();
    private boolean retrying, eofSeen, stop0Late, closeConfirmed;
    private int retries, retriedBlock = -1, retriesThisBlock, dupThisBlock, dupTotal, extraGranted, stray;
    private long grantedTotal, seenTotal;
    private byte[] lastAck, lastBlock;
    private DownloadStatus status;
    private String reasonCode;
    // request lifecycle (TT-R2-001/002/003)
    private int reqId;                      // id of the active request, 0 = none yet
    private boolean reqWritten;             // the stack confirmed the write of the ACTIVE request
    private boolean budgetOpen;             // the active request is the first attempt of a step: its budget starts at its write
    private long queuedAt, attemptAt, budgetStart;

    CardDownload(Link link, int slot) { this(link, slot, SYSTEM_CLOCK, TransportPolicy.STRICT); }

    CardDownload(Link link, int slot, Clock clock) { this(link, slot, clock, TransportPolicy.STRICT); }

    CardDownload(Link link, int slot, Clock clock, TransportPolicy policy) {
        if (slot != 1 && slot != 2) throw new IllegalArgumentException("slot");
        if (policy == null) throw new IllegalArgumentException("policy");
        this.link = link; this.slot = slot; this.clock = clock; this.policy = policy;
    }

    State state() { return state; }
    TransportPolicy policy() { return policy; }
    int blocks() { return expected - 1; }
    int bytes() { return data.size(); }
    int pendingResponses() { return pendingCount; }
    /** false if the file was delivered without a confirmed TransferExit/StopCommunication exchange. */
    boolean closeConfirmed() { return closeConfirmed; }
    /** What the finished download proves; completeness is UNKNOWN and the signature NOT_VERIFIED by design (TT-R2-006). */
    DownloadStatus status() { return status != null ? status : new DownloadStatus(eofSeen, false, closeConfirmed); }

    /** Id of the request the transport is working on / the VU is expected to answer. Changes with every request and every retry. */
    int requestId() { return reqId; }
    /** TT-R2-003: unambiguous machine-readable reason of a deadline failure (QUEUE_TIMEOUT, STEP_TIMEOUT, FIRST_BLOCK_DEADLINE, BLOCK_DEADLINE), else null. */
    String reasonCode() { return reasonCode; }

    /** First attempt of a step: a new response budget, counted from the confirmed write. */
    private void req(byte[] segment) { request(segment, true); }
    /** Re-send of the same step (stall retry, repeated block): a new attempt, the budget of the step is NOT restarted. */
    private void reqRetry(byte[] segment) { request(segment, false); }
    private void request(byte[] segment, boolean newBudget) {
        reqId++; reqWritten = false; queuedAt = clock.now();
        if (newBudget) budgetOpen = true;
        link.send(segment);
    }
    private void credit(int n) { grantedTotal += n; link.credit(n); }

    void start() {
        if (state != State.IDLE) return;
        credit(INITIAL_CREDIT);
        state = State.STOP0;
        link.progress("Сброс прошлой сессии…");
        req(Kwp.segment(Kwp.stopCommunication()));
    }

    /** The transport really wrote the ACTIVE request (ATT write confirmed). Same as {@code onRequestWritten(requestId())}. */
    void onRequestWritten() { onRequestWritten(reqId); }

    /**
     * The stack confirmed the write issued for request {@code id}. A confirmation of any other request (stale, late, repeated)
     * is ignored: it must not move the deadline of the request that is current now (TT-R2-002). The first confirmation of a
     * step starts its response budget; later ones (retries) only mark the attempt.
     */
    void onRequestWritten(int id) {
        if (ended() || state == State.IDLE || id != reqId || reqWritten) return;
        reqWritten = true;
        attemptAt = clock.now();
        if (budgetOpen) { budgetStart = attemptAt; budgetOpen = false; }
    }

    /** Count every indication on the data characteristic (each segment consumes one credit). */
    void onIndication() {
        seenTotal++;
        if (++consumed >= CREDIT_TOPUP_AT && state == State.TRANSFER) {
            credit(Math.min(consumed, CREDIT_MAX));
            consumed = 0;
        }
    }

    /**
     * The transport discarded an unfinished message because the VU re-sent it from segment 1: the VU spent credit on a
     * segment we never saw. Give a little back so the VU's balance does not drift below ours.
     */
    void onPartialDropped() {
        if (state == State.TRANSFER && policy.extraCredits) grantExtra(policy.dropCredit, "оборванный блок");
    }

    /** Upper bound of the credits the VU still holds: written by us minus indications we saw (unseen ones only lower it). */
    int outstandingEstimate() { return (int) Math.max(0, Math.min(Integer.MAX_VALUE, grantedTotal - seenTotal)); }

    /** Extra credit beyond the reference rule, bounded by EXTRA_CREDIT_CAP and by the live outstanding balance. @return what was granted */
    private int grantExtra(int want, String why) {
        if (!policy.extraCredits) return 0;                      // TT-R2-005: STRICT never hands out credit the spec does not ask for
        int room = CREDIT_MAX - outstandingEstimate();
        int n = Math.min(Math.min(want, policy.extraCreditCap - extraGranted), room);
        if (n <= 0) return 0;
        extraGranted += n;
        credit(Math.min(n, CREDIT_MAX));
        link.progress("Кредиты ВУ: +" + n + " (" + why + ", запас " + extraGranted + "/" + policy.extraCreditCap + ", лаб-профиль)");
        return n;
    }

    /** A complete, reassembled VU frame. */
    void onFrame(byte[] frame) {
        if (ended()) return;
        byte[] d;
        try { d = Kwp.parse(frame); }
        catch (Kwp.ProtocolException e) { fail("кадр ВУ: " + e.getMessage(), true); return; }
        int sid = d[0] & 0xFF;

        if (sid == Kwp.NEGATIVE) { onNegative(d); return; }

        switch (state) {
            case STOP0:
                if (sid == 0xC2) toStart(false);
                else stray(sid);                                // a stale frame of an older session is not an answer to StopCommunication
                break;
            case START:
                if (sid == 0xC2 && stop0Late) { stop0Late = false; return; }   // late answer to the StopCommunication we gave up waiting for
                if (sid != 0xC1) { fail("StartCommunication: ответ 0x" + Integer.toHexString(sid), true); return; }
                state = State.DIAG;
                req(Kwp.segment(Kwp.startDiagnosticSession()));
                break;
            case DIAG:
                if (sid != 0x50 || d.length < 2 || (d[1] & 0xFF) != 0x81) { fail("DiagnosticSession: ответ " + Kwp.hex(head(d)), true); return; }
                state = State.UPLOAD;
                req(Kwp.segment(Kwp.requestUpload()));
                break;
            case UPLOAD:
                if (sid != 0x75) { fail("RequestUpload: ответ 0x" + Integer.toHexString(sid), true); return; }
                state = State.TRANSFER;
                link.progress("Запрос карты из слота " + slot + "…");
                req(Kwp.segment(Kwp.transferCard(slot)));
                break;
            case TRANSFER:
                onBlock(d);
                break;
            case EXIT:
                if (sid != 0x77) { fail("TransferExit: ответ 0x" + Integer.toHexString(sid), true); return; }
                state = State.STOP;
                req(Kwp.segment(Kwp.stopCommunication()));
                break;
            case STOP:
                if (sid == 0xC2) { closeConfirmed = true; finish(); }
                else stray(sid);                                // the file is complete: wait for the confirmation, bounded by CLOSE_MS
                break;
            default:
                fail("неожиданный кадр в состоянии " + state, true);
        }
    }

    private void toStart(boolean late) {
        state = State.START;
        stop0Late = late;
        link.progress("Старт связи с ВУ…");
        req(Kwp.segment(Kwp.startCommunication()));
    }

    /** A frame that is not the answer we wait for (stale or foreign): ignored, but never an endless stream of them. */
    private void stray(int sid) {
        if (++stray > MAX_STRAY_FRAMES) fail("посторонние кадры ВУ в состоянии " + state + " (последний SID 0x" + Integer.toHexString(sid) + ")", true);
    }

    private void onBlock(byte[] d) {
        if ((d[0] & 0xFF) != 0x76 || d.length < 4 || (d[1] & 0xFF) != Kwp.TREP_CARD_DOWNLOAD) {
            fail("TransferData: неожиданный ответ " + Kwp.hex(head(d)), true); return;
        }
        int ctr = ((d[2] & 0xFF) << 8) | (d[3] & 0xFF);
        if (ctr == expected - 1 && retrying && lastAck != null && lastBlock != null) {
            // The VU repeated the previous block after our retry. 0.4.7: counted per block (not per download), the content
            // must be the one we already have, and the repeat is never appended.
            if (dupThisBlock >= MAX_RETRIES_PER_BLOCK || dupTotal >= MAX_RETRIES) { fail("ВУ слишком часто повторяет блок " + ctr, true); return; }
            if (!sameAsLast(d)) { fail("повтор блока " + ctr + " с другим содержимым", true); return; }
            dupThisBlock++; dupTotal++;
            link.progress("ВУ повторил блок " + ctr + ", пропускаю");
            reqRetry(lastAck);                          // the block budget keeps running: a repeat is not progress (TT-R2-003)
            return;
        }
        if (ctr != expected) { fail("блок " + ctr + " вместо " + expected, true); return; }
        data.write(d, 4, d.length - 4);
        lastBlock = java.util.Arrays.copyOfRange(d, 4, d.length);
        dupThisBlock = 0;
        expected++;
        retrying = false;
        if (expected > MAX_BLOCKS) { fail("слишком много блоков", true); return; }
        if (d.length == 255) {                          // full block: more data follows
            lastAck = Kwp.segment(Kwp.ackSubMessage(expected));
            req(lastAck);
            if (blocks() % 10 == 0) link.progress("Блок " + blocks() + ", " + (data.size() / 1024) + " КБ…");
        } else {
            eofSeen = true;                             // Appendix 7: short block = last block
            endTransfer();
        }
    }

    private boolean sameAsLast(byte[] d) {
        if (d.length - 4 != lastBlock.length) return false;
        for (int i = 0; i < lastBlock.length; i++) if (d[4 + i] != lastBlock[i]) return false;
        return true;
    }

    private void endTransfer() {
        state = State.EXIT;
        link.progress("Завершение передачи…");
        req(Kwp.segment(Kwp.transferExit()));
    }

    /** SID of the request this state is waiting an answer for (TRANSFER: the card request or an ack). */
    private boolean reqMatches(int req) {
        switch (state) {
            case STOP0: case STOP: return req == Kwp.SID_STOP_COMM;
            case START: return req == Kwp.SID_START_COMM;
            case DIAG: return req == Kwp.SID_DIAG_SESSION;
            case UPLOAD: return req == Kwp.SID_REQ_UPLOAD;
            // Before the first block only the card request can be pending. After it the VU may name the TransferData request or
            // our acknowledgement: which one is not proven (needs the real Appendix 7 / HCI capture), both stay accepted.
            case TRANSFER: return blocks() == 0 ? req == Kwp.SID_TRANSFER : req == Kwp.SID_TRANSFER || req == Kwp.SID_ACK_SUB;
            case EXIT: return req == Kwp.SID_TRANSFER_EXIT;
            default: return false;
        }
    }

    private void onNegative(byte[] d) {
        if (d.length != 3) { fail("искажённый отрицательный ответ ВУ: " + Kwp.hex(head(d)), true); return; }
        int req = d[1] & 0xFF, code = d[2] & 0xFF;
        if (code == Kwp.RESPONSE_PENDING) {             // VU is still reading the card
            if (!reqMatches(req)) { stray(Kwp.NEGATIVE); return; }   // "pending" for a request we never sent: not a sign of life
            pendingCount++;
            link.progress("ВУ читает карту… (" + pendingCount + ")");
            return;
        }
        if (state == State.STOP0) {                     // nothing to stop is fine
            if (req == Kwp.SID_STOP_COMM) toStart(false); else stray(Kwp.NEGATIVE);
            return;
        }
        if (state == State.START && stop0Late && req == Kwp.SID_STOP_COMM) { stop0Late = false; return; }
        if (state == State.STOP) { if (req == Kwp.SID_STOP_COMM) finish(); else stray(Kwp.NEGATIVE); return; }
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
        // TT-R2-006: five separate claims, none of them "complete" or "authentic"
        status = new DownloadStatus(eofSeen, err == null, closeConfirmed);
        if (err != null) { state = State.FAILED; link.failed("файл повреждён: " + err, false); return; }
        link.finished(ddd);
    }

    /** Called by the transport after a long silence from the VU. */
    void timeout() {
        if (ended()) return;
        if (fileComplete()) { finish(); return; }
        fail("таймаут в состоянии " + state + (blocks() > 0 ? " после блока " + blocks() : ""), true);
    }

    /**
     * Absolute deadlines, independent of VU traffic (ResponsePending or stray segments do not extend them). Call it
     * from the transport's periodic watchdog.
     */
    void tick() {
        if (ended() || state == State.IDLE) return;
        long now = clock.now();
        // Phase 1 (TT-R2-001): the request is still with the transport (credits, GATT busy, ATT callback). Bounded on its own;
        // it is not a VU timeout and must not start the VU's response clock.
        if (!reqWritten && now - queuedAt > QUEUE_MS) {
            reasonCode = "QUEUE_TIMEOUT";
            fail("запрос не ушёл в канал за " + (QUEUE_MS / 1000) + " с (нет кредитов на запись или запись не подтверждена), состояние " + state,
                    state != State.STOP0);                  // nothing was sent yet in STOP0: there is nothing to stop
            return;
        }
        if (budgetOpen) return;                             // the first attempt of this step is not confirmed written: nothing to count
        long el = now - budgetStart;                        // absolute: retries and repeated blocks do not restart it (TT-R2-003)
        switch (state) {
            case STOP0:
                if (el > STOP0_MS) {                    // the first StopCommunication is hygiene, not a gate
                    link.progress("ВУ не ответил на сброс сессии — продолжаю со StartCommunication");
                    toStart(true);
                }
                break;
            case START: case DIAG: case UPLOAD: case EXIT:
                if (el > STEP_MS) { reasonCode = "STEP_TIMEOUT"; fail("таймаут ответа ВУ в состоянии " + state, true); }
                break;
            case TRANSFER:
                if (el > (blocks() == 0 ? FIRST_BLOCK_MS : BLOCK_MS)) {
                    reasonCode = blocks() == 0 ? "FIRST_BLOCK_DEADLINE" : "BLOCK_DEADLINE";
                    fail("ВУ не отдаёт " + (blocks() == 0 ? "первый блок" : "блок " + (blocks() + 1)) + " слишком долго", true);
                }
                break;
            case STOP:
                if (el > CLOSE_MS) finish();            // the file is complete, only the confirmation is missing
                break;
            default:
        }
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
        // SE5000_LAB only: two silent repeats in a row: besides a lost ack the VU may simply have no credit left. Credit first, then the ack.
        if (policy.extraCredits && retriesThisBlock == policy.stallCreditAtRetry) grantExtra(policy.stallCredit, "ВУ молчит");
        link.progress("ВУ молчит после блока " + blocks() + ": повтор " + retriesThisBlock + "/" + MAX_RETRIES_PER_BLOCK
                + " (всего " + retries + ")");
        reqRetry(lastAck);                              // a new attempt, the absolute budget of the block is not restarted (TT-R2-003)
        return true;
    }

    boolean ended() { return state == State.DONE || state == State.FAILED; }
    int retries() { return retries; }

    /** The last data block was received and checked; only the closing exchange is open. */
    private boolean fileComplete() { return eofSeen && (state == State.EXIT || state == State.STOP); }

    void cancel() {
        if (ended()) return;
        boolean stop = state != State.IDLE;             // nothing to stop before the first request
        state = State.FAILED;                           // the user decided: no "rescue" delivery of a half-closed file
        link.failed("отменено", stop);
    }

    /** Transport-level failure (segments, GATT): routed here so it is reported once. */
    void transportError(String why) {
        if (fileComplete()) { finish(); return; }       // all data is here; do not lose it because the closing exchange broke
        fail(why, true);
    }

    private void fail(String why, boolean sendStop) {
        if (ended()) return;                            // report once, stop once
        if (fileComplete()) { finish(); return; }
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
