package org.tacholab.app;

import java.util.ArrayList;
import java.util.List;
import java.util.Objects;

/**
 * Independent review round 2 (TT-R2-001..006, 2026-12-12): orchestration regression tests R2-T01..R2-T22.
 *
 * The Rig below wires the REAL OpQueue, FlowControl, WriteTracker, SessionGuard, TransportPolicy and CardDownload exactly the way
 * DownloadActivity does (one GATT operation in flight, ATT confirmation arriving later, ACK pacing, credit handshake window,
 * write-response timeout), against a fake clock and a scripted VU. What is NOT executed here is the Android glue itself
 * (BluetoothGattCallback, Handler, Activity lifecycle): it is covered by compilation and by review only. R2-T14 and the real
 * radio part of R2-T22 therefore stay open until an Android runtime / device run exists.
 * No real card data.
 */
public class Round2Test {
    static int fail = 0, pass = 0;
    static void ck(String n, Object got, Object want) {
        boolean ok = Objects.equals(got, want);
        if (ok) pass++; else fail++;
        System.out.println((ok ? "PASS " : "FAIL ") + n + (ok ? "" : "  got=" + got + " want=" + want));
    }
    static byte[] vu(int... d) { return ProtocolTest.vu(d); }
    static int[] block(int ctr, int n) { return SpecTransportTest.block(ctr, n); }

    // ============================================================================================ the rig

    static final class Clk implements CardDownload.Clock { long t; public long now() { return t; } }

    static final class Rig implements CardDownload.Link {
        final Clk clk = new Clk();
        final OpQueue ops = new OpQueue();
        FlowControl flow = new FlowControl();
        final WriteTracker wt = new WriteTracker();
        final SessionGuard guard = new SessionGuard();
        final CardDownload cd;
        boolean busy, handshakeTimerStarted, handshakePending, flowClosing, inFlightFifo;
        long issuedAt, lastAckAt;
        int mtu = 23, opSeq, fifoWrites, creditWrites, droppedAcks, ignoredCallbacks;
        final List<String> wire = new ArrayList<String>();       // what really left the phone, in order
        final List<Integer> fifoSid = new ArrayList<Integer>();
        final List<long[]> sched = new ArrayList<long[]>();      // {time, id}
        final List<Runnable> schedRun = new ArrayList<Runnable>();
        String error; boolean errorStop; byte[] result;

        Rig() { this(TransportPolicy.STRICT); }
        Rig(TransportPolicy p) { cd = new CardDownload(this, 1, clk, p); }

        // ---- CardDownload.Link, as DownloadActivity implements it
        public void send(final byte[] seg) {
            final int rid = cd.requestId();
            if (Kwp.ackCounter(seg) < 0) { write(true, seg, rid); return; }
            long at = Math.max(clk.t + 40, lastAckAt + 265); lastAckAt = at;
            later(at, guard.wrap(new Runnable() { public void run() {
                if (!cd.ended() && cd.requestId() == rid) write(true, seg, rid); else droppedAcks++;
            } }));
        }
        public void credit(int n) {
            if (!handshakeTimerStarted) { handshakeTimerStarted = true; handshakePending = true; }
            write(false, new byte[]{(byte) n}, 0);
        }
        public void progress(String s) { }
        public void finished(byte[] d) { result = d; closeFlow(); }
        public void failed(String r, boolean stop) { error = r; errorStop = stop; }

        void write(final boolean fifo, final byte[] v, int rid) {
            if (fifo && !Kwp.fitsMtu(v, mtu)) { cd.transportError("не помещается в MTU"); return; }
            ops.add(new OpQueue.Op(new Runnable() { public void run() {
                if (fifo) { fifoWrites++; fifoSid.add(Kwp.ackCounter(v) >= 0 ? 0x83 : Kwp.requestSid(v)); wire.add("FIFO " + hex(Kwp.requestSid(v))); }
                else { creditWrites++; wire.add("CRED " + (v[0] & 0xFF)); }
            } }, fifo, rid));
            runNext();
        }
        static String hex(int b) { return Integer.toHexString(b); }

        void runNext() {
            if (busy || wt.ambiguous()) return;
            OpQueue.Op op = ops.next(flow);
            if (op == null) return;
            busy = true; opSeq++; issuedAt = clk.t; inFlightFifo = op.fifo;
            wt.begin(guard.epoch(), opSeq, op.fifo, op.reqId, clk.t);
            op.run.run();
        }

        /** The stack confirms the write in flight (ATT write response / onCharacteristicWrite). */
        WriteTracker.Kind confirm() { return confirm(inFlightFifo); }
        WriteTracker.Kind confirm(boolean fifoChar) {
            WriteTracker.Kind k = wt.complete(guard.epoch(), fifoChar);
            if (k != WriteTracker.Kind.MATCH) { ignoredCallbacks++; return k; }
            busy = false;
            int rid = wt.reqId();
            if (!fifoChar && handshakePending) { handshakePending = false; startHandshakeWindow(); }
            else if (fifoChar) cd.onRequestWritten(rid);
            runNext();
            return k;
        }

        void startHandshakeWindow() {
            later(clk.t + 2500, guard.wrap(new Runnable() { public void run() {
                if (flow.mode() != FlowControl.Mode.HANDSHAKE) return;
                if (flow.handshakeTimeout()) return;
                cd.transportError("нет кредитов ВУ за 2.5 с");
            } }));
        }

