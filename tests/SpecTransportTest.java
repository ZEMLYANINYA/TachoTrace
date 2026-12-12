package org.tacholab.app;

import java.io.ByteArrayOutputStream;
import java.util.ArrayList;
import java.util.List;
import java.util.Objects;

/**
 * Independent-audit regression tests (TT-AUD-001..018, 2026-12-11).
 * Suites: SPEC = expected behaviour derived from CORTE "Smart Tachograph V2: Transport protocol for ITS" v1.0
 * (4.1 / 4.3: indications on both FIFO and Credits, "credits must have been received before sending data on the FIFO",
 * credits are INTEGER 0..255, -1 (0xFF) disconnects) or from Annex 1C Appendix 7 frame formats;
 * FAULT = deterministic fault injection (fake clock, stale callbacks, silent VU).
 * No real card data; an optional real DDD (arg 0) is only structure-checked and never committed.
 */
public class SpecTransportTest {
    static int fail = 0, pass = 0;
    static void ck(String n, Object got, Object want) {
        boolean ok = Objects.equals(got, want);
        if (ok) pass++; else fail++;
        System.out.println((ok ? "PASS " : "FAIL ") + n + (ok ? "" : "  got=" + got + " want=" + want));
    }
    static byte[] vu(int... d) { return ProtocolTest.vu(d); }

    public static void main(String[] a) throws Exception {
        kwpSuite();
        flowSuite();
        queueSuite();
        guardSuite();
        stop0Suite();
        validationSuite();
        deadlineSuite();
        duplicateSuite();
        closingSuite();
        creditGuardSuite();
        dddSuite(a);
        integrationSuite(a);
        System.out.println(fail == 0 ? "RESULT: all passed (" + pass + ")" : "RESULT: " + fail + " failed");
        if (fail != 0) System.exit(1);
    }

    // ---------------------------------------------------------------- Kwp

    static void kwpSuite() {
        System.out.println("== SPEC Kwp: framing, whitelist, ACK decoder (TT-AUD-013/017/018, parse len=0) ==");
        byte[] ack = Kwp.segment(Kwp.ackSubMessage(0x0102));
        ck("S28 factory ACK segment is 11 bytes (the old '== 10' check could never match)", ack.length, 11);
        ck("S28 ackCounter decodes the factory ACK", Kwp.ackCounter(ack), 0x0102);
        for (int c : new int[]{0, 1, 2, 255, 256, 489, 65535})
            ck("S28 ackCounter round-trip " + c, Kwp.ackCounter(Kwp.segment(Kwp.ackSubMessage(c))), c);
        ck("S28 non-ack segments are not ACKs", Kwp.ackCounter(Kwp.segment(Kwp.transferCard(1))) + "/" + Kwp.ackCounter(Kwp.segment(Kwp.stopCommunication())), "-1/-1");
        byte[] hack = ack.clone(); hack[6] = 0x36;
        ck("S28 ackCounter rejects a different SID at the ack position", Kwp.ackCounter(hack), -1);
        ck("requestSid long header", Kwp.requestSid(Kwp.segment(Kwp.startDiagnosticSession())), 0x10);
        ck("requestSid short header (StartCommunication)", Kwp.requestSid(Kwp.segment(Kwp.startCommunication())), 0x81);

        int max = 0;
        byte[][] all = {Kwp.stopCommunication(), Kwp.startCommunication(), Kwp.startDiagnosticSession(), Kwp.requestUpload(),
                Kwp.transferCard(1), Kwp.transferCard(2), Kwp.ackSubMessage(65535), Kwp.transferExit()};
        for (byte[] f : all) max = Math.max(max, Kwp.segment(f).length);
        ck("S08 largest outgoing segment is 17 bytes", max, 17);
        ck("S08 fits default MTU 23 (payload 20)", Kwp.fitsMtu(Kwp.segment(Kwp.requestUpload()), 23), true);
        ck("S08 does not fit a hypothetical MTU 19", Kwp.fitsMtu(Kwp.segment(Kwp.requestUpload()), 19), false);
        ck("S08 fits MTU 247", Kwp.fitsMtu(Kwp.segment(Kwp.requestUpload()), 247), true);

        ck("RequestUpload reference bytes unchanged", ProtocolTest.h(Kwp.requestUpload()), "80eef00a350000000000ffffffff99");
        ProtocolTest.throwsIAE("TT-AUD-017 RequestUpload with other parameters rejected", () -> Kwp.frame(0x35, 1, 2, 3, 4, 5, 6, 7, 8, 9));
        ProtocolTest.throwsIAE("TT-AUD-017 RequestUpload with one changed byte rejected", () -> Kwp.frame(0x35, 0, 0, 0, 0, 1, 0xFF, 0xFF, 0xFF, 0xFF));
        ProtocolTest.throwsIAE("TT-AUD-017 values outside 0..255 rejected, not masked", () -> Kwp.frame(0x83, 0x76, 999, 1));
        ProtocolTest.throwsIAE("TT-AUD-017 negative values rejected", () -> Kwp.frame(0x83, 0x76, -5, 1));

        System.out.println("== SPEC Kwp.parse: VU frames ==");
        byte[] zero = {(byte) 0x80, (byte) 0xF0, (byte) 0xEE, 0, 0};
        zero[4] = (byte) Kwp.checksum(zero, 4);
        try { Kwp.parse(zero); ck("S12 fmt=0x80 len=0 frame rejected (would crash d[0])", false, true); }
        catch (Kwp.ProtocolException e) { ck("S12 fmt=0x80 len=0 frame rejected (would crash d[0])", true, true); }
        try { ck("normal frame still parses", ProtocolTest.h(Kwp.parse(vu(0x50, 0x81))), "5081"); }
        catch (Kwp.ProtocolException e) { ck("normal frame still parses", e.getMessage(), "ok"); }
    }

