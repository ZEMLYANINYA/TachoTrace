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
}
