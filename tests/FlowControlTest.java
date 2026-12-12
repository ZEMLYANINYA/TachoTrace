package org.tacholab.app;

import java.util.Objects;

/** CORTE transport spec flow control (phone TX credits), strict standard mode. */
public class FlowControlTest {
    static int fail = 0, pass = 0;
    static void ck(String n, Object g, Object w) { boolean ok = Objects.equals(g, w); if (ok) pass++; else fail++; System.out.println((ok ? "PASS " : "FAIL ") + n + (ok ? "" : " got=" + g + " want=" + w)); }

    public static void main(String[] a) {
        FlowControl f = new FlowControl();
        ck("handshake: no FIFO write before VU credits", f.canWrite(), false);
        ck("VU credits open the channel", f.onCreditIndication(3) + "/" + f.mode(), "true/SPEC");
        f.onFifoWrite(); f.onFifoWrite(); f.onFifoWrite();
        ck("3 credits -> 3 writes, then blocked", f.canWrite() + "/" + f.txCredits(), "false/0");
        f.onCreditIndication(2);
        ck("received credits are added", f.txCredits(), 2);
        f.onCreditIndication(5);
        ck("added to the remaining ones", f.txCredits(), 7);
        ck("0xFF closes the connection", f.onCreditIndication(0xFF) + "/" + f.mode() + "/" + f.canWrite(), "false/CLOSED/false");

        // 0.4.7 (TT-AUD-001): the strict standard mode has no automatic LEGACY fallback
        FlowControl s = new FlowControl();
        ck("strict: handshake timeout is a failed handshake", s.handshakeTimeout() + "/" + s.mode() + "/" + s.canWrite(), "false/NO_CREDITS/false");
        ck("strict: a late credit does not revive the session", s.onCreditIndication(4) + "/" + s.mode() + "/" + s.canWrite() + "/" + s.txCredits(), "false/NO_CREDITS/false/0");

        // lab-only LEGACY (allowLegacy=true), kept for experiments
        FlowControl l = new FlowControl(true);
        ck("lab: no credit indication -> LEGACY, writes not gated", l.handshakeTimeout() + "/" + l.mode() + "/" + l.canWrite(), "true/LEGACY/true");
        l.onCreditIndication(4);
        ck("lab: late credits switch LEGACY -> SPEC", l.mode() + "/" + l.txCredits(), "SPEC/4");

        ck("top-up never sends 0xFF (disconnect)", CardDownload.CREDIT_MAX < CardDownload.CREDIT_DISCONNECT, true);
        System.out.println(fail == 0 ? "RESULT: all passed (" + pass + ")" : "RESULT: " + fail + " failed");
        if (fail != 0) System.exit(1);
    }
}