    // ---------------------------------------------------------------- flow control, queue, session guard

    static void flowSuite() {
        System.out.println("== SPEC flow control: CORTE 4.1 / 4.3 (TT-AUD-001/002/016) ==");
        FlowControl f = new FlowControl();
        ck("S04 no credit indication: still no FIFO write", f.canWrite(), false);
        ck("S04 handshake timeout in standard mode fails the handshake, no LEGACY", f.handshakeTimeout() + "/" + f.mode(), "false/NO_CREDITS");
        ck("S01/S05 late credit indication does not reopen a failed session", f.onCreditIndication(32) + "/" + f.canWrite(), "false/false");

        FlowControl g = new FlowControl();
        g.onCreditIndication(32);
        ck("early credit indication (before the write callback): handshake timer becomes a no-op", g.handshakeTimeout() + "/" + g.mode(), "true/SPEC");
        ck("S07 balance 32 -> 32 writes", g.txCredits(), 32);
        for (int i = 0; i < 32; i++) g.onFifoWrite();
        ck("S07 zero balance: no FIFO write, StopCommunication has no exemption", g.canWrite(), false);
        ck("S06 0xFF is terminal", g.onCreditIndication(0xFF) + "/" + g.mode() + "/" + g.terminal(), "false/CLOSED/true");
        ck("S06 credit after CLOSED is ignored (no balance, no reopening)", g.onCreditIndication(10) + "/" + g.txCredits() + "/" + g.canWrite(), "false/0/false");
        FlowControl h = new FlowControl();
        h.onCreditIndication(0xFE);
        ck("0xFE is an ordinary credit value", h.txCredits(), 254);

        ck("S29 empty credit payload -> -1 (rejected by the caller)", FlowControl.creditValue(new byte[0]) + "/" + FlowControl.creditValue(null), "-1/-1");
        ck("S29 one-byte payloads", FlowControl.creditValue(new byte[]{0}) + "/" + FlowControl.creditValue(new byte[]{(byte) 0xFE}) + "/" + FlowControl.creditValue(new byte[]{(byte) 0xFF}), "0/254/255");
        // TT-R2-004 (changes the 0.4.7 expectation, which pinned the defect): INTEGER (0..255) is ONE byte, nothing else is a credit
        ck("S29/R2-004 over-long payload is malformed, not 'first byte'", FlowControl.creditValue(new byte[]{5, 9}), -1);
    }

    static OpQueue.Op op(final List<String> log, final String name, boolean fifo) {
        return new OpQueue.Op(new Runnable() { public void run() { log.add(name); } }, fifo);
    }
    static List<String> drain(OpQueue q, FlowControl f) {
        List<String> out = new ArrayList<String>();
        OpQueue.Op o;
        while ((o = q.next(f)) != null) { o.run.run(); }
        return out;
    }

