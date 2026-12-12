package org.tacholab.app;

import java.io.ByteArrayOutputStream;
import java.util.ArrayList;
import java.util.List;
import java.util.Objects;

/** Synthetic protocol tests (no personal data). Optional replay of a real capture: arg = fixture path, arg2 = expected DDD. */
public class ProtocolTest {
    static int fail = 0, pass = 0;
    static void ck(String n, Object got, Object want) {
        boolean ok = Objects.equals(got, want);
        if (ok) pass++; else fail++;
        System.out.println((ok ? "PASS " : "FAIL ") + n + (ok ? "" : "  got=" + got + " want=" + want));
    }
    static void throwsIAE(String n, Runnable r) {
        try { r.run(); fail++; System.out.println("FAIL " + n + " (no exception)"); }
        catch (IllegalArgumentException e) { pass++; System.out.println("PASS " + n); }
    }
    static String h(byte[] b) { return Kwp.hex(b).toLowerCase().replace(" ", ""); }
    static byte[] unhex(String s) {
        byte[] b = new byte[s.length() / 2];
        for (int i = 0; i < b.length; i++) b[i] = (byte) Integer.parseInt(s.substring(2 * i, 2 * i + 2), 16);
        return b;
    }

    /** VU-side frame for synthetic tests. */
    static byte[] vu(int... data) {
        ByteArrayOutputStream o = new ByteArrayOutputStream();
        o.write(0x80); o.write(0xF0); o.write(0xEE); o.write(data.length);
        for (int x : data) o.write(x);
        byte[] f = o.toByteArray(); byte[] r = new byte[f.length + 1];
        System.arraycopy(f, 0, r, 0, f.length); r[f.length] = (byte) Kwp.checksum(f, f.length);
        return r;
    }

    /** Builds a synthetic TLV file: {fid, type, length} with zero-filled content. */
    static byte[] tlv(int[][] blocks) {
        ByteArrayOutputStream o = new ByteArrayOutputStream();
        for (int[] b : blocks) { o.write(b[0] >> 8); o.write(b[0] & 0xFF); o.write(b[1]); o.write(b[2] >> 8); o.write(b[2] & 0xFF); o.write(new byte[b[2]], 0, b[2]); }
        return o.toByteArray();
    }

    static class FakeLink implements CardDownload.Link {
        final List<byte[]> sent = new ArrayList<byte[]>();
        final List<Integer> credits = new ArrayList<Integer>();
        byte[] result; String error; boolean stop;
        /** When set, every request is confirmed written at once (an ideal transport). Left null: the test confirms by hand. */
        CardDownload auto;
        public void send(byte[] s) { sent.add(s); if (auto != null) auto.onRequestWritten(auto.requestId()); }
        public void credit(int n) { credits.add(n); }
        public void progress(String s) { }
        public void finished(byte[] d) { result = d; }
        public void failed(String r, boolean st) { error = r; stop = st; }
    }

