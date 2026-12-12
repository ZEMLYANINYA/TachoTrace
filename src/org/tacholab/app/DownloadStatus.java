package org.tacholab.app;

/**
 * TT-R2-006: what a finished download really proves, one field per claim.
 *
 * transportEof: the VU ended the transfer with a short last block (Appendix 7).
 * structureValid: the TLV chain is consistent (Ddd.validate), every signed EF is followed by a non-empty signature.
 * semanticCompleteness: UNKNOWN until the mandatory-EF manifest per card generation is implemented from Annex IC Appendix 2/7.
 * signatureStatus: NOT_VERIFIED until the signatures and the certificate chain are checked (Appendix 11).
 * closeConfirmed: the VU confirmed TransferExit and the final StopCommunication.
 * None of them is "the card is complete and authentic". Pure Java.
 */
final class DownloadStatus {
    static final String UNKNOWN = "UNKNOWN", NOT_VERIFIED = "NOT_VERIFIED";

    final boolean transportEof, structureValid, closeConfirmed;
    final String semanticCompleteness, signatureStatus;

    DownloadStatus(boolean transportEof, boolean structureValid, boolean closeConfirmed) {
        this.transportEof = transportEof; this.structureValid = structureValid; this.closeConfirmed = closeConfirmed;
        this.semanticCompleteness = UNKNOWN; this.signatureStatus = NOT_VERIFIED;
    }

    /** Never says "complete" or "verified". */
    boolean provenComplete() { return false; }
    boolean provenAuthentic() { return false; }

    String summary() {
        return "EOF=" + (transportEof ? "yes" : "no") + " structure=" + (structureValid ? "OK" : "INVALID")
                + " completeness=" + semanticCompleteness + " signature=" + signatureStatus
                + " close=" + (closeConfirmed ? "confirmed" : "not-confirmed");
    }
}