        /** Credits indication from the VU, raw payload as Android delivers it. */
        FlowControl.Outcome vuCredits(int... bytes) {
            byte[] p = new byte[bytes.length]; for (int i = 0; i < p.length; i++) p[i] = (byte) bytes[i];
            return vuCreditsRaw(p);
        }
        FlowControl.Outcome vuCreditsRaw(byte[] p) {
            FlowControl.Outcome o = flow.onCreditPayload(p);
            if (o == FlowControl.Outcome.REFUSED && !flowClosing && !cd.ended() && flow.mode() == FlowControl.Mode.CLOSED) cd.transportError("ВУ закрыл канал (0xFF)");
            if (o == FlowControl.Outcome.ACCEPTED) runNext();
            return o;
        }

        void vuFrame(int... d) { cd.onIndication(); cd.onFrame(vu(d)); }

        void closeFlow() {
            if (flowClosing) return;
            flowClosing = true;
            ops.add(new OpQueue.Op(new Runnable() { public void run() { ops.dropFifo(); wire.add("CRED 255"); } }, false));
            runNext();
        }

        // ---- time
        void later(long at, Runnable r) { sched.add(new long[]{at, schedRun.size()}); schedRun.add(r); }
        /** Advance by 100 ms steps; the watchdog (cd.tick + ATT write-response timeout) runs every step like the 500 ms handler. */
        void advanceTo(long t) {
            while (clk.t < t) {
                clk.t = Math.min(t, clk.t + 100);
                for (int i = 0; i < sched.size(); i++) {
                    long[] s = sched.get(i);
                    if (s[0] >= 0 && s[0] <= clk.t) { s[0] = -1; schedRun.get((int) s[1]).run(); }
                }
                if (busy && clk.t - issuedAt > WriteTracker.WRITE_RESPONSE_TIMEOUT_MS && !wt.ambiguous()) {
                    wt.markAmbiguous();
                    cd.transportError("нет ответа на запись");
                }
                cd.tick();
            }
        }
        /** The stack confirms whatever is still in flight (bounded). */
        void drain() { for (int i = 0; i < 6 && busy; i++) confirm(); }
        int count(String prefix) { int n = 0; for (String w : wire) if (w.startsWith(prefix)) n++; return n; }
    }

    /** Drives a Rig through the healthy start: credits written at once, VU grants {@code grant}, every write confirmed after {@code ackDelay}. */
    static void healthyStart(Rig r, int grant, long ackDelay) {
        r.cd.start();
        r.advanceTo(r.clk.t + ackDelay); r.confirm();                    // Credits write confirmed
        r.vuCredits(grant);
    }

    public static void main(String[] a) {
        lifecycleSuite();
        creditSuite();
        correlationSuite();
        deadlineSuite();
        policySuite();
        statusSuite();
        closingSuite();
        endToEndSuite();
        System.out.println(fail == 0 ? "RESULT: all passed (" + pass + ")" : "RESULT: " + fail + " failed");
        if (fail != 0) System.exit(1);
    }

    // ============================================================================================ TT-R2-001

    static void lifecycleSuite() {
        System.out.println("== TT-R2-001 request lifecycle: STOP0 does not expire before it is sent ==");
        // R2-T01: the Credits write is confirmed only after 4 s, the VU grants at 4.1 s, the STOP0 write is confirmed at 4.2 s
        Rig r = new Rig();
        r.cd.start();
        r.advanceTo(3100);
        ck("R2-T01 t=3.1 s, Credits write not confirmed yet: still STOP0, START not queued (HEAD: START/2)", r.cd.state() + "/" + r.cd.requestId(), "STOP0/1");
        r.advanceTo(4000); r.confirm();
        r.advanceTo(4100); r.vuCredits(32);
        ck("R2-T01 STOP0 leaves the phone only after the credit grant, exactly once", r.count("FIFO 82"), 1);
        r.advanceTo(4200); r.confirm();
        r.advanceTo(7100);
        ck("R2-T01 3 s of VU silence are counted from the CONFIRMED write (4.2 s): still waiting at 7.1 s", r.cd.state(), CardDownload.State.STOP0);
        r.advanceTo(7300);
        ck("R2-T01 silence after a sent STOP0: START goes out exactly once", r.cd.state() + "/" + r.count("FIFO 81"), "START/1");
        r.confirm();
        ck("R2-T01 STOP0 first, START second, one write each", r.wire.toString(), "[CRED 110, FIFO 82, FIFO 81]");

        // R2-T02: the credit indication arrives BEFORE the Credits write callback
        Rig e = new Rig();
        e.cd.start();
        e.advanceTo(1000); e.vuCredits(32);
        ck("R2-T02 early credit indication: gate is open but the GATT is busy, nothing written yet", e.count("FIFO") + "/" + e.flow.mode(), "0/SPEC");
        e.advanceTo(4000); e.confirm();
        ck("R2-T02 callback arrives: the single STOP0 goes out", e.count("FIFO 82"), 1);
        e.advanceTo(9000);
        ck("R2-T02 the handshake timer of the late callback is a no-op (no failure)", e.error, null);

        // R2-T05: no positive credit at all -> bounded refusal, zero FIFO writes
        Rig n = new Rig();
        n.cd.start(); n.advanceTo(100); n.confirm(); n.advanceTo(2700);
        ck("R2-T05 no credit indication within the window: controlled failure", n.cd.state() + "/" + (n.error != null), "FAILED/true");
        ck("R2-T05 zero FIFO writes without a grant", n.fifoWrites, 0);
        n.vuCredits(32); n.advanceTo(6000);
        ck("R2-T05 a late grant does not resurrect the dead session", n.fifoWrites + "/" + n.flow.mode(), "0/NO_CREDITS");

        // mid-session balance 0: bounded wait, controlled failure
        Rig z = new Rig();
        healthyStart(z, 1, 100);                                                        // exactly one credit: STOP0 uses it
        z.advanceTo(300); z.confirm();                                                  // STOP0 confirmed
        z.vuFrame(0xC2);                                                                // -> START queued, no credit left
        z.advanceTo(300 + CardDownload.QUEUE_MS - 100);
        ck("balance 0: START is waiting for a credit, not failed yet", z.cd.state() + "/" + z.fifoWrites, "START/1");
        z.advanceTo(300 + CardDownload.QUEUE_MS + 200);
        ck("balance 0 for QUEUE_MS: controlled failure with its own reason code", z.cd.state() + "/" + z.cd.reasonCode() + "/" + z.fifoWrites, "FAILED/QUEUE_TIMEOUT/1");
        ck("...and the VU's response clock never started for the unsent START", z.error.contains("не ушёл в канал"), true);

        // the answer arrives before the callback AND before the grant of the next credit: not lost
        Rig q = new Rig();
        healthyStart(q, 5, 100);
        q.advanceTo(200); q.confirm();                                                  // STOP0 confirmed
        q.vuFrame(0xC2);                                                                // START request id 2 written + confirmed
        q.advanceTo(300); q.confirm();
        ck("answers keep the machine moving through the queue", q.cd.state(), CardDownload.State.START);
    }

