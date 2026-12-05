package org.tacholab.app;

/**
 * Phone-side TX credits of the CORTE "Smart Tachograph V2: Transport protocol for ITS" serial port service.
 *
 * Spec 4.1/4.2.3/4.6.2: the central writes credits (what the VU may indicate to us); the VU answers with a
 * credit indication = how many packets WE may write. Received credits are added to the remaining ones,
 * each FIFO write consumes one, 0xFF (-1) closes the flow-control connection.
 *
 * Field fallback: the reference capture shows a working session without any credit indication from the VU.
 * If none arrives within the handshake window, we switch to LEGACY (no gating) instead of deadlocking.
 * Pure Java: unit-tested on the JVM.
 */
final class FlowControl {
    enum Mode { HANDSHAKE, SPEC, LEGACY, CLOSED }

    private Mode mode = Mode.HANDSHAKE;
    private int txCredits;
    private int granted;

    Mode mode() { return mode; }
    int txCredits() { return txCredits; }
    int granted() { return granted; }

    /** A credit indication from the VU. @return false if the VU closed the connection (0xFF). */
    boolean onCreditIndication(int value) {
        value &= 0xFF;
        if (value == CardDownload.CREDIT_DISCONNECT) { mode = Mode.CLOSED; txCredits = 0; return false; }
        if (mode == Mode.HANDSHAKE || mode == Mode.LEGACY) mode = Mode.SPEC;
        txCredits += value;
        granted += value;
        return true;
    }

    /** The handshake window expired without a credit indication. */
    void handshakeTimeout() { if (mode == Mode.HANDSHAKE) mode = Mode.LEGACY; }

    /**
     * May a FIFO packet be written now?
     * @param closing StopCommunication on the way out is allowed even without credits (the session ends anyway).
     */
    boolean canWrite(boolean closing) {
        switch (mode) {
            case SPEC: return txCredits > 0 || closing;
            case LEGACY: return true;
            case HANDSHAKE: return closing;
            default: return false;
        }
    }

    void onFifoWrite() { if (mode == Mode.SPEC && txCredits > 0) txCredits--; }
}
