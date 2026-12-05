package org.tacholab.app;

/** Minimal structural check of a card download (TLV: FID16, type8, length16, data). */
final class Ddd {
    private Ddd() { }

    /** @return null if the TLV chain covers the whole file and contains card activity data, otherwise a reason */
    static String validate(byte[] b) {
        if (b == null || b.length < 5) return "пустой файл";
        int o = 0, n = 0;
        boolean activity = false;
        while (o < b.length) {
            if (o + 5 > b.length) return "обрывок заголовка на " + o;
            int fid = ((b[o] & 0xFF) << 8) | (b[o + 1] & 0xFF);
            int type = b[o + 2] & 0xFF;
            int len = ((b[o + 3] & 0xFF) << 8) | (b[o + 4] & 0xFF);
            if (type > 3) return "неизвестный тип блока " + type;
            if (o + 5 + len > b.length) return "блок 0x" + Integer.toHexString(fid) + " выходит за файл";
            if (fid == 0x0504 && (type == 0 || type == 2) && len > 4) activity = true;
            o += 5 + len;
            n++;
        }
        if (!activity) return "нет данных активности (EF Driver_Activity_Data)";
        return null;
    }

    static int blockCount(byte[] b) {
        int o = 0, n = 0;
        while (o + 5 <= b.length) { o += 5 + (((b[o + 3] & 0xFF) << 8) | (b[o + 4] & 0xFF)); n++; }
        return n;
    }
}