    // ============================================================================================ TT-R2-004

    static void creditSuite() {
        System.out.println("== TT-R2-004 credits payload and zero grant ==");
        FlowControl f = new FlowControl();
        ck("R2-T07 null payload", f.onCreditPayload(null) + "/" + f.txCredits() + "/" + f.mode(), "MALFORMED/0/HANDSHAKE");
        ck("R2-T07 empty payload", f.onCreditPayload(new byte[0]) + "/" + f.txCredits(), "MALFORMED/0");
        ck("R2-T07 2-byte payload is not 'first byte' any more", f.onCreditPayload(new byte[]{7, 9}) + "/" + f.txCredits() + "/" + f.mode(), "MALFORMED/0/HANDSHAKE");
        ck("R2-T07 3-byte payload", f.onCreditPayload(new byte[]{1, 2, 3}) + "/" + f.txCredits(), "MALFORMED/0");
        ck("R2-T07 malformed payloads never open the gate", f.canWrite() + "/" + f.handshakeTimeout() + "/" + f.mode(), "false/false/NO_CREDITS");

        FlowControl g = new FlowControl();
        ck("R2-T06 zero grant is valid but opens nothing", g.onCreditPayload(new byte[]{0}) + "/" + g.mode() + "/" + g.canWrite() + "/" + g.zeroGrants(), "ACCEPTED/HANDSHAKE/false/1");
        ck("R2-T06 repeated zero grants still open nothing", g.onCreditPayload(new byte[]{0}) + "/" + g.mode() + "/" + g.txCredits(), "ACCEPTED/HANDSHAKE/0");
        ck("R2-T06 a positive grant after zero grants opens the channel", g.onCreditPayload(new byte[]{1}) + "/" + g.mode() + "/" + g.txCredits() + "/" + g.canWrite(), "ACCEPTED/SPEC/1/true");
        ck("repeated grants add up", g.onCreditPayload(new byte[]{(byte) 254}) + "/" + g.txCredits(), "ACCEPTED/255");
        ck("0xFF is the disconnect, never a balance", g.onCreditPayload(new byte[]{(byte) 0xFF}) + "/" + g.mode() + "/" + g.txCredits(), "REFUSED/CLOSED/0");
        ck("R2-T08 grant after CLOSED does not resume", g.onCreditPayload(new byte[]{5}) + "/" + g.canWrite() + "/" + g.txCredits(), "REFUSED/false/0");
        FlowControl h = new FlowControl(); h.handshakeTimeout();
        ck("R2-T08 grant after NO_CREDITS does not resume", h.onCreditPayload(new byte[]{5}) + "/" + h.canWrite() + "/" + h.mode(), "REFUSED/false/NO_CREDITS");
        FlowControl b = new FlowControl();
        ck("boundary values 1 / 254 / 255-as-disconnect", b.onCreditPayload(new byte[]{1}) + "/" + b.onCreditPayload(new byte[]{(byte) 254}) + "/" + b.txCredits(), "ACCEPTED/ACCEPTED/255");

        // orchestration: zero grant, then positive grant inside the window
        Rig r = new Rig();
        r.cd.start(); r.advanceTo(100); r.confirm();
        r.advanceTo(500); r.vuCredits(0);
        ck("R2-T06 rig: after a zero grant the FIFO stays blocked", r.fifoWrites + "/" + r.flow.mode(), "0/HANDSHAKE");
        r.advanceTo(1500); r.vuCredits(3);
        ck("R2-T06 rig: positive grant inside the window: STOP0 goes out, no failure", r.count("FIFO 82") + "/" + r.error, "1/null");
        // zero grants only: bounded wait
        Rig zz = new Rig();
        zz.cd.start(); zz.advanceTo(100); zz.confirm(); zz.advanceTo(600); zz.vuCredits(0); zz.advanceTo(1200); zz.vuCredits(0); zz.advanceTo(2700);
        ck("R2-T06 only zero grants: the wait is bounded (window from the confirmed write), zero FIFO writes", zz.cd.state() + "/" + zz.fifoWrites, "FAILED/0");
        // malformed on the rig
        Rig m = new Rig();
        m.cd.start(); m.advanceTo(100); m.confirm();
        m.vuCreditsRaw(new byte[]{9, 9}); m.vuCreditsRaw(new byte[0]);
        ck("R2-T07 rig: malformed credit changes no balance, FIFO stays blocked", m.flow.txCredits() + "/" + m.fifoWrites, "0/0");
    }