    static void queueSuite() {
        System.out.println("== FAULT op queue: no head-of-line blocking (TT-AUD-006), credit gate (S07/S19/S20) ==");
        List<String> log = new ArrayList<String>();
        OpQueue q = new OpQueue();
        FlowControl f = new FlowControl();                                // HANDSHAKE: no credits
        q.add(op(log, "fifo-A", true)); q.add(op(log, "credit-topup", false)); q.add(op(log, "fifo-B", true)); q.add(op(log, "credit-close", false));
        drain(q, f);
        ck("S20 control writes pass a blocked FIFO write, in order", log.toString(), "[credit-topup, credit-close]");
        ck("S07 not a single FIFO write without credits", q.size(), 2);
        f.onCreditIndication(1);
        log.clear(); drain(q, f);
        ck("S07 one credit -> exactly one FIFO write, the oldest first", log.toString(), "[fifo-A]");
        f.onCreditIndication(5);
        log.clear(); drain(q, f);
        ck("FIFO order preserved after credits arrive", log.toString(), "[fifo-B]");

        OpQueue c = new OpQueue(); List<String> l2 = new ArrayList<String>();
        FlowControl z = new FlowControl(); z.onCreditIndication(1); z.onFifoWrite();       // SPEC, zero balance
        c.add(op(l2, "StopComm", true)); c.add(op(l2, "credits-0xFF", false));
        OpQueue.Op first = c.next(z); first.run.run();
        ck("S19 close at zero credits: the transport close is not blocked, StopComm is not forced out", l2.toString() + "/" + z.canWrite(), "[credits-0xFF]/false");
        ck("S19 queued FIFO writes are dropped when the flow connection closes", c.dropFifo() + "/" + c.size(), "1/0");

        OpQueue d = new OpQueue(); List<String> l3 = new ArrayList<String>();
        FlowControl lab = new FlowControl(true); lab.handshakeTimeout();
        d.add(op(l3, "w1", true)); d.add(op(l3, "w2", true)); drain(d, lab);
        ck("lab LEGACY: writes not gated", l3.toString(), "[w1, w2]");
    }

    static void guardSuite() {
        System.out.println("== FAULT session epoch: stale callbacks (TT-AUD-007, S17/S18/S30) ==");
        SessionGuard sg = new SessionGuard();
        final int[] ran = {0};
        Runnable oldAck = sg.wrap(new Runnable() { public void run() { ran[0] += 1; } });
        Runnable oldHandshake = sg.wrap(new Runnable() { public void run() { ran[0] += 10; } });
        Runnable oldClose = sg.wrap(new Runnable() { public void run() { ran[0] += 100; } });
        sg.next();                                                        // reconnect / new session
        Runnable newTask = sg.wrap(new Runnable() { public void run() { ran[0] += 1000; } });
        oldAck.run(); oldHandshake.run(); oldClose.run();
        ck("S17/S18 old ACK, handshake timer and delayed close do nothing after a session boundary", ran[0], 0);
        newTask.run();
        ck("a task wrapped in the new session runs", ran[0], 1000);
        Runnable sameSession = sg.wrap(new Runnable() { public void run() { ran[0] += 1; } });
        sameSession.run();
        ck("a task of the current session runs", ran[0], 1001);
        sg.next();
        sameSession.run();
        ck("and is stale once the session closes", ran[0], 1001);
    }

    // ---------------------------------------------------------------- CardDownload state machine

    static final class FakeClock implements CardDownload.Clock {
        long t;
        public long now() { return t; }
    }

    static CardDownload toTransfer(ProtocolTest.FakeLink L, CardDownload.Clock c) {
        CardDownload cd = new CardDownload(L, 1, c);
        L.auto = cd;                                    // ideal transport: each request is confirmed written at once
        cd.start();
        cd.onFrame(vu(0xC2)); cd.onFrame(vu(0xC1, 0xEA, 0x8F)); cd.onFrame(vu(0x50, 0x81)); cd.onFrame(vu(0x75, 0x00, 0xFF));
        return cd;
    }
    static int[] block(int ctr, int n) {
        int[] d = new int[n]; d[0] = 0x76; d[1] = 0x06; d[2] = ctr >> 8; d[3] = ctr & 0xFF;
        for (int i = 4; i < n; i++) d[i] = (ctr * 31 + i) & 0xFF;
        return d;
    }
    static byte[] okDdd() {
        return ProtocolTest.tlv(new int[][]{{0x0002, 0, 4}, {0x0501, 0, 8}, {0x0501, 1, 64}, {0x0504, 2, 40}, {0x0504, 3, 64}});
    }
    /** Single short block carrying a valid synthetic file: the download is at EXIT afterwards. */
    static CardDownload toExit(ProtocolTest.FakeLink L, CardDownload.Clock c) {
        CardDownload cd = toTransfer(L, c);
        byte[] f = okDdd();
        int[] d = new int[4 + f.length]; d[0] = 0x76; d[1] = 0x06; d[3] = 1;
        for (int i = 0; i < f.length; i++) d[4 + i] = f[i] & 0xFF;
        cd.onFrame(vu(d));
        return cd;
    }