    public static void main(String[] a) throws Exception {
        System.out.println("== frames match Appendix 7 / reference capture ==");
        ck("StopComm", h(Kwp.stopCommunication()), "80eef00182e1");
        ck("StartComm", h(Kwp.startCommunication()), "81eef081e0");
        ck("DiagSession", h(Kwp.startDiagnosticSession()), "80eef0021081f1");
        ck("TransferData card slot 1", h(Kwp.transferCard(1)), "80eef0033606019e");
        ck("Ack block 2", h(Kwp.ackSubMessage(2)), "80eef00483760002" + "5d");
        ck("TransferExit", h(Kwp.transferExit()), "80eef0013796");
        ck("segment header", h(Kwp.segment(Kwp.stopCommunication())).substring(0, 4), "0101");

        System.out.println("== whitelist: nothing that could change the VU ==");
        throwsIAE("SecurityAccess 0x27 rejected", () -> Kwp.frame(0x27, 0x01));
        throwsIAE("WriteDataByIdentifier 0x2E rejected", () -> Kwp.frame(0x2E, 0xF9, 0x00, 0x01));
        throwsIAE("RoutineControl 0x31 rejected", () -> Kwp.frame(0x31, 0x01));
        throwsIAE("TransferData VU overview TREP 01 rejected", () -> Kwp.frame(0x36, 0x01));
        throwsIAE("DiagnosticSession other than 0x81 rejected", () -> Kwp.frame(0x10, 0x85));
        throwsIAE("empty frame rejected", () -> Kwp.frame());

        System.out.println("== parser / reassembler ==");
        byte[] good = vu(0x50, 0x81);
        try { ck("parse positive", h(Kwp.parse(good)), "5081"); } catch (Exception e) { ck("parse positive", e.getMessage(), "ok"); }
        byte[] bad = good.clone(); bad[bad.length - 1] ^= 1;
        try { Kwp.parse(bad); ck("bad checksum rejected", false, true); } catch (Kwp.ProtocolException e) { ck("bad checksum rejected", true, true); }
        Kwp.Reassembler r = new Kwp.Reassembler();
        try { r.feed(unhex("0002aabb")); ck("continuation without start rejected", false, true); } catch (Kwp.ProtocolException e) { ck("continuation without start rejected", true, true); }

        System.out.println("== 0.4.5: retransmission after a stall mid-message (field test, ignition on) ==");
        Kwp.Reassembler rr = new Kwp.Reassembler();
        byte[] whole = vu(0x50, 0x81);
        byte[] s1 = new byte[2 + 3], s2 = new byte[2 + whole.length - 3];
        s1[0] = 2; s1[1] = 1; System.arraycopy(whole, 0, s1, 2, 3);
        s2[0] = 0; s2[1] = 2; System.arraycopy(whole, 3, s2, 2, whole.length - 3);
        try {
            ck("segment 1 buffered", rr.feed(s1), null);
            ck("retransmitted segment 1 restarts the message (no error)", rr.feed(s1), null);
            byte[] done = rr.feed(s2);
            ck("message completes after retransmission, identical bytes", done != null && java.util.Arrays.equals(done, whole), true);
            ck("one partial copy dropped", rr.dropped(), 1);
            ck("result still passes checksum/parse", h(Kwp.parse(done)), "5081");
        } catch (Kwp.ProtocolException e) { ck("retransmission handled", e.getMessage(), "no exception"); }
        try { rr.feed(s1); rr.feed(new byte[]{0, 3, 1}); ck("wrong continuation index still rejected", false, true); }
        catch (Kwp.ProtocolException e) { ck("wrong continuation index still rejected", true, true); }

        System.out.println("== state machine (synthetic VU) ==");
        FakeLink L = new FakeLink(); CardDownload cd = new CardDownload(L, 1); cd.start();
        ck("initial credit 110", L.credits.get(0), 110);
        cd.onFrame(vu(0x7F, 0x82, 0x10));                  // nothing to stop: tolerated
        cd.onFrame(vu(0xC1, 0xEA, 0x8F)); cd.onFrame(vu(0x50, 0x81)); cd.onFrame(vu(0x75, 0x00, 0xFF));
        cd.onFrame(vu(0x7F, 0x36, 0x78)); cd.onFrame(vu(0x7F, 0x36, 0x78));
        ck("pending responses tolerated", cd.state(), CardDownload.State.TRANSFER);
        int[] blk = new int[255]; blk[0] = 0x76; blk[1] = 0x06; blk[3] = 1;
        cd.onFrame(vu(blk));
        ck("ack for block 2 sent", h(L.sent.get(L.sent.size() - 1)), "0101" + h(Kwp.ackSubMessage(2)));
        cd.onFrame(vu(0x7F, 0x83, 0x31));
        ck("0.4.3: negative answer mid-data is a failure, never end of file", cd.state() + "/" + (L.error != null && L.error.contains("неполный")), "FAILED/true");
        ck("no file delivered after a negative answer", L.result == null, true);

        FakeLink L2 = new FakeLink(); CardDownload c2 = new CardDownload(L2, 1); c2.start();
        c2.onFrame(vu(0xC2)); c2.onFrame(vu(0xC1, 0xEA, 0x8F)); c2.onFrame(vu(0x50, 0x81)); c2.onFrame(vu(0x75, 0, 0xFF));
        c2.onFrame(vu(0x7F, 0x36, 0x22));
        ck("conditions-not-correct aborts with stop", c2.state() + "/" + L2.stop, "FAILED/true");
        FakeLink L3 = new FakeLink(); CardDownload c3 = new CardDownload(L3, 1); c3.start();
        c3.onFrame(vu(0xC2)); c3.onFrame(vu(0xC1, 0xEA, 0x8F)); c3.onFrame(vu(0x50, 0x81)); c3.onFrame(vu(0x75, 0, 0xFF));
        int[] b5 = new int[255]; b5[0] = 0x76; b5[1] = 0x06; b5[3] = 5; c3.onFrame(vu(b5));
        ck("out-of-order block aborts", c3.state(), CardDownload.State.FAILED);

        System.out.println("== 0.4.1: stall recovery, single failure report ==");
        FakeLink L4 = new FakeLink(); CardDownload c4 = new CardDownload(L4, 1); c4.start();
        c4.onFrame(vu(0xC2)); c4.onFrame(vu(0xC1, 0xEA, 0x8F)); c4.onFrame(vu(0x50, 0x81)); c4.onFrame(vu(0x75, 0, 0xFF));
        int[] b1 = new int[255]; b1[0] = 0x76; b1[1] = 0x06; b1[3] = 1; c4.onFrame(vu(b1));
        int sentBefore = L4.sent.size();
        ck("retryStall re-sends the last ack", c4.retryStall() && h(L4.sent.get(sentBefore)).equals(h(L4.sent.get(sentBefore - 1))), true);
        for (int i = 2; i <= CardDownload.MAX_RETRIES_PER_BLOCK; i++) c4.retryStall();
        ck("spec: max 5 retries for the same block", c4.retryStall(), false);
        c4.onFrame(vu(b1));                                // VU repeats block 1
        ck("duplicate block after retry is skipped, ack re-sent", c4.state() + "/" + c4.blocks() + "/" + (L4.sent.size() - sentBefore), "TRANSFER/1/6");
        int[] b2 = new int[255]; b2[0] = 0x76; b2[1] = 0x06; b2[3] = 2; c4.onFrame(vu(b2));
        ck("transfer continues after recovery", c4.blocks(), 2);
        ck("retry allowed again on a new block", c4.retryStall(), true);
        c4.onFrame(vu(0x7F, 0x83, 0x22));
        ck("negative answer to a retry fails cleanly (not treated as end)", c4.state() + "/" + L4.stop, "FAILED/true");
        String firstErr = L4.error; c4.timeout(); c4.transportError("x"); c4.cancel();
        ck("failure reported only once", L4.error, firstErr);

        System.out.println("== 0.4.3: DDD integrity (synthetic TLV) ==");
        byte[] ok = tlv(new int[][]{{0x0002, 0, 4}, {0x0501, 0, 8}, {0x0501, 1, 128}, {0xC100, 0, 16}, {0x0504, 2, 40}, {0x0504, 3, 64}});
        ck("complete file with signature pairs passes", Ddd.validate(ok), null);
        byte[] cutPair = java.util.Arrays.copyOf(ok, ok.length - (5 + 64));      // cut between 0504 data and its signature
        ck("cut between data and signature is rejected", Ddd.validate(cutPair) != null, true);
        byte[] noSig = tlv(new int[][]{{0x0501, 0, 8}, {0x0504, 0, 40}, {0x0504, 1, 128}});
        ck("signed EF without signature is rejected", Ddd.validate(noSig) != null, true);
        byte[] orphan = tlv(new int[][]{{0x0504, 1, 128}});
        ck("signature without data is rejected", Ddd.validate(orphan) != null, true);
        byte[] cutByte = java.util.Arrays.copyOf(ok, ok.length - 7);
        ck("file cut mid-block is rejected", Ddd.validate(cutByte) != null, true);

        leakySuite();
        powerSuite();
        if (a.length >= 2) replay(a[0], a[1]);
        System.out.println(fail == 0 ? "RESULT: all passed (" + pass + ")" : "RESULT: " + fail + " failed");
        if (fail != 0) System.exit(1);
    }