    // ============================================================================================ TT-R2-002

    static void correlationSuite() {
        System.out.println("== TT-R2-002 write confirmation is tied to the request it was issued for ==");
        // R2-T03: the VU answers (DIAG request) BEFORE the stack confirms the write of the previous request
        Rig r = new Rig();
        healthyStart(r, 32, 100);
        r.advanceTo(200); r.confirm();                                                  // STOP0 confirmed
        r.vuFrame(0xC2);                                                                // START, issued
        r.advanceTo(300);
        int startReq = r.cd.requestId();
        r.vuFrame(0xC1, 0xEA, 0x8F);                                                    // answer to START arrives before its write callback
        int diagReq = r.cd.requestId();
        ck("R2-T03 the answer created a new request while the old write is still unconfirmed", diagReq == startReq + 1 && r.cd.state() == CardDownload.State.DIAG, true);
        r.advanceTo(25000);
        ck("R2-T03 the callback never comes: the ATT write timeout ends it, DIAG's own response clock never ran (no STEP_TIMEOUT)",
                r.cd.state() + "/" + r.cd.reasonCode() + "/" + r.error, "FAILED/null/нет ответа на запись");

        Rig s = new Rig();
        healthyStart(s, 32, 100);
        s.advanceTo(200); s.confirm(); s.vuFrame(0xC2); s.advanceTo(300);
        s.vuFrame(0xC1, 0xEA, 0x8F);                                                    // DIAG request is queued behind the unconfirmed START write
        s.advanceTo(5000);
        WriteTracker.Kind k = s.confirm();                                              // the late callback of START (request 2)
        ck("R2-T03 the late callback belongs to the START op", k, WriteTracker.Kind.MATCH);
        s.advanceTo(5100);
        ck("R2-T03 DIAG (request 3) is issued after it, its own write not confirmed yet", s.cd.state() + "/" + s.count("FIFO 10"), "DIAG/1");
        s.advanceTo(11000); s.confirm();                                                // DIAG's own confirmation, 6 s later
        s.advanceTo(25200);
        ck("R2-T03 the stale START callback at 5 s did not start DIAG's budget (HEAD would have failed it at 25 s)", s.cd.state(), CardDownload.State.DIAG);
        s.advanceTo(31200);
        ck("R2-T04 DIAG expires STEP_MS after ITS OWN confirmed write (11 s)", s.cd.state() + "/" + s.cd.reasonCode(), "FAILED/STEP_TIMEOUT");

        // the old probe: a repeated / foreign confirmation of the same op does not move any deadline
        Rig d = new Rig();
        d.cd.start(); d.advanceTo(100); d.confirm(); d.vuCredits(32);                    // STOP0 issued at 100, never confirmed
        d.advanceTo(1000); d.cd.onRequestWritten(999); d.cd.onRequestWritten(0); d.cd.onRequestWritten(d.cd.requestId() + 1);
        d.advanceTo(5000);
        ck("foreign / future request ids confirm nothing: STOP0's 3 s clock did not start", d.cd.state(), CardDownload.State.STOP0);

        // R2-T09: ATT timeout, then a late callback
        Rig t = new Rig();
        healthyStart(t, 32, 100);
        t.advanceTo(200); t.confirm();                                                  // STOP0 confirmed
        t.vuFrame(0xC2);                                                                // START issued
        t.advanceTo(200 + WriteTracker.WRITE_RESPONSE_TIMEOUT_MS + 300);            // no ATT response for 8 s
        int writesAtTimeout = t.fifoWrites;
        ck("R2-T09 ATT timeout: channel is ambiguous, the session fails once", t.wt.ambiguous() + "/" + (t.error != null), "true/true");
        WriteTracker.Kind late = t.confirm();
        t.vuCredits(32);
        ck("R2-T09 late callback is ignored and starts nothing", late + "/" + (t.fifoWrites == writesAtTimeout) + "/" + t.busy, "AMBIGUOUS_CHANNEL/true/true");
        t.write(true, Kwp.segment(Kwp.stopCommunication()), 0);
        ck("R2-T09 nothing is ever written on the ambiguous channel (not even a Stop)", t.fifoWrites == writesAtTimeout, true);

        // R2-T12: a deferred ACK whose request has been replaced is not sent
        Rig p = new Rig();
        p.cd.start(); p.advanceTo(50); p.confirm(); p.vuCredits(32); p.advanceTo(100); p.confirm();
        p.vuFrame(0xC2); p.advanceTo(150); p.confirm();
        p.vuFrame(0xC1, 0xEA, 0x8F); p.advanceTo(200); p.confirm();
        p.vuFrame(0x50, 0x81); p.advanceTo(250); p.confirm();
        p.vuFrame(0x75, 0x00, 0xFF); p.advanceTo(300); p.confirm();                     // card request issued
        p.vuFrame(block(1, 255));                                                       // block 1 -> ACK(2) scheduled (paced), request id N
        int ackReq = p.cd.requestId();
        p.cd.retryStall();                                                              // before it leaves, a newer attempt replaces it (id N+1)
        ck("R2-T12 the retry is a new request id", p.cd.requestId(), ackReq + 1);
        p.advanceTo(2000);
        ck("R2-T12 the deferred ACK of the replaced request is not written, only the current one is", p.count("FIFO 83") + "/" + p.droppedAcks, "1/1");

        Rig q = new Rig();
        q.cd.start(); q.advanceTo(50); q.confirm(); q.vuCredits(32); q.advanceTo(100); q.confirm();
        q.vuFrame(0xC2); q.advanceTo(150); q.confirm();
        q.vuFrame(0xC1, 0xEA, 0x8F); q.advanceTo(200); q.confirm();
        q.vuFrame(0x50, 0x81); q.advanceTo(250); q.confirm();
        q.vuFrame(0x75, 0x00, 0xFF); q.advanceTo(300); q.confirm();
        q.vuFrame(block(1, 255)); q.advanceTo(700); q.confirm();
        ck("R2-T04 an undisturbed ACK is written and confirmed", q.count("FIFO 83") + "/" + q.droppedAcks, "1/0");

        // R2-T13: reconnect (new epoch) + stale callbacks
        Rig e = new Rig();
        healthyStart(e, 32, 100);                                                       // STOP0 in flight, epoch 0
        WriteTracker old = e.wt;
        e.guard.next();                                                                 // connect(): new session
        ck("R2-T13 a callback of the old epoch does not match", old.complete(e.guard.epoch(), true), WriteTracker.Kind.STALE_EPOCH);
        e.wt.reset();
        ck("R2-T13 after the new session started nothing is in flight: a stale callback is ignored", e.wt.complete(e.guard.epoch(), true), WriteTracker.Kind.NO_ACTIVE_OP);
        e.wt.begin(e.guard.epoch(), 1, false, 0, 0);
        ck("a callback for the other characteristic means the correlation is lost", e.wt.complete(e.guard.epoch(), true), WriteTracker.Kind.WRONG_CHARACTERISTIC);
        ck("a WRONG_CHARACTERISTIC miss leaves the operation in flight untouched", e.wt.active(), true);
    }

