package org.tacholab.app;

/**
 * TT-R2-002: bookkeeping of the ONE GATT write that is in flight.
 *
 * Android's onCharacteristicWrite carries no request id, so the match is built from what is certain: there is exactly one
 * operation in flight (OpQueue + opBusy), it belongs to one session epoch, and it targets one characteristic. The tracker
 * remembers the CardDownload request id the operation was issued for, so a confirmation updates THAT request and no other.
 *
 * This does not make an arbitrary duplicated callback of the same characteristic distinguishable. After an ATT timeout the
 * channel is marked ambiguous: nothing is matched again and nothing may be written on it until the GATT is closed.
 * Main-thread only. Pure Java.
 */
final class WriteTracker {
    enum Kind {
        /** The confirmation belongs to the operation in flight; {@link #reqId()} is the request it was issued for. */
        MATCH,
        /** Nothing is in flight: a duplicate or very late callback. Ignore. */
        NO_ACTIVE_OP,
        /** The operation in flight belongs to another session epoch. Ignore. */
        STALE_EPOCH,
        /** A confirmation for the other characteristic than the one in flight: the correlation is lost. */
        WRONG_CHARACTERISTIC,
        /** After an ATT timeout: whatever arrives cannot be attributed. Ignore, never reuse the channel. */
        AMBIGUOUS_CHANNEL
    }

    /** Local policy limit (not a spec value): how long the stack may take to confirm one write before the channel is not trusted. */
    static final long WRITE_RESPONSE_TIMEOUT_MS = 8000;

    private boolean active, ambiguous, fifo;
    private int epoch, opId, reqId, doneReqId, doneOpId;
    private long issuedAt;

    /** An operation was handed to the stack. {@code reqId} 0 = not an application request (credit write, flow close). */
    void begin(int epoch, int opId, boolean fifo, int reqId, long now) {
        this.active = true; this.epoch = epoch; this.opId = opId; this.fifo = fifo; this.reqId = reqId; this.issuedAt = now;
    }

    Kind complete(int epoch, boolean fifoCharacteristic) {
        if (ambiguous) return Kind.AMBIGUOUS_CHANNEL;
        if (!active) return Kind.NO_ACTIVE_OP;
        if (epoch != this.epoch) return Kind.STALE_EPOCH;
        if (fifoCharacteristic != fifo) return Kind.WRONG_CHARACTERISTIC;
        active = false; doneReqId = reqId; doneOpId = opId;
        return Kind.MATCH;
    }

    /** The stack refused the write: nothing is in flight. */
    void cancel() { active = false; }

    /** ATT response timeout: the write may or may not have reached the VU. The channel is not trusted any more. */
    void markAmbiguous() { ambiguous = true; active = false; }

    /** New GATT session. */
    void reset() { active = false; ambiguous = false; }

    boolean active() { return active; }
    boolean ambiguous() { return ambiguous; }
    /** Request id of the operation matched by the last {@link Kind#MATCH}. */
    int reqId() { return doneReqId; }
    int opId() { return doneOpId; }
    long issuedAt() { return issuedAt; }
}
