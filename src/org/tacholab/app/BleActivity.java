package org.tacholab.app;

import android.app.AlertDialog;
import android.app.ListActivity;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothGatt;
import android.bluetooth.BluetoothGattCallback;
import android.bluetooth.BluetoothGattCharacteristic;
import android.bluetooth.BluetoothGattDescriptor;
import android.bluetooth.BluetoothGattService;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.ParcelUuid;
import android.view.View;
import android.widget.ArrayAdapter;
import android.widget.ListView;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.List;
import java.util.Locale;
import java.util.UUID;

/**
 * READ-ONLY Bluetooth probe. It never writes, reads values, enables notifications,
 * bonds, sends PINs or any tachograph commands. It only records what the device advertises,
 * so the transport (LE GATT vs classic SPP) can be decided from a real log.
 */
public class BleActivity extends ListActivity {
    static final int REQ_PERM = 23;
    static final long TIMEOUT_MS = 20000;
    static final String PERM_CONNECT = "android.permission.BLUETOOTH_CONNECT";
    static final UUID SPP = UUID.fromString("00001101-0000-1000-8000-00805f9b34fb");
    static final UUID CCCD = UUID.fromString("00002902-0000-1000-8000-00805f9b34fb");

    static final String SIG_SUFFIX = "-0000-1000-8000-00805f9b34fb";
    /** The ONLY characteristics this probe may read: standard Bluetooth SIG GAP + Device Information.
     *  Vendor services (Stoneridge/VDO) are never read or written. kind: t = text, h = hex, s = secret text, x = secret hex. */
    static final String[][] STD_READ = {
            {"1800", "2a00", "Имя устройства", "s"},
            {"1800", "2a01", "Внешний вид", "h"},
            {"1800", "2a04", "Параметры соединения (PPCP)", "h"},
            {"1800", "2aa6", "Central Address Resolution", "h"},
            {"1800", "2ac9", "Только RPA", "h"},
            {"180a", "2a23", "System ID", "x"},
            {"180a", "2a24", "Модель", "t"},
            {"180a", "2a25", "Серийный номер", "s"},
            {"180a", "2a26", "Прошивка", "t"},
            {"180a", "2a27", "Аппаратная версия", "t"},
            {"180a", "2a28", "Версия ПО", "t"},
            {"180a", "2a29", "Производитель", "t"},
            {"180a", "2a50", "PnP ID", "h"},
    };

    final Handler ui = new Handler(Looper.getMainLooper());
    final StringBuilder log = new StringBuilder();
    final List<BluetoothGattCharacteristic> readQueue = new ArrayList<BluetoothGattCharacteristic>();
    final java.util.Set<String> secrets = new java.util.LinkedHashSet<String>();
    String address;
    Object[] devices;
    BluetoothGatt gatt;