    // ============================================================================================ TT-R2-003

    /** Rig in TRANSFER with block 1 received and its ACK written at the returned time. */
    static Rig toBlock1(long ackWrittenAt) {
        Rig r = new Rig();
        r.cd.start(); r.advanceTo(10); r.confirm(); r.vuCredits(200); r.advanceTo(20); r.confirm();
        r.vuFrame(0xC2); r.advanceTo(30); r.confirm();
        r.vuFrame(0xC1, 0xEA, 0x8F); r.advanceTo(40); r.confirm();
        r.vuFrame(0x50, 0x81); r.advanceTo(50); r.confirm();
        r.vuFrame(0x75, 0x00, 0xFF); r.advanceTo(60); r.confirm();                       // card request confirmed
        r.advanceTo(ackWrittenAt - 400);
        r.vuFrame(block(1, 255));                                                        // ACK(2) is paced ~265 ms
        r.advanceTo(ackWrittenAt); r.confirm();
        return r;
    }

    static void deadlineSuite() {
        System.out.println("== TT-R2-003 absolute block deadline, retries and repeats do not restart it ==");
        // R2-T10: ACK confirmed at t0; retries every 11 s (each written + confirmed); the budget ends BLOCK_MS after t0
        Rig r = toBlock1(1000);
        long t0 = 1000;
        for (int i = 1; i <= 5; i++) {
            r.advanceTo(t0 + i * 11000L);
            boolean sent = r.cd.retryStall();
            r.advanceTo(t0 + i * 11000L + 450); r.confirm();
            ck("R2-T10 retry " + i + " sent and written", sent, true);
        }
        r.advanceTo(t0 + CardDownload.BLOCK_MS - 100);
        ck("R2-T10 just before the absolute deadline: waiting", r.cd.state(), CardDownload.State.TRANSFER);
        r.advanceTo(t0 + CardDownload.BLOCK_MS + 200);
        ck("R2-T10 5 retries did not move it (HEAD: still TRANSFER at 61 s)", r.cd.state() + "/" + r.cd.reasonCode(), "FAILED/BLOCK_DEADLINE");

        // a repeated block (VU repeats after our retry) does not move it either
        Rig d = toBlock1(1000);
        d.advanceTo(30000); d.cd.retryStall(); d.advanceTo(30450); d.confirm();
        d.vuFrame(block(1, 255));                                                        // the VU repeats block 1
        d.advanceTo(30900); d.confirm();
        d.advanceTo(1000 + CardDownload.BLOCK_MS + 200);
        ck("R2-T10 a repeated block is not progress: the original budget ends the wait", d.cd.state() + "/" + d.cd.reasonCode(), "FAILED/BLOCK_DEADLINE");

        // R2-T11: a new valid block opens a new budget
        Rig n = toBlock1(1000);
        n.advanceTo(50000);
        n.vuFrame(block(2, 255)); n.advanceTo(50400); n.confirm();                       // ACK(3) confirmed at 50.4 s
        n.advanceTo(50400 + CardDownload.BLOCK_MS - 100);
        ck("R2-T11 new valid block: new budget (alive 59.9 s after its ACK, 109 s after the first)", n.cd.state(), CardDownload.State.TRANSFER);
        n.advanceTo(50400 + CardDownload.BLOCK_MS + 200);
        ck("R2-T11 ...and it ends BLOCK_MS after the new ACK", n.cd.state() + "/" + n.cd.reasonCode(), "FAILED/BLOCK_DEADLINE");

        // pending responses do not extend, and a pending for a request we never sent is stray
        Rig p = toBlock1(1000);
        for (long t = 2000; t < 1000 + CardDownload.BLOCK_MS; t += 1000) { p.advanceTo(t); p.vuFrame(0x7F, 0x83, 0x78); }
        p.advanceTo(1000 + CardDownload.BLOCK_MS + 200);
        ck("pending 0x78 every second cannot hold the block beyond its budget", p.cd.state() + "/" + p.cd.reasonCode(), "FAILED/BLOCK_DEADLINE");
        Rig w = new Rig(); w.cd.start(); w.advanceTo(10); w.confirm(); w.vuCredits(9); w.advanceTo(20); w.confirm();
        w.vuFrame(0xC2); w.advanceTo(30); w.confirm(); w.vuFrame(0xC1, 0xEA, 0x8F); w.advanceTo(40); w.confirm();
        w.vuFrame(0x50, 0x81); w.advanceTo(50); w.confirm(); w.vuFrame(0x75, 0x00, 0xFF); w.advanceTo(60); w.confirm();
        w.vuFrame(0x7F, 0x83, 0x78);
        ck("NRC precision: before the first block only the card request can be pending (0x83 pending is stray)", w.cd.pendingResponses(), 0);
        w.vuFrame(0x7F, 0x36, 0x78);
        ck("NRC precision: the card request pending is counted", w.cd.pendingResponses(), 1);
        // the first-block budget
        w.advanceTo(60 + CardDownload.FIRST_BLOCK_MS + 200);
        ck("first block: absolute FIRST_BLOCK_MS from the confirmed card request", w.cd.state() + "/" + w.cd.reasonCode(), "FAILED/FIRST_BLOCK_DEADLINE");
    }