    static void stop0Suite() {
        System.out.println("== SPEC/FAULT first StopCommunication is best-effort (TT-AUD-003) ==");
        FakeClock clk = new FakeClock(); ProtocolTest.FakeLink L = new ProtocolTest.FakeLink();
        CardDownload cd = new CardDownload(L, 1, clk); L.auto = cd; cd.start();     // ideal transport: written at t=0
        ck("STOP0 request written", L.sent.size(), 1);
        clk.t = 2900; cd.tick();
        ck("VU silent for 2.9 s: still waiting", cd.state(), CardDownload.State.STOP0);
        clk.t = 3100; cd.tick();
        ck("VU ignores StopComm (no session to stop): StartCommunication goes out after 3 s, not after the 20 s watchdog", cd.state() + "/" + L.sent.size(), "START/2");
        ck("the second request is StartCommunication", ProtocolTest.h(L.sent.get(1)), "0101" + ProtocolTest.h(Kwp.startCommunication()));
        cd.onFrame(vu(0xC2));
        ck("late StopCommunication answer is ignored, no failure", cd.state() + "/" + L.error, "START/null");
        cd.onFrame(vu(0xC1, 0xEA, 0x8F));
        ck("session proceeds normally afterwards", cd.state(), CardDownload.State.DIAG);

        ProtocolTest.FakeLink L2 = new ProtocolTest.FakeLink(); CardDownload c2 = new CardDownload(L2, 1, new FakeClock()); c2.start();
        c2.onFrame(vu(0x76, 0x06, 0, 1));
        ck("S13 stale TransferData of an older session is not the answer to StopComm", c2.state() + "/" + L2.sent.size(), "STOP0/1");
        c2.onFrame(vu(0x7F, 0x36, 0x22));
        ck("S13 negative answer for another request does not count either", c2.state() + "/" + L2.sent.size(), "STOP0/1");
        c2.onFrame(vu(0x7F, 0x82, 0x10));
        ck("negative answer to StopComm (nothing to stop) is fine", c2.state(), CardDownload.State.START);

        ProtocolTest.FakeLink L3 = new ProtocolTest.FakeLink(); CardDownload c3 = new CardDownload(L3, 1, new FakeClock()); c3.start();
        for (int i = 0; i < CardDownload.MAX_STRAY_FRAMES + 1; i++) c3.onFrame(vu(0x76, 0x06, 0, 1));
        ck("endless stray frames do not hold the session", c3.state(), CardDownload.State.FAILED);
    }

    static void validationSuite() {
        System.out.println("== SPEC reply validation per state (TT-AUD-008, S13) ==");
        ProtocolTest.FakeLink L = new ProtocolTest.FakeLink(); CardDownload cd = new CardDownload(L, 1, new FakeClock()); cd.start();
        cd.onFrame(vu(0xC2)); cd.onFrame(vu(0xC1, 0xEA, 0x8F)); cd.onFrame(vu(0x50, 0x00));
        ck("DiagnosticSession reply with a wrong echoed mode fails", cd.state(), CardDownload.State.FAILED);
        ProtocolTest.FakeLink L2 = new ProtocolTest.FakeLink(); CardDownload c2 = new CardDownload(L2, 1, new FakeClock()); c2.start();
        c2.onFrame(vu(0xC2)); c2.onFrame(vu(0xC1, 0xEA, 0x8F)); c2.onFrame(vu(0x50));
        ck("DiagnosticSession reply without the mode byte fails", c2.state(), CardDownload.State.FAILED);
        ProtocolTest.FakeLink L3 = new ProtocolTest.FakeLink(); CardDownload c3 = new CardDownload(L3, 1, new FakeClock()); c3.start();
        c3.onFrame(vu(0xC2)); c3.onFrame(vu(0x50, 0x81));
        ck("foreign SID instead of StartCommunication reply fails", c3.state(), CardDownload.State.FAILED);

        ProtocolTest.FakeLink L4 = new ProtocolTest.FakeLink(); CardDownload c4 = toTransfer(L4, new FakeClock());
        c4.onFrame(vu(0x7F, 0x36));
        ck("truncated negative response (2 bytes) is a protocol error, not a state change", c4.state(), CardDownload.State.FAILED);

        ProtocolTest.FakeLink L5 = new ProtocolTest.FakeLink(); CardDownload c5 = toTransfer(L5, new FakeClock());
        c5.onFrame(vu(0x7F, 0x27, 0x78));
        ck("ResponsePending for a request we never sent is ignored (not counted as pending)", c5.pendingResponses() + "/" + c5.state(), "0/TRANSFER");
        c5.onFrame(vu(0x7F, 0x36, 0x78));
        ck("ResponsePending for the TransferData request is counted", c5.pendingResponses(), 1);
        for (int i = 0; i < CardDownload.MAX_STRAY_FRAMES + 1; i++) c5.onFrame(vu(0x7F, 0x27, 0x78));
        ck("S14 endless foreign pending frames end the session", c5.state(), CardDownload.State.FAILED);

        ProtocolTest.FakeLink L6 = new ProtocolTest.FakeLink(); CardDownload c6 = toTransfer(L6, new FakeClock());
        c6.onFrame(vu(0x76, 0x06, 0, 1));
        c6.onFrame(vu(block(1, 255)));
        ck("TransferData with another TREP does not become data", c6.state(), CardDownload.State.FAILED);
    }