    private final Runnable timeout = new Runnable() {
        @Override public void run() {
            if (gatt != null) {
                add("Таймаут " + (TIMEOUT_MS / 1000) + " с: сервисы не получены. Соединение закрыто.");
                closeGatt();
                show();
            }
        }
    };

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        setTitle("Bluetooth • TachoLab (только чтение)");
        if (Build.VERSION.SDK_INT >= 31 && checkSelfPermission(PERM_CONNECT) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{PERM_CONNECT}, REQ_PERM);
        }
        refresh();
    }

    @Override
    public void onRequestPermissionsResult(int code, String[] perms, int[] res) {
        super.onRequestPermissionsResult(code, perms, res);
        refresh();
    }

    boolean hasConnect() {
        return Build.VERSION.SDK_INT < 31 || checkSelfPermission(PERM_CONNECT) == PackageManager.PERMISSION_GRANTED;
    }

    void refresh() {
        List<String> rows = new ArrayList<String>();
        rows.add("1. Настройки Bluetooth / сопряжение");
        rows.add("2. Обновить список сопряжённых");
        rows.add("3. Показать / скопировать журнал");
        devices = null;
        String status = null;
        BluetoothAdapter adapter = BluetoothAdapter.getDefaultAdapter();
        if (!hasConnect()) status = "Нет разрешения на подключение";
        else if (adapter == null) status = "Bluetooth недоступен";
        else if (!adapter.isEnabled()) status = "Включи Bluetooth и обнови список";
        else {
            try {
                devices = adapter.getBondedDevices().toArray();
            } catch (SecurityException e) {
                status = "Отказано в доступе: " + e.getMessage();
            }
            if (devices != null && devices.length == 0) status = "Нет сопряжённых устройств";
            if (devices != null) for (Object o : devices) {
                BluetoothDevice d = (BluetoothDevice) o;
                rows.add(safeName(d) + " — " + d.getAddress() + " · " + typeName(d.getType()));
            }
        }
        if (status != null) rows.add(status);
        setListAdapter(new ArrayAdapter<String>(this, android.R.layout.simple_list_item_1, rows));
    }

    @Override
    protected void onListItemClick(ListView l, View v, int pos, long id) {
        if (pos == 0) { startActivity(new Intent("android.settings.BLUETOOTH_SETTINGS")); return; }
        if (pos == 1) { refresh(); return; }
        if (pos == 2) { show(); return; }
        int i = pos - 3;
        if (devices == null || i < 0 || i >= devices.length) return;
        final BluetoothDevice d = (BluetoothDevice) devices[i];
        final boolean se5000 = safeName(d).startsWith("SE5000");
        String[] items = se5000
                ? new String[]{"Проба (только чтение)", "Скачать карту водителя (SE5000)"}
                : new String[]{"Проба (только чтение)", "Скачать карту — пока только Stoneridge SE5000"};
        new AlertDialog.Builder(this)
                .setTitle(safeName(d))
                .setItems(items, new android.content.DialogInterface.OnClickListener() {
                    @Override public void onClick(android.content.DialogInterface dialog, int which) {
                        if (which == 0) probe(d);
                        else if (se5000) startActivity(new Intent(BleActivity.this, DownloadActivity.class)
                                .putExtra(DownloadActivity.EXTRA_ADDRESS, d.getAddress()));
                        else Toast.makeText(BleActivity.this, "Для VDO и других ВУ протокол ещё не исследован", Toast.LENGTH_LONG).show();
                    }
                })
                .show();
    }

    void probe(BluetoothDevice d) {
        closeGatt();
        log.setLength(0);
        secrets.clear();
        readQueue.clear();
        address = d.getAddress();
        addSecret(safeName(d));
        add("TachoLab 0.4.1 BLE probe, только чтение");
        add("Время: " + new SimpleDateFormat("yyyy-MM-dd HH:mm:ss Z", Locale.ROOT).format(new Date()));
        add("Android API " + Build.VERSION.SDK_INT + ", " + Build.MANUFACTURER + " " + Build.MODEL);
        add("Устройство: " + safeName(d) + " / " + d.getAddress());
        add("Тип: " + typeName(d.getType()) + ", сопряжение: " + bondName(d.getBondState()));
        ParcelUuid[] uuids = d.getUuids(); // cached SDP record; no new query is sent
        if (uuids == null || uuids.length == 0) add("SDP UUID (кэш): нет данных");
        else {
            add("SDP UUID (кэш), " + uuids.length + ":");
            for (ParcelUuid u : uuids) add("  " + u + (SPP.equals(u.getUuid()) ? "  ← SPP (Serial Port Profile)" : ""));
        }
        if (d.getType() == BluetoothDevice.DEVICE_TYPE_CLASSIC) {
            add("Устройство только classic: GATT по LE недоступен. ITS по Annex 1C App.13 идёт через SPP.");
            show();
            return;
        }
        add("GATT: подключение по LE…");
        try {
            gatt = d.connectGatt(this, false, new ProbeCallback(this), BluetoothDevice.TRANSPORT_LE);
        } catch (SecurityException e) {
            add("Отказано в доступе: " + e.getMessage());
        }
        if (gatt == null) { add("Не удалось создать GATT"); show(); return; }
        ui.postDelayed(timeout, TIMEOUT_MS);
        Toast.makeText(this, "Подключение GATT…", Toast.LENGTH_SHORT).show();
    }

    void add(String line) { log.append(line).append('\n'); }

    /** Serial-like digit runs (6+) are hidden in the shared copy; short strings are left as is. */
    void addSecret(String s) {
        if (s == null || s.trim().length() < 4) return;
        java.util.regex.Matcher m = java.util.regex.Pattern.compile("\\d{6,}").matcher(s);
        boolean found = false;
        while (m.find()) {
            found = true;
            if (!m.group().matches("0+")) secrets.add(m.group()); // all-zero runs are placeholders, not IDs
        }
        if (!found) secrets.add(s.trim());
    }

    String masked(String text) {
        if (address != null && address.length() == 17) text = text.replace(address, address.substring(0, 8) + ":XX:XX:XX");
        for (String s : secrets) text = text.replace(s, "<скрыто>");
        return text;
    }

    static String shortUuid(UUID u) {
        String s = u.toString().toLowerCase(Locale.ROOT);
        return s.startsWith("0000") && s.endsWith(SIG_SUFFIX) ? s.substring(4, 8) : null;
    }

    /** Returns {name, kind} if the characteristic is on the whitelist and readable, otherwise null. */
    static String[] stdInfo(BluetoothGattService s, BluetoothGattCharacteristic c) {
        String sv = shortUuid(s.getUuid()), ch = shortUuid(c.getUuid());
        if (sv == null || ch == null || (c.getProperties() & BluetoothGattCharacteristic.PROPERTY_READ) == 0) return null;
        for (String[] r : STD_READ) if (r[0].equals(sv) && r[1].equals(ch)) return new String[]{r[2], r[3]};
        return null;
    }

    static String[] stdInfo(UUID ch) {
        String c = shortUuid(ch);
        if (c != null) for (String[] r : STD_READ) if (r[1].equals(c)) return new String[]{r[2], r[3]};
        return new String[]{String.valueOf(ch), "h"};
    }

    static String hex(byte[] v) {
        StringBuilder s = new StringBuilder();
        for (byte b : v) s.append(String.format(Locale.ROOT, "%02X ", b & 0xff));
        return s.toString().trim();
    }

    void queueStandardReads(List<BluetoothGattService> services) {
        readQueue.clear();
        for (BluetoothGattService s : services)
            for (BluetoothGattCharacteristic c : s.getCharacteristics())
                if (stdInfo(s, c) != null) readQueue.add(c);
        add("Чтение стандартной информации SIG (" + readQueue.size() + " хар-к; сервисы вендора не трогаются)…");
    }

    /** Android GATT allows one operation at a time: read strictly sequentially. */
    void readNext() {
        if (gatt == null) return;
        if (readQueue.isEmpty()) {
            closeGatt();
            add("Соединение закрыто.");
            show();
            return;
        }
        BluetoothGattCharacteristic c = readQueue.remove(0);
        ui.removeCallbacks(timeout);
        ui.postDelayed(timeout, TIMEOUT_MS);
        boolean ok;
        try { ok = gatt.readCharacteristic(c); } catch (SecurityException e) { ok = false; }
        if (!ok) { add("  " + stdInfo(c.getUuid())[0] + ": запрос не принят стеком"); readNext(); }
    }

    void onRead(UUID uuid, byte[] value, int status) {
        String[] info = stdInfo(uuid);
        String label = "  " + info[0] + " (" + shortUuid(uuid) + "): ";
        if (status != 0) add(label + "ошибка, " + statusHint(status));
        else if (value == null) add(label + "нет значения");
        else {
            String v;
            if (info[1].equals("t") || info[1].equals("s")) {
                v = new String(value, java.nio.charset.StandardCharsets.UTF_8).replace("\u0000", "").trim();
                if (info[1].equals("s")) addSecret(v);
            } else {
                v = hex(value);
                if (info[1].equals("x")) secrets.add(v);
            }
            add(label + (v.isEmpty() ? "(пусто)" : v));
        }
        readNext();
    }

    void show() {
        final String text = log.length() == 0 ? "Журнал пуст. Выбери устройство." : log.toString();
        TextView tv = new TextView(this);
        tv.setText(text);
        tv.setTextIsSelectable(true);
        tv.setPadding(32, 24, 32, 24);
        ScrollView sv = new ScrollView(this);
        sv.addView(tv);
        new AlertDialog.Builder(this)
                .setTitle("Журнал Bluetooth")
                .setView(sv)
                .setPositiveButton("OK", null)
                .setNeutralButton("Копировать (скрыть ID)", new android.content.DialogInterface.OnClickListener() {
                    @Override public void onClick(android.content.DialogInterface dialog, int which) { copy(masked(text), "без MAC и серийников"); }
                })
                .setNegativeButton("Копировать всё", new android.content.DialogInterface.OnClickListener() {
                    @Override public void onClick(android.content.DialogInterface dialog, int which) { copy(text, "полностью"); }
                })
                .show();
    }

    void copy(String text, String how) {
        ClipboardManager cm = (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
        if (cm != null) {
            cm.setPrimaryClip(ClipData.newPlainText("TachoLab BLE log", text));
            Toast.makeText(this, "Журнал скопирован " + how, Toast.LENGTH_SHORT).show();
        }
    }

    void closeGatt() {
        readQueue.clear();
        ui.removeCallbacks(timeout);
        if (gatt != null) {
            BluetoothGatt g = gatt;
            gatt = null;
            try { g.disconnect(); g.close(); } catch (SecurityException ignored) { }
        }
    }

    @Override
    protected void onDestroy() {
        closeGatt();
        super.onDestroy();
    }

    static String safeName(BluetoothDevice d) {
        try { String n = d.getName(); return n == null ? "(без имени)" : n; }
        catch (SecurityException e) { return "(имя недоступно)"; }
    }

    static String typeName(int t) {
        switch (t) {
            case BluetoothDevice.DEVICE_TYPE_LE: return "LE";
            case BluetoothDevice.DEVICE_TYPE_CLASSIC: return "classic";
            case BluetoothDevice.DEVICE_TYPE_DUAL: return "dual (LE + classic)";
            default: return "неизвестно";
        }
    }

    static String bondName(int b) {
        switch (b) {
            case BluetoothDevice.BOND_BONDED: return "сопряжено";
            case BluetoothDevice.BOND_BONDING: return "идёт сопряжение";
            default: return "нет";
        }
    }

    static String props(int p) {
        StringBuilder s = new StringBuilder();
        if ((p & BluetoothGattCharacteristic.PROPERTY_BROADCAST) != 0) s.append("BROADCAST ");
        if ((p & BluetoothGattCharacteristic.PROPERTY_READ) != 0) s.append("READ ");
        if ((p & BluetoothGattCharacteristic.PROPERTY_WRITE_NO_RESPONSE) != 0) s.append("WRITE_NO_RESP ");
        if ((p & BluetoothGattCharacteristic.PROPERTY_WRITE) != 0) s.append("WRITE ");
        if ((p & BluetoothGattCharacteristic.PROPERTY_NOTIFY) != 0) s.append("NOTIFY ");
        if ((p & BluetoothGattCharacteristic.PROPERTY_INDICATE) != 0) s.append("INDICATE ");
        if ((p & BluetoothGattCharacteristic.PROPERTY_SIGNED_WRITE) != 0) s.append("SIGNED_WRITE ");
        if ((p & BluetoothGattCharacteristic.PROPERTY_EXTENDED_PROPS) != 0) s.append("EXT_PROPS ");
        return s.length() == 0 ? "-" : s.toString().trim();
    }

    static String statusHint(int status) {
        switch (status) {
            case 0: return "OK";
            case 5: return "недостаточная аутентификация (нужно сопряжение/PIN на ВУ)";
            case 8: return "таймаут соединения";
            case 19: return "устройство разорвало соединение";
            case 22: return "соединение разорвано стеком телефона";
            case 133: return "GATT_ERROR: часто ВУ не в режиме BT, далеко, или занято другим приложением";
            default: return "код " + status;
        }
    }
}