    // ============================================================================================ TT-R2-005

    static void policySuite() {
        System.out.println("== TT-R2-005 vendor hypothesis is isolated in an explicit lab profile ==");
        ck("default constructor is STRICT", new CardDownload(new ProtocolTest.FakeLink(), 1).policy().profile, TransportPolicy.Profile.STRICT);
        ck("profile is chosen by an explicit switch only", TransportPolicy.of(false).profile + "/" + TransportPolicy.of(true).profile, "STRICT/SE5000_LAB");
        ck("effective policy is loggable and has no personal data", TransportPolicy.STRICT.describe() + " | " + TransportPolicy.SE5000_LAB.describe(),
                "STRICT v1 extraCredits=false | SE5000_LAB v1 extraCredits=true cap=120 drop=2 stall=32@retry3");

        for (TransportPolicy p : new TransportPolicy[]{TransportPolicy.STRICT, TransportPolicy.SE5000_LAB}) {
            Rig r = new Rig(p);
            r.cd.start(); r.advanceTo(10); r.confirm(); r.vuCredits(200); r.advanceTo(20); r.confirm();
            r.vuFrame(0xC2); r.advanceTo(30); r.confirm(); r.vuFrame(0xC1, 0xEA, 0x8F); r.advanceTo(40); r.confirm();
            r.vuFrame(0x50, 0x81); r.advanceTo(50); r.confirm(); r.vuFrame(0x75, 0x00, 0xFF); r.advanceTo(60); r.confirm();
            r.vuFrame(block(1, 255)); r.advanceTo(500); r.confirm();
            int before = r.creditWrites;
            r.cd.onPartialDropped();                                                    // partial drop
            r.drain();
            for (int i = 0; i < 4; i++) { r.advanceTo(r.clk.t + 3100); r.cd.retryStall(); r.advanceTo(r.clk.t + 450); r.drain(); }   // stall
            int extra = r.creditWrites - before;
            if (p == TransportPolicy.STRICT) ck("R2-T15 STRICT/VDO: partial drop + stall generate no speculative credit", extra, 0);
            else ck("R2-T16 SE5000_LAB: bounded, explicit compensation (drop +2, stall +32)", extra, 2);
        }
        Rig lab = new Rig(TransportPolicy.SE5000_LAB);
        lab.cd.start();
        for (int i = 0; i < 300; i++) lab.cd.onPartialDropped();
        ck("R2-T16 lab budget is not reached without the TRANSFER state (nothing granted)", lab.creditWrites, 1);
        ck("R2-T15 STRICT never lets a missing credit open the FIFO (no LEGACY in either profile)", new Rig(TransportPolicy.STRICT).flow.handshakeTimeout(), false);
    }

