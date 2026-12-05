package org.tacholab.app;

import java.util.Objects;

/** CORTE transport spec flow control (phone TX credits). */
public class FlowControlTest {
    static int fail = 0, pass = 0;
    static void ck(String n, Object g, Object w) { boolean ok = Objects.equals(g, w); if (ok) pass++; else fail++; System.out.println((ok ? "PASS " : "FAIL ") + n + (ok ? "" : " got=" + g + " want=" + w)); }

    public static void main(String[] a) {
        FlowControl f = new FlowControl();
        ck("handshake: no FIFO write before VU credits", f.canWrite(false), false);
        ck("handshake: closing StopComm allowed", f.canWrite(true), true);
        ck("VU credits open the channel", f.onCreditIndication(3) + "/" + f.mode(), "true/SPEC");
        f.onFifoWrite(); f.onFifoWrite(); f.onFifoWrite();
        ck("3 credits -> 3 writes, then blocked", f.canWrite(false) + "/" + f.txCredits(), "false/0");
        f.onCreditIndication(2);
        ck("received credits are added", f.txCredits(), 2);
        f.onCreditIndication(5);
        ck("added to the remaining ones", f.txCredits(), 7);
        ck("0xFF closes the connection", f.onCreditIndication(0xFF) + "/" + f.mode() + "/" + f.canWrite(false), "false/CLOSED/false");

        FlowControl l = new FlowControl();
        l.handshakeTimeout();
        ck("no credit indication -> LEGACY, writes not gated (reference behaviour)", l.mode() + "/" + l.canWrite(false), "LEGACY/true");
        l.onCreditIndication(4);
        ck("late credits switch LEGACY -> SPEC", l.mode() + "/" + l.txCredits(), "SPEC/4");

        ck("top-up never sends 0xFF (disconnect)", CardDownload.CREDIT_MAX < CardDownload.CREDIT_DISCONNECT, true);
        System.out.println(fail == 0 ? "RESULT: all passed (" + pass + ")" : "RESULT: " + fail + " failed");
        if (fail != 0) System.exit(1);
    }
}