/** Callbacks arrive on a binder thread: only touch the log on the UI thread. */
class ProbeCallback extends BluetoothGattCallback {
    private final BleActivity a;
    ProbeCallback(BleActivity a) { this.a = a; }

    private void post(final Runnable r) { a.ui.post(r); }

    @Override
    public void onConnectionStateChange(final BluetoothGatt g, final int status, final int state) {
        post(new Runnable() { @Override public void run() {
            if (a.gatt != g) { try { g.close(); } catch (SecurityException ignored) { } return; } // stale callback
            a.add("Соединение: status=" + status + " (" + BleActivity.statusHint(status) + "), state=" + state);
            if (status == 0 && state == BluetoothGatt.STATE_CONNECTED) {
                // Small delay helps bonded devices finish encryption before discovery.
                a.ui.postDelayed(new Runnable() { @Override public void run() {
                    if (a.gatt != g) return;
                    boolean ok;
                    try { ok = g.discoverServices(); } catch (SecurityException e) { ok = false; }
                    if (!ok) { a.add("Не удалось начать discovery"); a.closeGatt(); a.show(); }
                }}, 600);
            } else {
                a.closeGatt();
                a.show();
            }
        }});
    }

    @Override
    public void onServicesDiscovered(final BluetoothGatt g, final int status) {
        post(new Runnable() { @Override public void run() {
            if (a.gatt != g) return;
            a.add("GATT discovery: status=" + status + " (" + BleActivity.statusHint(status) + ")");
            List<BluetoothGattService> services = g.getServices();
            a.add("Сервисов: " + services.size() + " (сервисы вендора не читаются, ничего не записывается)");
            for (BluetoothGattService s : services) {
                a.add("Service " + s.getUuid() + (s.getType() == BluetoothGattService.SERVICE_TYPE_PRIMARY ? " [primary]" : " [secondary]"));
                for (BluetoothGattCharacteristic c : s.getCharacteristics()) {
                    a.add("  Char " + c.getUuid() + "  " + BleActivity.props(c.getProperties()) + "  (0x" + Integer.toHexString(c.getProperties()) + ")");
                    for (BluetoothGattDescriptor d : c.getDescriptors()) {
                        a.add("    Desc " + d.getUuid() + (BleActivity.CCCD.equals(d.getUuid()) ? "  (CCCD)" : ""));
                    }
                }
            }
            a.queueStandardReads(services);
            a.readNext();
        }});
    }

    @Override
    @SuppressWarnings("deprecation") // still delivered on API 33+ via the default 4-arg implementation
    public void onCharacteristicRead(final BluetoothGatt g, final BluetoothGattCharacteristic c, final int status) {
        final UUID uuid = c.getUuid();
        final byte[] raw = c.getValue();
        final byte[] value = raw == null ? null : raw.clone(); // copy on the binder thread before posting
        post(new Runnable() { @Override public void run() {
            if (a.gatt != g) return;
            a.onRead(uuid, value, status);
        }});
    }
}