    /**
     * Synthetic VU for the ignition-on field behaviour (0.4.5 log, 3 sessions): some blocks reach us only as segment 1
     * and the VU's credit for the missing segment is gone. The model reproduces our reading of the log, it is not proof
     * that the real VU works this way. No real data.
     */
    static class LeakyVu {
        final FakeLink L = new FakeLink();
        final CardDownload cd;
        final Kwp.Reassembler re = new Kwp.Reassembler();
        final int totalBlocks, leakEvery;
        int credits, maxCredits, credSeen, sentSeen, leaks, starveAt;
        final java.util.Set<Integer> leaked = new java.util.HashSet<Integer>();

        /** The compensation under test lives only in the SE5000_LAB policy (TT-R2-005). */
        LeakyVu(int totalBlocks, int leakEvery) { this(totalBlocks, leakEvery, TransportPolicy.SE5000_LAB); }
        LeakyVu(int totalBlocks, int leakEvery, TransportPolicy p) {
            this.totalBlocks = totalBlocks; this.leakEvery = leakEvery;
            this.cd = new CardDownload(L, 1, CardDownload.SYSTEM_CLOCK, p);
        }

        /** One BLE packet VU -> phone. false = the VU has no credit left and stays silent. */
        void drain() {
            while (credSeen < L.credits.size()) credits += L.credits.get(credSeen++);
            maxCredits = Math.max(maxCredits, credits);
        }

