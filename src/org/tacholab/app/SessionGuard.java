package org.tacholab.app;

/**
 * TT-AUD-007: session epoch. Every delayed task of a GATT session is wrapped; when the session ends (closeGatt) or a new
 * one starts, the epoch moves on and wrapped tasks of the old session become no-ops, so a stale ACK, handshake timer or
 * delayed close can never touch the next session. Main-thread only. Pure Java.
 */
final class SessionGuard {
    private int epoch;

    int epoch() { return epoch; }
    /** A session boundary: everything wrapped so far is stale from now on. */
    int next() { return ++epoch; }

    Runnable wrap(final Runnable r) {
        final int e = epoch;
        return new Runnable() { @Override public void run() { if (e == epoch) r.run(); } };
    }
}
