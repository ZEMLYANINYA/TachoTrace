package org.tacholab.app;

/** Structural check of a card download (TLV: FID16, type8, length16, data). */
final class Ddd {
    private Ddd() { }

    /** Unsigned blocks allowed by the card download format: EF ICC, EF IC and certificates (C1xx). */
    static boolean mayBeUnsigned(int fid) {
        return fid == 0x0002 || fid == 0x0005 || (fid & 0xFF00) == 0xC100;
    }

    /**
     * @return null if the file is a complete-looking card download, otherwise a reason.
     * Checks: TLV chain covers the whole file; every signed EF (05xx…) is immediately followed by
     * its signature (type+1); the file ends with a signature; activity data present.
     * This catches a download cut on a TLV boundary, which a pure TLV walk would accept.
     */
    static String validate(byte[] b) {
        if (b == null || b.length < 5) return "пустой файл";
        int o = 0, prevFid = -1, prevType = -1;
        boolean activity = false, awaitingSig = false;
        while (o < b.length) {
            if (o + 5 > b.length) return "обрывок заголовка на " + o;
            int fid = ((b[o] & 0xFF) << 8) | (b[o + 1] & 0xFF);
            int type = b[o + 2] & 0xFF;
            int len = ((b[o + 3] & 0xFF) << 8) | (b[o + 4] & 0xFF);
            if (type > 3) return "неизвестный тип блока " + type;
            if (o + 5 + len > b.length) return "блок 0x" + Integer.toHexString(fid) + " выходит за файл";
            boolean isSig = type == 1 || type == 3;
            if (isSig && len == 0) return "пустая подпись у блока 0x" + Integer.toHexString(fid);   // TT-AUD-012: a signature is never empty
            if (awaitingSig) {
                if (!isSig || fid != prevFid || type != prevType + 1)
                    return "нет подписи для блока 0x" + Integer.toHexString(prevFid) + " (файл неполный?)";
                awaitingSig = false;
            } else if (isSig) {
                return "подпись 0x" + Integer.toHexString(fid) + " без данных";
            } else if (!mayBeUnsigned(fid)) {
                awaitingSig = true;
            }
            if (fid == 0x0504 && (type == 0 || type == 2) && len > 4) activity = true;
            prevFid = fid; prevType = type;
            o += 5 + len;
        }
        if (awaitingSig) return "файл оборван: нет подписи последнего блока 0x" + Integer.toHexString(prevFid);
        if (prevType != 1 && prevType != 3) return "файл не заканчивается подписью (неполный?)";
        if (!activity) return "нет данных активности (EF Driver_Activity_Data)";
        return null;
    }

    /**
     * What validate() really proves, for the user and for the log. TT-AUD-012: a structural PASS is NOT authenticity:
     * the signatures (Appendix 11) are not verified, there is no certificate chain, no list of mandatory EFs per generation.
     */
    static String describe(byte[] b) {
        int[] t = new int[4];
        int o = 0, n = 0;
        while (o + 5 <= b.length) {
            int type = b[o + 2] & 0xFF;
            if (type < 4) t[type]++;
            o += 5 + (((b[o + 3] & 0xFF) << 8) | (b[o + 4] & 0xFF));
            n++;
        }
        return "структура файла в порядке (" + n + " разделов: Gen1 " + t[0] + "+" + t[1] + " подп., Gen2 " + t[2] + "+" + t[3]
                + " подп.), подписи и подлинность НЕ проверялись";
    }

    static int blockCount(byte[] b) {
        int o = 0, n = 0;
        while (o + 5 <= b.length) { o += 5 + (((b[o + 3] & 0xFF) << 8) | (b[o + 4] & 0xFF)); n++; }
        return n;
    }
}