        boolean packet(byte[] seg, boolean lose) throws Exception {
            drain();
            if (credits <= 0) return false;
            credits--;
            if (lose) return true;                            // consumed by the VU, never seen by the phone
            cd.onIndication();
            int before = re.dropped();
            byte[] f = re.feed(seg);
            if (re.dropped() != before) cd.onPartialDropped(); // what DownloadActivity does on "partial message discarded"
            if (f != null) cd.onFrame(f);
            return true;
        }

        boolean frame(byte[] f, boolean cutSecond) throws Exception {
            int n = (f.length + Kwp.MAX_SEGMENT_DATA - 1) / Kwp.MAX_SEGMENT_DATA;
            for (int i = 0; i < n; i++) {
                int from = i * Kwp.MAX_SEGMENT_DATA, to = Math.min(f.length, from + Kwp.MAX_SEGMENT_DATA);
                byte[] seg = new byte[2 + to - from];
                seg[0] = (byte) (i == 0 ? n : 0); seg[1] = (byte) (i + 1);
                System.arraycopy(f, from, seg, 2, to - from);
                if (!packet(seg, cutSecond && i == n - 1)) return false;
            }
            return true;
        }

        void sendBlock(int ctr) throws Exception {
            if (ctr > totalBlocks) return;
            if (ctr == starveAt) { drain(); credits = 0; starveAt = -1; }   // out of credit, and the app cannot know
            int[] d = new int[ctr == totalBlocks ? 100 : 255];   // short last block = end of file
            d[0] = 0x76; d[1] = 0x06; d[2] = ctr >> 8; d[3] = ctr & 0xFF;
            boolean cut = leakEvery > 0 && ctr % leakEvery == 0 && leaked.add(ctr);
            if (cut) leaks++;
            frame(vu(d), cut);
        }

