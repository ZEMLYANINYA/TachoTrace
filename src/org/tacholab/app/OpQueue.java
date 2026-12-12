package org.tacholab.app;

import java.util.ArrayDeque;
import java.util.Iterator;

/**
 * Queue of GATT operations (Android allows one in flight). TT-AUD-006: FIFO writes wait for credits, but a blocked FIFO
 * write must not hold back control writes (credit top-ups, flow-control close) queued behind it - otherwise a VU that is
 * silent for lack of OUR credits and a phone with no credits of its own wait for each other forever.
 * Order is preserved inside each class: FIFO writes leave in order, control writes leave in order.
 */
final class OpQueue {
    static final class Op {
        final Runnable run; final boolean fifo;
        /** TT-R2-002: id of the CardDownload request this write carries (0 = none: credit write, flow close). */
        final int reqId;
        Op(Runnable run, boolean fifo) { this(run, fifo, 0); }
        Op(Runnable run, boolean fifo, int reqId) { this.run = run; this.fifo = fifo; this.reqId = reqId; }
    }

    private final ArrayDeque<Op> q = new ArrayDeque<Op>();

    void add(Op op) { q.add(op); }
    int size() { return q.size(); }
    boolean isEmpty() { return q.isEmpty(); }
    void clear() { q.clear(); }

    /** Takes the first operation that may run now (consumes a credit for a FIFO write). @return null if none may run */
    Op next(FlowControl flow) {
        for (Iterator<Op> it = q.iterator(); it.hasNext(); ) {
            Op o = it.next();
            if (!o.fifo) { it.remove(); return o; }
            if (flow.canWrite()) { it.remove(); flow.onFifoWrite(); return o; }
            // blocked FIFO write: the next FIFO write is blocked by the same gate, a control write may pass
        }
        return null;
    }

    /** Drops queued FIFO writes (the flow-control connection is being closed). @return how many */
    int dropFifo() {
        int n = 0;
        for (Iterator<Op> it = q.iterator(); it.hasNext(); ) if (it.next().fifo) { it.remove(); n++; }
        return n;
    }
}