    // ============================================================================================ TT-R2-006

    static void statusSuite() {
        System.out.println("== TT-R2-006 what a finished download claims ==");
        // R2-T17: EOF + a non-empty (fake, all-zero) signature
        ProtocolTest.FakeLink L = new ProtocolTest.FakeLink(); CardDownload cd = SpecTransportTest.toExit(L, new SpecTransportTest.FakeClock());
        cd.onFrame(vu(0x77)); cd.onFrame(vu(0xC2));
        DownloadStatus st = cd.status();
        ck("R2-T17 EOF + structure OK are reported", st.transportEof + "/" + st.structureValid, "true/true");
        ck("R2-T17 completeness stays UNKNOWN, signature NOT_VERIFIED", st.semanticCompleteness + "/" + st.signatureStatus, "UNKNOWN/NOT_VERIFIED");
        ck("R2-T17 never 'complete' / 'authentic'", st.provenComplete() + "/" + st.provenAuthentic(), "false/false");
        ck("R2-T17 summary", st.summary(), "EOF=yes structure=OK completeness=UNKNOWN signature=NOT_VERIFIED close=confirmed");

        // R2-T18: close confirmation lost
        ProtocolTest.FakeLink L2 = new ProtocolTest.FakeLink(); SpecTransportTest.FakeClock c2 = new SpecTransportTest.FakeClock();
        CardDownload d2 = SpecTransportTest.toExit(L2, c2); d2.onFrame(vu(0x77));
        c2.t = CardDownload.CLOSE_MS + 1; d2.tick();
        ck("R2-T18 file saved with a warning, close not confirmed", (L2.result != null) + "/" + d2.status().closeConfirmed + "/" + d2.status().structureValid, "true/false/true");
        ck("R2-T18 the summary says so", d2.status().summary().endsWith("close=not-confirmed"), true);

        // R2-T19: interruption before EOF
        ProtocolTest.FakeLink L3 = new ProtocolTest.FakeLink(); CardDownload d3 = SpecTransportTest.toTransfer(L3, new SpecTransportTest.FakeClock());
        d3.onFrame(vu(block(1, 255))); d3.onFrame(vu(block(2, 255)));
        d3.transportError("link lost");
        ck("R2-T19 cut before EOF: no file, no success, no EOF flag", (L3.result == null) + "/" + d3.status().transportEof + "/" + d3.state(), "true/false/FAILED");
        // truncation on a TLV boundary inside a clean EOF: never 'proven complete', and an unsigned tail is rejected
        byte[] ok = SpecTransportTest.okDdd();
        byte[] cutAtBoundary = java.util.Arrays.copyOf(ok, ok.length - (5 + 64));
        ck("R2-T19 a cut on a TLV boundary is rejected by the structure check", Ddd.validate(cutAtBoundary) != null, true);
        ck("R2-T19 even a passing structure proves no completeness", new DownloadStatus(true, Ddd.validate(ok) == null, true).provenComplete(), false);
        // user cancel keeps its semantics
        ProtocolTest.FakeLink L5 = new ProtocolTest.FakeLink(); CardDownload d5 = SpecTransportTest.toExit(L5, new SpecTransportTest.FakeClock()); d5.onFrame(vu(0x77));
        d5.cancel();
        ck("user cancel: no rescue delivery", (L5.result == null) + "/" + d5.state(), "true/FAILED");
    }

    // ============================================================================================ closing

    static void closingSuite() {
        System.out.println("== flow close and late grants (R2-T21) ==");
        Rig r = new Rig();
        healthyStart(r, 1, 100);                                                        // one credit
        r.advanceTo(200); r.confirm();
        r.ops.add(new OpQueue.Op(new Runnable() { public void run() { } }, true));      // a FIFO write waiting for a credit that never comes
        r.vuCredits(0xFF);                                                              // the VU closes the channel
        int fifoBefore = r.fifoWrites;
        r.vuCredits(20);                                                                // late grant
        r.advanceTo(2000);
        ck("R2-T21 CLOSED + late grant: no queued FIFO write is released", r.fifoWrites == fifoBefore && r.flow.canWrite() == false, true);
        ck("R2-T21 the closed state itself (not the queue contents) refuses FIFO ops", r.ops.next(r.flow) == null, true);

        Rig f = new Rig();
        f.cd.start(); f.advanceTo(50); f.confirm(); f.vuCredits(50); f.advanceTo(100); f.confirm();
        f.closeFlow();
        f.advanceTo(300); f.confirm();
        f.vuCredits(30);
        ck("our own close (0xFF) then a late grant: nothing after the close", f.wire.get(f.wire.size() - 1), "CRED 255");
    }

    // ============================================================================================ end-to-end

    // ============================================================================================ end-to-end helpers