        /** The VU answers everything the app wrote since the last call. @return true if there was something to answer */
        boolean react() throws Exception {
            boolean any = false;
            while (sentSeen < L.sent.size()) {
                byte[] s = L.sent.get(sentSeen++); any = true;
                int i = 2 + ((s[2] & 0xFF) == 0x80 ? 4 : 3), sid = s[i] & 0xFF;
                switch (sid) {
                    case 0x82: frame(vu(0x7F, 0x82, 0x22), false); break;
                    case 0x81: frame(vu(0xC1, 0xEA, 0x8F), false); break;
                    case 0x10: frame(vu(0x50, 0x81), false); break;
                    case 0x35: frame(vu(0x75, 0x00, 0xFF), false); break;
                    case 0x36: frame(vu(0x7F, 0x36, 0x78), false); frame(vu(0x7F, 0x36, 0x78), false); sendBlock(1); break;
                    case 0x83: sendBlock(((s[i + 2] & 0xFF) << 8) | (s[i + 3] & 0xFF)); break;   // ack(n) = "send block n"
                    default: break;
                }
            }
            return any;
        }

        /** Runs until the last block arrived or the app gives up. @return blocks received */
        int run(int starveAtBlock) throws Exception {
            starveAt = starveAtBlock;
            cd.start();
            for (int step = 0; step < 100000; step++) {
                boolean handled = react();
                if (cd.ended() || cd.blocks() >= totalBlocks) break;
                if (!handled && !cd.retryStall()) break;      // ~3 s of silence: the app re-sends the last ack, or gives up
            }
            return cd.blocks();
        }
    }

    /** Phone power markers for the trace (engine start drops the charger). */
    static void powerSuite() {
        System.out.println("== power trace markers ==");
        PowerTrace pt = new PowerTrace();
        ck("first battery line", pt.battery(1, 2, 87, 4123), "POWER battery plugged=AC status=charging level=87% volt=4123mV");
        ck("same state, other voltage: no line", pt.battery(1, 2, 87, 4090), null);
        ck("charger dropped -> line", pt.battery(0, 3, 87, 4011), "POWER battery plugged=NONE status=discharging level=87% volt=4011mV");
        ck("level change -> line", pt.battery(0, 3, 86, 4005), "POWER battery plugged=NONE status=discharging level=86% volt=4005mV");
        ck("USB+AC names", PowerTrace.pluggedName(3), "AC+USB");
        ck("wireless name", PowerTrace.pluggedName(4), "WIRELESS");
        ck("edge connected", PowerTrace.edge(true), "POWER connected");
        ck("edge disconnected", PowerTrace.edge(false), "POWER disconnected");
        ck("unknown status", PowerTrace.statusName(1), "unknown");
    }

    static void leakySuite() throws Exception {
        System.out.println("== 0.4.6: VU credit starvation on an ignition-on download (synthetic VU) ==");
        LeakyVu ok = new LeakyVu(489, 0);
        ck("sanity: healthy VU, 489 blocks", ok.run(0), 489);

        LeakyVu lk = new LeakyVu(489, 15);                    // ~1 interrupted block per 15, as in the log (12 in 190 blocks)
        int got = lk.run(0);
        System.out.println("  leaky VU: blocks=" + got + " leaks=" + lk.leaks + " retries=" + lk.cd.retries() + " vuCredits=" + lk.credits
                + " maxCredits=" + lk.maxCredits + " writes=" + lk.L.credits);
        ck("leaky VU: all 489 blocks arrive", got, 489);
        ck("leaky VU: VU credit balance never above 254", lk.maxCredits <= 254, true);
        boolean small = true; for (int c : lk.L.credits) small &= c <= CardDownload.CREDIT_MAX;
        ck("every credit write is <= 0xFE", small, true);

        LeakyVu st = new LeakyVu(489, 0);                     // VU suddenly has no credit left at block 60 and says nothing
        ck("starved VU recovers after the stall top-up", st.run(60), 489);
        ck("stall top-up is bounded", st.maxCredits <= 254, true);

        // TT-R2-005: the same VUs under STRICT. The stall is the known cost of not guessing credits; it is documented, not hidden.
        LeakyVu sl = new LeakyVu(489, 15, TransportPolicy.STRICT);
        int gotStrict = sl.run(0);
        ck("STRICT: no extra credit is ever written on a leaky VU (initial + reference top-ups only)", extraWrites(sl.L.credits), 0);
        ck("STRICT: the field stall of the leaky VU is NOT papered over (blocks < 489)", gotStrict < 489, true);
        LeakyVu ss = new LeakyVu(489, 0, TransportPolicy.STRICT);
        ss.run(60);
        ck("STRICT: a VU that silently ran out of credit gets no speculative top-up", extraWrites(ss.L.credits), 0);
    }