    static void deadlineSuite() {
        System.out.println("== FAULT absolute deadlines: pending / stray traffic does not extend them (TT-AUD-009, S14) ==");
        FakeClock clk = new FakeClock(); ProtocolTest.FakeLink L = new ProtocolTest.FakeLink();
        CardDownload cd = toTransfer(L, clk);
        long start = clk.t;
        for (int i = 1; i <= 170 && !cd.ended(); i++) { clk.t = start + i * 1000L; cd.onFrame(vu(0x7F, 0x36, 0x78)); cd.tick(); }
        ck("VU reading the card for 170 s with a pending every second: still waiting", cd.state(), CardDownload.State.TRANSFER);
        for (int i = 171; i <= 200 && !cd.ended(); i++) { clk.t = start + i * 1000L; cd.onFrame(vu(0x7F, 0x36, 0x78)); cd.tick(); }
        ck("but not forever: absolute deadline for the first block", cd.state(), CardDownload.State.FAILED);

        FakeClock c2 = new FakeClock(); ProtocolTest.FakeLink L2 = new ProtocolTest.FakeLink();
        CardDownload d2 = toTransfer(L2, c2);
        d2.onFrame(vu(block(1, 255)));
        long t0 = c2.t;
        for (int i = 1; i <= 90 && !d2.ended(); i++) { c2.t = t0 + i * 1000L; d2.onFrame(vu(0x7F, 0x83, 0x78)); d2.tick(); }
        ck("pending after an ack cannot hold the session beyond the per-block deadline", d2.state(), CardDownload.State.FAILED);

        FakeClock c3 = new FakeClock(); ProtocolTest.FakeLink L3 = new ProtocolTest.FakeLink();
        CardDownload d3 = new CardDownload(L3, 1, c3); L3.auto = d3; d3.start(); d3.onFrame(vu(0xC2)); d3.onFrame(vu(0xC1, 0xEA, 0x8F));
        c3.t = CardDownload.STEP_MS + 1; d3.tick();
        ck("a VU that never answers DiagnosticSession fails after the step deadline", d3.state(), CardDownload.State.FAILED);

        FakeClock c4 = new FakeClock(); ProtocolTest.FakeLink L4 = new ProtocolTest.FakeLink();
        CardDownload d4 = new CardDownload(L4, 1, c4); d4.start();
        c4.t = 2800; d4.onRequestWritten();                              // ATT write confirmed late (queue / slow link)
        c4.t = 5500; d4.tick();
        ck("S05 the answer deadline counts from the confirmed write, not from the enqueue", d4.state(), CardDownload.State.STOP0);
        c4.t = 5900; d4.tick();
        ck("...and expires 3 s after it", d4.state(), CardDownload.State.START);
    }

    static void duplicateSuite() {
        System.out.println("== SPEC/FAULT duplicate blocks: per block, content-checked (TT-AUD-014, S09/S11) ==");
        ProtocolTest.FakeLink L = new ProtocolTest.FakeLink(); CardDownload cd = toTransfer(L, new FakeClock());
        for (int b = 1; b <= 6; b++) {
            cd.onFrame(vu(block(b, 255)));
            cd.retryStall();                                             // ack lost -> re-sent
            cd.onFrame(vu(block(b, 255)));                               // the VU repeats the block (Fig. 6)
        }
        ck("six separate blocks with one repeat each (the old global counter failed on the third)", cd.state() + "/" + cd.blocks(), "TRANSFER/6");
        ck("repeated content is never appended", cd.bytes(), 6 * 251);
        cd.retryStall();
        cd.onFrame(vu(block(6, 255)));
        int[] other = block(6, 255); other[10] ^= 0x55;
        cd.retryStall();
        cd.onFrame(vu(other));
        ck("a repeat with different content is an error, not silently accepted", cd.state(), CardDownload.State.FAILED);

        ProtocolTest.FakeLink L2 = new ProtocolTest.FakeLink(); CardDownload c2 = toTransfer(L2, new FakeClock());
        c2.onFrame(vu(block(1, 255))); c2.retryStall();
        for (int i = 0; i < CardDownload.MAX_RETRIES_PER_BLOCK; i++) c2.onFrame(vu(block(1, 255)));
        ck("up to 5 repeats of one block are tolerated", c2.state(), CardDownload.State.TRANSFER);
        c2.onFrame(vu(block(1, 255)));
        ck("the 6th repeat of the same block ends the session", c2.state(), CardDownload.State.FAILED);

        ProtocolTest.FakeLink L3 = new ProtocolTest.FakeLink(); CardDownload c3 = toTransfer(L3, new FakeClock());
        c3.onFrame(vu(block(1, 255))); c3.onFrame(vu(block(3, 255)));
        ck("S10 a skipped block is an error", c3.state(), CardDownload.State.FAILED);
    }

