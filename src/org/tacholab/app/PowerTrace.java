package org.tacholab.app;

/**
 * Formats phone power events for the diagnostic trace (no Android imports, JVM-testable).
 * Purpose: a cranking dip on the truck's 24 V rail usually drops the phone charger for a moment,
 * so a POWER line gives the log an engine-start marker next to the BLE events.
 * Only plugged/status/level changes produce a line; voltage is printed but does not trigger one.
 */
final class PowerTrace {
    private String lastKey;

    /** @return the trace line, or null when nothing relevant changed since the previous call. */
    String battery(int plugged, int status, int level, int voltageMv) {
        String key = plugged + "/" + status + "/" + level;
        if (key.equals(lastKey)) return null;
        lastKey = key;
        return "POWER battery plugged=" + pluggedName(plugged) + " status=" + statusName(status)
                + " level=" + level + "% volt=" + voltageMv + "mV";
    }

    /** ACTION_POWER_CONNECTED / ACTION_POWER_DISCONNECTED: separate, exact edge for the timeline. */
    static String edge(boolean connected) {
        return connected ? "POWER connected" : "POWER disconnected";
    }

    static String pluggedName(int p) {
        if (p == 0) return "NONE";
        StringBuilder s = new StringBuilder();
        if ((p & 1) != 0) s.append("AC");
        if ((p & 2) != 0) s.append(s.length() > 0 ? "+USB" : "USB");
        if ((p & 4) != 0) s.append(s.length() > 0 ? "+WIRELESS" : "WIRELESS");
        return s.length() > 0 ? s.toString() : String.valueOf(p);
    }

    static String statusName(int st) {
        switch (st) {
            case 2: return "charging";
            case 3: return "discharging";
            case 4: return "not_charging";
            case 5: return "full";
            default: return "unknown";
        }
    }
}