    /** Credit writes that are neither the initial grant nor a reference top-up (101..254 consumed). */
    static int extraWrites(List<Integer> credits) {
        int n = 0;
        for (int i = 1; i < credits.size(); i++) { int c = credits.get(i); if (c < CardDownload.CREDIT_TOPUP_AT) n++; }
        return n;
    }

    /** Replays VU indications from a real capture; our requests must equal the phone's, byte for byte. */
    static void replay(String fixture, String expectedDdd) throws Exception {
        System.out.println("== replay of real capture ==");
        List<String> lines = java.nio.file.Files.readAllLines(java.nio.file.Paths.get(fixture));
        List<String> ph = new ArrayList<String>(), seq = new ArrayList<String>();
        for (String l : lines) { if (l.startsWith("PH ")) ph.add(l.substring(3)); if (!l.isEmpty()) seq.add(l); }
        FakeLink L = new FakeLink(); final CardDownload cd = new CardDownload(L, 1);
        Kwp.Reassembler re = new Kwp.Reassembler();
        int budget = 0, minBudget = Integer.MAX_VALUE, phIdx = 0, mismatches = 0, credSeen = 0;
        cd.start();
        for (String l : seq) {
            String kind = l.substring(0, 2), hex = l.substring(3);
            // drain our credits into the budget
            while (credSeen < L.credits.size()) budget += L.credits.get(credSeen++);
            if (kind.equals("PH")) {
                String ours = phIdx < L.sent.size() ? h(L.sent.get(phIdx)) : "<none>";
                if (!ours.equals(hex)) { if (mismatches++ < 5) System.out.println("  mismatch #" + phIdx + " ours=" + ours + " ref=" + hex); }
                phIdx++;
            } else if (kind.equals("VU")) {
                budget--; minBudget = Math.min(minBudget, budget);
                cd.onIndication();
                byte[] f = re.feed(unhex(hex));
                if (f != null) cd.onFrame(f);
            }
        }
        ck("all " + ph.size() + " requests identical to reference", mismatches, 0);
        ck("no extra requests", L.sent.size(), ph.size());
        ck("credit budget never exhausted", minBudget >= 0, true);
        ck("download finished", cd.state(), CardDownload.State.DONE);
        byte[] exp = java.nio.file.Files.readAllBytes(java.nio.file.Paths.get(expectedDdd));
        ck("real capture: integrity check passes", Ddd.validate(L.result), null);
        ck("DDD identical to file rebuilt from capture", L.result != null && java.util.Arrays.equals(L.result, exp), true);
        ck("blocks", cd.blocks(), 489);
        List<Integer> refCredits = new ArrayList<Integer>();
        for (String l : seq) if (l.startsWith("CR ")) refCredits.add(Integer.parseInt(l.substring(3, 5), 16));
        boolean close = L.credits.size() - 1 >= refCredits.size() - 1;
        for (int i = 0; i < refCredits.size() && i + 1 < L.credits.size(); i++)
            close &= Math.abs(L.credits.get(i + 1) - refCredits.get(i)) <= 1;
        ck("credit top-ups match reference (±1)", close, true);
        System.out.println("  min credit budget " + minBudget + ", ours " + L.credits + ", reference top-ups " + refCredits);
    }
}
