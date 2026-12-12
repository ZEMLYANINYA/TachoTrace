package org.tacholab.app;

/**
 * TT-R2-005: local transport policy, immutable, chosen once per session and written to the trace.
 *
 * STRICT (default): the transport exactly as CORTE describes it. No credit the spec does not ask for, no automatic LEGACY.
 * SE5000_LAB: experimental compensation derived from ONE Stoneridge SE5000 field log (ignition on): extra credits after a
 * dropped partial block and after repeated silence. It is a vendor hypothesis, not a requirement of the standard, and it is
 * never selected from a device name: only by an explicit switch of the person running the experiment.
 *
 * The numbers are local policy limits, not normative values. Pure Java, no Android.
 */
final class TransportPolicy {
    enum Profile { STRICT, SE5000_LAB }

    /** Bump when a knob changes meaning, so a trace line identifies the exact behaviour. */
    static final int VERSION = 1;

    final Profile profile;
    final boolean extraCredits;
    final int extraCreditCap, dropCredit, stallCredit, stallCreditAtRetry;

    private TransportPolicy(Profile profile, boolean extraCredits, int cap, int drop, int stall, int stallAt) {
        this.profile = profile; this.extraCredits = extraCredits;
        this.extraCreditCap = cap; this.dropCredit = drop; this.stallCredit = stall; this.stallCreditAtRetry = stallAt;
    }

    static final TransportPolicy STRICT = new TransportPolicy(Profile.STRICT, false, 0, 0, 0, 0);
    static final TransportPolicy SE5000_LAB = new TransportPolicy(Profile.SE5000_LAB, true,
            CardDownload.EXTRA_CREDIT_CAP, CardDownload.DROP_CREDIT, CardDownload.STALL_CREDIT, CardDownload.STALL_CREDIT_AT_RETRY);

    /** The only selector: an explicit switch. Never a device name, address or UUID. */
    static TransportPolicy of(boolean se5000LabSwitch) { return se5000LabSwitch ? SE5000_LAB : STRICT; }

    /** One trace line, no personal data. */
    String describe() {
        return profile + " v" + VERSION + " extraCredits=" + extraCredits
                + (extraCredits ? " cap=" + extraCreditCap + " drop=" + dropCredit + " stall=" + stallCredit + "@retry" + stallCreditAtRetry : "");
    }
}