    static void closingSuite() {
        System.out.println("== SPEC/FAULT file success is separate from closing the session (TT-AUD-008) ==");
        FakeClock clk = new FakeClock(); ProtocolTest.FakeLink L = new ProtocolTest.FakeLink();
        CardDownload cd = toExit(L, clk);
        ck("short block -> RequestTransferExit", cd.state(), CardDownload.State.EXIT);
        cd.onFrame(vu(0x77));
        ck("TransferExit answered -> StopCommunication", cd.state(), CardDownload.State.STOP);
        cd.onFrame(vu(0xC2));
        ck("confirmed close: file delivered, closeConfirmed", (L.result != null) + "/" + cd.closeConfirmed() + "/" + cd.state(), "true/true/DONE");

        FakeClock c2 = new FakeClock(); ProtocolTest.FakeLink L2 = new ProtocolTest.FakeLink();
        CardDownload d2 = toExit(L2, c2); d2.onFrame(vu(0x77));
        c2.t = CardDownload.CLOSE_MS + 1; d2.tick();
        ck("VU silent on the final StopComm: the complete file is delivered, close unconfirmed (it was lost before)", (L2.result != null) + "/" + d2.closeConfirmed() + "/" + L2.error, "true/false/null");

        FakeClock c3 = new FakeClock(); ProtocolTest.FakeLink L3 = new ProtocolTest.FakeLink();
        CardDownload d3 = toExit(L3, c3); d3.onFrame(vu(0x77));
        d3.onFrame(vu(0x76, 0x06, 0, 9));
        ck("a stray frame while waiting for the close confirmation does not turn into success", L3.result == null && d3.state() == CardDownload.State.STOP, true);
        d3.transportError("link lost");
        ck("link drop right after StopComm (VU hangs up): file delivered", L3.result != null, true);

        FakeClock c4 = new FakeClock(); ProtocolTest.FakeLink L4 = new ProtocolTest.FakeLink();
        CardDownload d4 = toExit(L4, c4);
        c4.t = CardDownload.STEP_MS + 1; d4.tick();
        ck("VU never answers TransferExit: all data is here, the file is delivered", L4.result != null, true);

        ProtocolTest.FakeLink L5 = new ProtocolTest.FakeLink(); CardDownload d5 = toExit(L5, new FakeClock()); d5.onFrame(vu(0x77));
        d5.cancel();
        ck("user cancel at the very end: no rescue delivery, stop requested", (L5.result == null) + "/" + L5.stop + "/" + d5.state(), "true/true/FAILED");

        ProtocolTest.FakeLink L6 = new ProtocolTest.FakeLink(); CardDownload d6 = toTransfer(L6, new FakeClock());
        d6.onFrame(vu(block(1, 255)));
        d6.transportError("link lost");
        ck("S27 link lost mid-transfer: no file", (L6.result == null) + "/" + d6.state(), "true/FAILED");
        ProtocolTest.FakeLink L7 = new ProtocolTest.FakeLink(); CardDownload d7 = new CardDownload(L7, 1, new FakeClock()); d7.cancel();
        ck("S15 cancel before anything was sent: no StopComm", L7.stop, false);
    }

    static void creditGuardSuite() {
        System.out.println("== FAULT credit compensation stays bounded by the live balance (TT-AUD-011) ==");
        ProtocolTest.FakeLink L = new ProtocolTest.FakeLink();
        CardDownload cd = new CardDownload(L, 1, new FakeClock(), TransportPolicy.SE5000_LAB);   // compensation exists only in the lab profile
        L.auto = cd; cd.start();
        cd.onFrame(vu(0xC2)); cd.onFrame(vu(0xC1, 0xEA, 0x8F)); cd.onFrame(vu(0x50, 0x81)); cd.onFrame(vu(0x75, 0x00, 0xFF));
        cd.onFrame(vu(block(1, 255)));
        for (int i = 0; i < 200; i++) cd.onPartialDropped();
        int sum = 0, max = 0; for (int c : L.credits) { sum += c; max = Math.max(max, c); }
        ck("SE5000_LAB: compensation is actually granted", sum > 110, true);
        ck("extra credit never exceeds the cap (110 + 120)", sum <= 110 + CardDownload.EXTRA_CREDIT_CAP, true);
        ck("estimated VU balance <= 254", cd.outstandingEstimate() <= CardDownload.CREDIT_MAX, true);
        ck("each credit write <= 0xFE", max <= CardDownload.CREDIT_MAX, true);
    }

