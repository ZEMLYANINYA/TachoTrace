package org.tacholab.app;

/**
 * Phone-side TX credits of the CORTE "Smart Tachograph V2: Transport protocol for ITS" serial port service.
 *
 * Spec 4.1/4.3: the central writes credits (what the VU may indicate to us); the VU answers with a credit indication
 * = how many packets WE may write. Received credits are added to the remaining ones, each FIFO write consumes one,
 * 0xFF (-1) closes the flow-control connection, and "for a credit-based connection, credits must have been received
 * before sending data on the FIFO".
 *
 * TT-AUD-001/002 (independent audit 2026-12-11): the standard mode is strict. A FIFO packet is written only with a
 * positive credit balance, with no exception for StopCommunication, and a missing credit indication is a failed
 * handshake, not a reason to drop the gate. LEGACY (no gating) exists only for lab experiments: allowLegacy=true.
 * Pure Java: unit-tested on the JVM.
 */
final class FlowControl {
    /** CLOSED: the VU sent 0xFF. NO_CREDITS: no credit indication in the handshake window (strict mode). Both are terminal. */
    enum Mode { HANDSHAKE, SPEC, LEGACY, CLOSED, NO_CREDITS }

    private final boolean allowLegacy;
    private Mode mode = Mode.HANDSHAKE;
    private int txCredits;
    private int granted;

    FlowControl() { this(false); }
    FlowControl(boolean allowLegacy) { this.allowLegacy = allowLegacy; }

    Mode mode() { return mode; }
    int txCredits() { return txCredits; }
    int granted() { return granted; }
    boolean terminal() { return mode == Mode.CLOSED || mode == Mode.NO_CREDITS; }

    /**
     * A credit indication from the VU.
     * @return false if no credit can be used any more: the VU closed the connection (0xFF) or the session is already dead.
     *         A late indication never revives a terminal session (TT-AUD-001/016).
     */
    boolean onCreditIndication(int value) {
        value &= 0xFF;
        if (terminal()) return false;
        if (value == CardDownload.CREDIT_DISCONNECT) { mode = Mode.CLOSED; txCredits = 0; return false; }
        if (mode == Mode.HANDSHAKE || mode == Mode.LEGACY) mode = Mode.SPEC;
        txCredits += value;
        granted += value;
        return true;
    }

    /**
     * The handshake window expired without a credit indication.
     * @return true if the session may go on (lab LEGACY only), false if the handshake failed (standard mode)
     */
    boolean handshakeTimeout() {
        if (mode != Mode.HANDSHAKE) return !terminal();
        if (allowLegacy) { mode = Mode.LEGACY; return true; }
        mode = Mode.NO_CREDITS;
        txCredits = 0;
        return false;
    }

    /** May a FIFO packet be written now? Never without a credit; StopCommunication gets no exception (TT-AUD-002). */
    boolean canWrite() {
        switch (mode) {
            case SPEC: return txCredits > 0;
            case LEGACY: return true;
            default: return false;
        }
    }

    void onFifoWrite() { if (mode == Mode.SPEC && txCredits > 0) txCredits--; }

    /** Credits characteristic payload: INTEGER (0..255), one byte. @return the value, or -1 for an empty payload */
    static int creditValue(byte[] payload) { return payload == null || payload.length == 0 ? -1 : payload[0] & 0xFF; }
}