    static void endToEndSuite() {
        System.out.println("== R2-T20/T22 end to end over the Rig: MTU 23 / 247, advancing clock, real deadlines ==");
        byte[] ddd = SpecTransportTest.syntheticDdd();
        for (int mtu : new int[]{23, 247}) {
            final Rig r = new Rig(); r.mtu = mtu;
            final byte[] f = ddd;
            final int[] vuTx = {0}, grants = {0};
            final java.util.ArrayDeque<byte[]> vuOut = new java.util.ArrayDeque<byte[]>();
            final Kwp.Reassembler re = new Kwp.Reassembler();
            r.cd.start();
            int handled = 0, creditSeen = 0, sinceGrant = 0;
            boolean firstGrant = false;
            long guardT = 0;
            while (!r.cd.ended() && guardT++ < 200000) {
                r.advanceTo(r.clk.t + 100);                                             // 100 ms of virtual time per step
                if (r.busy && r.clk.t - r.issuedAt >= 60) r.confirm();                  // the stack confirms 60 ms after the write is issued
                // the VU reacts to what the phone wrote
                while (handled < r.wire.size()) {
                    String w = r.wire.get(handled);
                    int sid = -1;
                    if (w.startsWith("CRED")) {
                        int c = Integer.parseInt(w.substring(5)); if (c != 255) vuTx[0] += c;
                        if (!firstGrant) { firstGrant = true; r.vuCredits(32); grants[0] += 32; }
                    } else {
                        sinceGrant++;
                        sid = Integer.parseInt(w.substring(5), 16);
                        int ctr = (sid == 0x83) ? nextAck(r, handled) : 0;
                        switch (sid) {
                            case 0x82: enqueue(vuOut, vu(0xC2)); break;
                            case 0x81: enqueue(vuOut, vu(0xC1, 0xEA, 0x8F)); break;
                            case 0x10: enqueue(vuOut, vu(0x50, 0x81)); break;
                            case 0x35: enqueue(vuOut, vu(0x75, 0x00, 0xFF)); break;
                            case 0x36: enqueue(vuOut, vu(0x7F, 0x36, 0x78)); enqueue(vuOut, blockFrame(f, 1)); break;
                            case 0x83: enqueue(vuOut, blockFrame(f, ctr)); break;
                            case 0x37: enqueue(vuOut, vu(0x77)); break;
                            default: break;
                        }
                        if (sinceGrant >= 16) { sinceGrant = 0; r.vuCredits(16); grants[0] += 16; }
                    }
                    handled++;
                }
                // one VU -> phone packet per step if the VU holds a credit
                while (!vuOut.isEmpty() && vuTx[0] > 0 && !r.cd.ended()) {
                    vuTx[0]--;
                    byte[] seg = vuOut.poll();
                    r.cd.onIndication();
                    try { byte[] fr = re.feed(seg); if (fr != null) r.cd.onFrame(fr); } catch (Kwp.ProtocolException e) { r.cd.transportError(e.getMessage()); }
                }
            }
            ck("R2-T20 MTU " + mtu + ": complete download, nothing lost or duplicated", r.result != null && java.util.Arrays.equals(r.result, f) && r.error == null, true);
            ck("R2-T20 MTU " + mtu + ": every FIFO write consumed a credit (writes <= grants)", r.fifoWrites <= grants[0], true);
            ck("R2-T20 MTU " + mtu + ": the deadlines never fired on a healthy transfer", r.cd.reasonCode(), null);
            ck("R2-T22 MTU " + mtu + ": orchestration status", r.cd.status().summary().startsWith("EOF=yes structure=OK completeness=UNKNOWN signature=NOT_VERIFIED"), true);
            System.out.println("  mtu=" + mtu + " blocks=" + r.cd.blocks() + " fifoWrites=" + r.fifoWrites + " droppedAcks=" + r.droppedAcks + " virtual=" + r.clk.t + " ms");
        }
    }

    static void enqueue(java.util.ArrayDeque<byte[]> q, byte[] frame) {
        int n = (frame.length + Kwp.MAX_SEGMENT_DATA - 1) / Kwp.MAX_SEGMENT_DATA;
        for (int k = 0; k < n; k++) {
            int from = k * Kwp.MAX_SEGMENT_DATA, to = Math.min(frame.length, from + Kwp.MAX_SEGMENT_DATA);
            byte[] seg = new byte[2 + to - from];
            seg[0] = (byte) (k == 0 ? n : 0); seg[1] = (byte) (k + 1);
            System.arraycopy(frame, from, seg, 2, to - from);
            q.add(seg);
        }
    }
    static byte[] blockFrame(byte[] ddd, int ctr) {
        int off = (ctr - 1) * 251, n = Math.min(251, ddd.length - off);
        int[] d = new int[4 + n]; d[0] = 0x76; d[1] = 0x06; d[2] = ctr >> 8; d[3] = ctr & 0xFF;
        for (int k = 0; k < n; k++) d[4 + k] = ddd[off + k] & 0xFF;
        return vu(d);
    }
    /** The block counter our latest ACK asked for: the Rig records only the SID, so the counter is read from the active CardDownload. */
    static int nextAck(Rig r, int wireIndex) { return r.cd.blocks() + 1; }
}