    // ---------------------------------------------------------------- DDD

    static void dddSuite(String[] a) throws Exception {
        System.out.println("== SPEC DDD structure (TT-AUD-012, S21-S27): a structural PASS is not authenticity ==");
        byte[] empty = {0x05, 0x04, 0x00, 0x00, 0x05, 1, 2, 3, 4, 5, 0x05, 0x04, 0x01, 0x00, 0x00};
        ck("S25 empty signature is rejected (the audit's synthetic TLV passed before)", Ddd.validate(empty) != null, true);
        ck("S27 synthetic complete file passes the structure check", Ddd.validate(okDdd()), null);
        byte[] trunc = java.util.Arrays.copyOf(okDdd(), okDdd().length - 3);
        ck("S27 truncated file is rejected", Ddd.validate(trunc) != null, true);
        ck("describe() states that signatures were not verified", Ddd.describe(okDdd()).contains("НЕ проверялись"), true);
        if (a.length >= 1) {
            byte[] real = java.nio.file.Files.readAllBytes(java.nio.file.Paths.get(a[0]));
            ck("real G1+G2 card download (private fixture): structure passes", Ddd.validate(real), null);
            ck("real card download: 66 TLV blocks, none empty", Ddd.blockCount(real), 66);
        }
    }

    // ---------------------------------------------------------------- end-to-end over a simulated GATT + credit-based VU

    /**
     * Phone side exactly as DownloadActivity wires it (OpQueue + strict FlowControl + CardDownload, one GATT op in flight)
     * against a VU that follows the CORTE credit rules and answers Appendix 7 requests. Models the healthy SE5000 observed in
     * the field: 32 credits after the first credit write, then +16 for every 16 packets written by the phone.
     * No real data: the file is either the private fixture (arg 0) or a synthetic TLV file.
     */
    static final class Sim implements CardDownload.Link {
        final OpQueue q = new OpQueue();
        final FlowControl flow = new FlowControl();
        final byte[] ddd; final int tail;
        CardDownload cd; Kwp.Reassembler re = new Kwp.Reassembler();
        boolean busy; Runnable inFlight;
        byte[] result; String error;
        int fifoWrites, creditWrites, blockedFifoAttempts, vuTxCredits, grantsToPhone, phoneWritesSinceGrant, maxQueue;
        final java.util.ArrayDeque<byte[]> vuOut = new java.util.ArrayDeque<byte[]>();
        final java.util.ArrayDeque<Integer> creditInd = new java.util.ArrayDeque<Integer>();
        boolean firstCreditSeen;
        final int firstGrant, grantEvery, grantSize;

        Sim(byte[] ddd, int firstGrant, int grantEvery, int grantSize) {
            this.ddd = ddd; this.tail = 0; this.firstGrant = firstGrant; this.grantEvery = grantEvery; this.grantSize = grantSize;
        }

        public void send(final byte[] seg) { add(new Runnable() { public void run() { fifoWrites++; phoneWritesSinceGrant++; vuHandles(seg); } }, true); }
        public void credit(final int n) { add(new Runnable() { public void run() {
            creditWrites++; vuTxCredits += n;
            if (!firstCreditSeen) { firstCreditSeen = true; if (firstGrant > 0) creditInd.add(firstGrant); }
        } }, false); }
        public void progress(String s) { }
        public void finished(byte[] d) { result = d; }
        public void failed(String r, boolean st) { error = r; }

        void add(Runnable r, boolean fifo) { q.add(new OpQueue.Op(r, fifo)); maxQueue = Math.max(maxQueue, q.size()); pump(); }
        void pump() {
            if (busy) return;
            OpQueue.Op o = q.next(flow);
            if (o == null) return;
            busy = true; inFlight = o.run;
        }
        /** ATT write confirmed: the VU sees the packet, then the next queued write may go. */
        boolean confirmWrite() { if (!busy) return false; Runnable r = inFlight; busy = false; inFlight = null; r.run(); pump(); return true; }

        void vuHandles(byte[] seg) {
            int i = 2 + ((seg[2] & 0xFF) == 0x80 ? 4 : 3), sid = seg[i] & 0xFF;
            switch (sid) {
                case 0x82: sendFrame(vu(0xC2)); break;
                case 0x81: sendFrame(vu(0xC1, 0xEA, 0x8F)); break;
                case 0x10: sendFrame(vu(0x50, 0x81)); break;
                case 0x35: sendFrame(vu(0x75, 0x00, 0xFF)); break;
                case 0x36: sendFrame(vu(0x7F, 0x36, 0x78)); sendBlock(1); break;
                case 0x83: sendBlock(((seg[i + 2] & 0xFF) << 8) | (seg[i + 3] & 0xFF)); break;
                case 0x37: sendFrame(vu(0x77)); break;
                default: break;
            }
            if (grantEvery > 0 && phoneWritesSinceGrant >= grantEvery) { phoneWritesSinceGrant = 0; creditInd.add(grantSize); }
        }
        void sendBlock(int ctr) {
            int off = (ctr - 1) * 251, n = Math.min(251, ddd.length - off);
            int[] d = new int[4 + n]; d[0] = 0x76; d[1] = 0x06; d[2] = ctr >> 8; d[3] = ctr & 0xFF;
            for (int k = 0; k < n; k++) d[4 + k] = ddd[off + k] & 0xFF;
            sendFrame(vu(d));
        }
        void sendFrame(byte[] f) {
            int n = (f.length + Kwp.MAX_SEGMENT_DATA - 1) / Kwp.MAX_SEGMENT_DATA;
            for (int k = 0; k < n; k++) {
                int from = k * Kwp.MAX_SEGMENT_DATA, to = Math.min(f.length, from + Kwp.MAX_SEGMENT_DATA);
                byte[] seg = new byte[2 + to - from];
                seg[0] = (byte) (k == 0 ? n : 0); seg[1] = (byte) (k + 1);
                System.arraycopy(f, from, seg, 2, to - from);
                vuOut.add(seg);
            }
        }
        /** One VU -> phone event (a credit indication first, then a data packet if the VU holds a credit). */
        boolean deliver() throws Exception {
            if (!creditInd.isEmpty()) { flow.onCreditIndication(creditInd.poll()); grantsToPhone++; pump(); return true; }
            if (vuOut.isEmpty() || vuTxCredits <= 0 || cd == null || cd.ended()) return false;
            vuTxCredits--;
            byte[] seg = vuOut.poll();
            cd.onIndication();
            byte[] f = re.feed(seg);
            if (f != null) cd.onFrame(f);
            return true;
        }
        int run() throws Exception {
            cd = new CardDownload(this, 1, new FakeClock());
            cd.start();
            int steps = 0;
            while (steps++ < 3000000 && !cd.ended()) {
                boolean moved = confirmWrite();
                moved |= deliver();
                if (!moved) break;                               // idle: a deadlock if the download is not finished
            }
            return steps;
        }
    }

    static byte[] syntheticDdd() {
        return ProtocolTest.tlv(new int[][]{{0x0002, 0, 25}, {0x0501, 0, 10}, {0x0501, 1, 128}, {0x0504, 0, 61234}, {0x0504, 1, 128},
                {0x0505, 0, 60001}, {0x0505, 1, 128}, {0x0504, 2, 1500}, {0x0504, 3, 64}});
    }

    static void integrationSuite(String[] a) throws Exception {
        System.out.println("== FAULT end-to-end: strict credit gate over a simulated GATT, healthy SE5000-like VU (S01/S07) ==");
        byte[] ddd = syntheticDdd();
        if (a.length >= 1) ddd = java.nio.file.Files.readAllBytes(java.nio.file.Paths.get(a[0]));
        Sim ok = new Sim(ddd, 32, 16, 16);
        ok.run();
        ck("full download completes under the strict credit gate (no deadlock)", ok.result != null && ok.error == null, true);
        ck("file identical to the one the VU holds", ok.result != null && java.util.Arrays.equals(ok.result, ddd), true);
        ck("every FIFO write consumed a credit: writes <= credits granted by the VU", ok.fifoWrites <= 32 + ok.grantsToPhone * 16, true);
        ck("never more than a few ops queued (no runaway queue)", ok.maxQueue < 10, true);
        System.out.println("  blocks=" + ok.cd.blocks() + " fifoWrites=" + ok.fifoWrites + " creditWrites=" + ok.creditWrites + " vuGrants=" + ok.grantsToPhone);

        Sim none = new Sim(ddd, 0, 0, 0);
        none.run();
        ck("S04 VU never indicates credits: not a single FIFO write, nothing is sent", none.fifoWrites + "/" + none.flow.txCredits(), "0/0");
        none.flow.handshakeTimeout();
        ck("S04 and the handshake window ends the session instead of switching the gate off", none.flow.mode() + "/" + none.flow.canWrite(), "NO_CREDITS/false");

        Sim tight = new Sim(ddd, 1, 1, 1);                       // one credit at a time: every write waits for the VU
        tight.run();
        ck("one credit per write still completes (credit gate never starves control writes)", tight.result != null && java.util.Arrays.equals(tight.result, ddd), true);
    }
}
