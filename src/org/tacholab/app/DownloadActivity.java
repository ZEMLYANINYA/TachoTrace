package org.tacholab.app;

import android.app.Activity;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothGatt;
import android.bluetooth.BluetoothGattCallback;
import android.bluetooth.BluetoothGattCharacteristic;
import android.bluetooth.BluetoothGattDescriptor;
import android.bluetooth.BluetoothGattService;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.view.View;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import java.io.File;
import java.io.FileOutputStream;
import java.io.OutputStream;
import java.text.SimpleDateFormat;
import java.util.ArrayDeque;
import java.util.Date;
import java.util.Locale;
import java.util.UUID;

/**
 * Downloads the driver card in slot 1 through a Stoneridge SE5000 over BLE.
 * GATT transport only; the protocol lives in CardDownload / Kwp (JVM-tested against a real capture).
 * Writes go ONLY to the vendor download channel (requests) and its credit characteristic.
 */
public class DownloadActivity extends Activity implements CardDownload.Link {
    static final String EXTRA_ADDRESS = "address";
    static final String PREFS = "tacholab", PENDING_IMPORT = "pending_import";
    static final UUID SVC = UUID.fromString("eef90782-55dd-4388-b80b-695aba7a69b5");
    static final UUID DATA = UUID.fromString("29d3a479-1592-47df-80a4-afa742d369bb");
    static final UUID CREDIT = UUID.fromString("db9c4128-bff3-41fe-a306-fb6f9a8aeb2d");
    static final UUID CCCD = UUID.fromString("00002902-0000-1000-8000-00805f9b34fb");
    static final int REQ_SAVE = 41;
    static final long SETUP_TIMEOUT = 25000, CARD_READ_TIMEOUT = 90000, STEP_TIMEOUT = 20000;
    /** Reference app paces one block per ~270 ms; a faster phone made the SE5000 stall mid-transfer. */
    static final long ACK_PERIOD_MS = 265, ACK_MIN_DELAY_MS = 40, STALL_RETRY_MS = 3000,
            SETTLE_AFTER_CONNECT_MS = 8000, WRITE_RESPONSE_TIMEOUT_MS = 8000;
    long connectedAt, writeIssuedAt;
    long lastAckAt;

    final Handler ui = new Handler(Looper.getMainLooper());
    final ArrayDeque<Runnable> ops = new ArrayDeque<Runnable>();
    final StringBuilder log = new StringBuilder();
    boolean opBusy;
    long lastActivity;

    BluetoothDevice device;
    BluetoothGatt gatt;
    BluetoothGattCharacteristic dataChar, creditChar;
    CardDownload cd;
    Kwp.Reassembler re;
    byte[] result;
    File saved;

    TextView status, logView;
    Button startBtn, cancelBtn, openBtn, saveBtn;

    private final Runnable watchdog = new Runnable() {
        @Override public void run() {
            if (gatt == null) return;
            long limit = cd == null ? SETUP_TIMEOUT
                    : (cd.state() == CardDownload.State.TRANSFER && cd.blocks() == 0 ? CARD_READ_TIMEOUT : STEP_TIMEOUT);
            long silence = SystemClock.elapsedRealtime() - lastActivity;
            if (opBusy && writeIssuedAt > 0 && SystemClock.elapsedRealtime() - writeIssuedAt > WRITE_RESPONSE_TIMEOUT_MS) {
                // Field test: the VU's Bluetooth stack can hang completely (no ATT response, link drops 0x22 later).
                String why = "связь с ВУ потеряна: нет ответа на запись " + (WRITE_RESPONSE_TIMEOUT_MS / 1000) + " с";
                if (cd != null) cd.transportError(why); else failed(why, false);
                return;
            }
            if (cd != null && cd.state() == CardDownload.State.TRANSFER && cd.blocks() > 0
                    && silence > STALL_RETRY_MS && cd.retryStall()) {
                touch();
                ui.postDelayed(this, 1000);
                return;
            }
            if (silence > limit) {
                if (cd != null) cd.timeout(); else failed("таймаут подключения", false);
                return;
            }
            ui.postDelayed(this, 1000);
        }
    };

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        setTitle("Скачать карту • SE5000");
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        buildUi();
        String addr = getIntent().getStringExtra(EXTRA_ADDRESS);
        BluetoothAdapter a = BluetoothAdapter.getDefaultAdapter();
        if (addr == null || a == null || !BluetoothAdapter.checkBluetoothAddress(addr)) {
            setStatus("Устройство не выбрано");
            startBtn.setEnabled(false);
            return;
        }
        device = a.getRemoteDevice(addr);
        setStatus("Перед стартом:\n• твоя карта в слоте 1\n• машина стоит, зажигание включено\n• тахограф сопряжён с телефоном\n\n"
                + "Будут отправлены только команды выкачки карты по Annex 1C Appendix 7 (старт сессии, запрос карты, подтверждения, завершение). "
                + "PIN, настройки и данные тахографа не изменяются. Займёт около 2–3 минут.\n\n"
                + "Совет: на время выкачки отключи другие Bluetooth-устройства (часы, наушники) и не уходи с этого экрана.");
    }

    void buildUi() {
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setPadding(32, 32, 32, 32);
        status = new TextView(this);
        status.setTextSize(17);
        root.addView(status);
        LinearLayout row = new LinearLayout(this);
        row.setOrientation(LinearLayout.HORIZONTAL);
        startBtn = button("Скачать карту", new View.OnClickListener() { @Override public void onClick(View v) { startDownload(); } });
        cancelBtn = button("Отмена", new View.OnClickListener() { @Override public void onClick(View v) { if (cd != null) cd.cancel(); else failed("отменено", false); } });
        row.addView(startBtn); row.addView(cancelBtn);
        root.addView(row);
        LinearLayout row2 = new LinearLayout(this);
        row2.setOrientation(LinearLayout.HORIZONTAL);
        openBtn = button("Открыть в TachoLab", new View.OnClickListener() { @Override public void onClick(View v) { openInApp(); } });
        saveBtn = button("Сохранить DDD…", new View.OnClickListener() { @Override public void onClick(View v) { saveAs(); } });
        row2.addView(openBtn); row2.addView(saveBtn);
        root.addView(row2);
        logView = new TextView(this);
        logView.setTextIsSelectable(true);
        logView.setTextSize(12);
        logView.setPadding(0, 24, 0, 0);
        root.addView(logView);
        ScrollView sv = new ScrollView(this);
        sv.addView(root);
        setContentView(sv);
        cancelBtn.setEnabled(false); openBtn.setEnabled(false); saveBtn.setEnabled(false);
    }

    Button button(String text, View.OnClickListener l) {
        Button b = new Button(this);
        b.setText(text);
        b.setOnClickListener(l);
        return b;
    }

    void setStatus(String s) { status.setText(s); }

    void add(String line) {
        log.append(new SimpleDateFormat("HH:mm:ss", Locale.ROOT).format(new Date())).append("  ").append(line).append('\n');
        logView.setText(log);
    }

    // ---------------- GATT ----------------

    void startDownload() {
        if (device == null) return;
        closeGatt();
        cd = null; result = null; saved = null; re = new Kwp.Reassembler(); lastAckAt = 0; writeIssuedAt = 0;
        startBtn.setEnabled(false); cancelBtn.setEnabled(true); openBtn.setEnabled(false); saveBtn.setEnabled(false);
        setStatus("Подключение к ВУ…");
        add("Подключение по LE…");
        touch();
        try {
            gatt = device.connectGatt(this, false, new Cb(), BluetoothDevice.TRANSPORT_LE);
        } catch (SecurityException e) {
            failed("нет разрешения Bluetooth: " + e.getMessage(), false); return;
        }
        if (gatt == null) { failed("не удалось создать GATT", false); return; }
        ui.postDelayed(watchdog, 1000);
    }

    void touch() { lastActivity = SystemClock.elapsedRealtime(); }

    class Cb extends BluetoothGattCallback {
        @Override public void onConnectionStateChange(final BluetoothGatt g, final int st, final int state) {
            ui.post(new Runnable() { @Override public void run() {
                if (g != gatt) { safeClose(g); return; }
                touch();
                if (st == 0 && state == BluetoothGatt.STATE_CONNECTED) {
                    connectedAt = SystemClock.elapsedRealtime();
                    add("Подключено. Запрос MTU…");
                    boolean ok;
                    try { ok = g.requestMtu(517); } catch (SecurityException e) { ok = false; }
                    if (!ok) discover(g);
                } else {
                    String why = "соединение разорвано (status " + st + ": " + BleActivity.statusHint(st) + ")";
                    if (cd != null && cd.state() == CardDownload.State.DONE) { closeGatt(); return; }
                    add(why);
                    gatt = null; safeClose(g);
                    if (cd != null) cd.timeout(); // reports failure; no stop possible without link
                    else failed(why, false);
                }
            }});
        }

        @Override public void onMtuChanged(final BluetoothGatt g, final int mtu, final int st) {
            ui.post(new Runnable() { @Override public void run() {
                if (g != gatt) return;
                touch();
                add("MTU " + mtu + (mtu < 247 ? " (меньше ожидаемого 247, продолжаю)" : ""));
                discover(g);
            }});
        }

        @Override public void onServicesDiscovered(final BluetoothGatt g, final int st) {
            ui.post(new Runnable() { @Override public void run() {
                if (g != gatt) return;
                touch();
                BluetoothGattService s = st == 0 ? g.getService(SVC) : null;
                dataChar = s == null ? null : s.getCharacteristic(DATA);
                creditChar = s == null ? null : s.getCharacteristic(CREDIT);
                BluetoothGattDescriptor cccd = dataChar == null ? null : dataChar.getDescriptor(CCCD);
                if (dataChar == null || creditChar == null || cccd == null) {
                    failed("сервис выкачки Stoneridge не найден — это не SE5000 или другая прошивка", false); return;
                }
                add("Сервис выкачки найден, включаю indications…");
                boolean ok;
                try {
                    // Same link pace as the reference session (30 ms interval instead of ~17.5 ms).
                    if (g.requestConnectionPriority(BluetoothGatt.CONNECTION_PRIORITY_BALANCED)) add("Режим соединения: balanced");
                    ok = g.setCharacteristicNotification(dataChar, true);
                    cccd.setValue(BluetoothGattDescriptor.ENABLE_INDICATION_VALUE);
                    ok = ok && g.writeDescriptor(cccd);
                } catch (SecurityException e) { ok = false; }
                if (!ok) failed("не удалось включить indications", false);
                else { opBusy = true; writeIssuedAt = SystemClock.elapsedRealtime(); } // completes in onDescriptorWrite
            }});
        }

        @Override public void onDescriptorWrite(final BluetoothGatt g, BluetoothGattDescriptor d, final int st) {
            ui.post(new Runnable() { @Override public void run() {
                if (g != gatt) return;
                touch();
                opBusy = false;
                if (st != 0) { failed("CCCD: " + BleActivity.statusHint(st), false); return; }
                // The SE5000 renegotiates connection parameters ~6 s after connect; an ack sent during that
                // was lost in the field test. The reference app starts the download after ~8 s.
                long wait = Math.max(0, connectedAt + SETTLE_AFTER_CONNECT_MS - SystemClock.elapsedRealtime());
                add("Indications включены. Ожидание стабилизации соединения " + ((wait + 999) / 1000) + " с…");
                setStatus("Ожидание стабилизации соединения…");
                ui.postDelayed(new Runnable() { @Override public void run() {
                    if (g != gatt || cd != null) return;
                    touch();
                    add("Старт сессии Appendix 7.");
                    cd = new CardDownload(DownloadActivity.this, 1);
                    cd.start();
                }}, wait);
            }});
        }

        @Override public void onCharacteristicWrite(final BluetoothGatt g, BluetoothGattCharacteristic c, final int st) {
            ui.post(new Runnable() { @Override public void run() {
                if (g != gatt) return;
                touch();
                opBusy = false;
                if (st != 0) { if (cd != null) cd.timeout(); add("запись отклонена: " + BleActivity.statusHint(st)); return; }
                runNext();
            }});
        }

        @Override
        @SuppressWarnings("deprecation")
        public void onCharacteristicChanged(final BluetoothGatt g, final BluetoothGattCharacteristic c) {
            if (!DATA.equals(c.getUuid())) return;
            final byte[] raw = c.getValue();
            final byte[] v = raw == null ? null : raw.clone(); // copy on the binder thread
            ui.post(new Runnable() { @Override public void run() {
                if (g != gatt || cd == null || v == null || cd.ended()) return; // after an error: ignore leftovers
                touch();
                cd.onIndication();
                try {
                    byte[] frame = re.feed(v);
                    if (frame != null) cd.onFrame(frame);
                } catch (Kwp.ProtocolException e) {
                    re.reset();
                    cd.transportError("сегменты: " + e.getMessage());
                }
            }});
        }
    }

    void discover(BluetoothGatt g) {
        boolean ok;
        try { ok = g.discoverServices(); } catch (SecurityException e) { ok = false; }
        if (!ok) failed("не удалось начать поиск сервисов", false);
    }

    /** Android GATT runs one operation at a time: queue every write. */
    void enqueue(Runnable r) { ops.add(r); runNext(); }

    void runNext() {
        if (opBusy || gatt == null) return;
        Runnable r = ops.poll();
        if (r == null) return;
        opBusy = true;
        writeIssuedAt = SystemClock.elapsedRealtime();
        r.run();
    }

    @SuppressWarnings("deprecation")
    void write(final BluetoothGattCharacteristic c, final byte[] value) {
        enqueue(new Runnable() { @Override public void run() {
            boolean ok;
            try {
                c.setWriteType(BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT);
                c.setValue(value);
                ok = gatt != null && gatt.writeCharacteristic(c);
            } catch (SecurityException e) { ok = false; }
            if (!ok) {
                opBusy = false;
                add("стек не принял запись");
                if (cd != null) cd.timeout();
            }
        }});
    }

    // ---------------- CardDownload.Link ----------------

    @Override public void send(final byte[] segment) {
        boolean ack = segment.length == 10 && (segment[2] & 0xFF) == 0x80 && (segment[6] & 0xFF) == Kwp.SID_ACK_SUB;
        if (!ack) { write(dataChar, segment); return; }
        long now = SystemClock.uptimeMillis();
        long at = Math.max(now + ACK_MIN_DELAY_MS, lastAckAt + ACK_PERIOD_MS);
        lastAckAt = at;
        ui.postAtTime(new Runnable() { @Override public void run() {
            if (cd != null && !cd.ended() && gatt != null) write(dataChar, segment); // never after Stop/failure
        }}, at);
    }

    @Override public void credit(int n) { write(creditChar, new byte[]{(byte) n}); }

    @Override public void progress(String s) { setStatus(s); add(s); }

    @Override public void finished(byte[] ddd) {
        result = ddd;
        try {
            File dir = new File(getFilesDir(), "downloads");
            if (!dir.isDirectory() && !dir.mkdirs()) throw new java.io.IOException("нет папки");
            saved = new File(dir, "card_" + new SimpleDateFormat("yyyyMMdd_HHmm", Locale.ROOT).format(new Date()) + ".ddd");
            FileOutputStream o = new FileOutputStream(saved);
            try { o.write(ddd); } finally { o.close(); }
        } catch (Exception e) {
            saved = null;
            add("не удалось сохранить во внутреннюю память: " + e.getMessage());
        }
        add("Готово: " + cd.blocks() + " блоков, " + ddd.length + " байт, " + Ddd.blockCount(ddd) + " разделов. Ожиданий ВУ: " + cd.pendingResponses());
        setStatus("Карта скачана: " + (ddd.length / 1024) + " КБ.\nОткрой в TachoLab для анализа или сохрани файл DDD.");
        startBtn.setText("Скачать ещё раз");
        startBtn.setEnabled(true); cancelBtn.setEnabled(false);
        openBtn.setEnabled(saved != null); saveBtn.setEnabled(true);
        ui.postDelayed(new Runnable() { @Override public void run() { closeGatt(); } }, 500);
    }

    @Override public void failed(String reason, boolean sendStop) {
        add("ОШИБКА: " + reason);
        setStatus("Не получилось: " + reason + "\n\nПроверь карту в слоте 1, зажигание и что другое приложение не подключено к тахографу. Журнал ниже можно скопировать.");
        startBtn.setText("Повторить");
        startBtn.setEnabled(true); cancelBtn.setEnabled(false);
        ops.clear();
        if (sendStop && gatt != null && dataChar != null) {
            // If a write is still in flight, the stop goes out from onCharacteristicWrite -> runNext().
            write(dataChar, Kwp.segment(Kwp.stopCommunication())); // leave the VU in a clean state
            add("Отправлен StopCommunication");
            ui.postDelayed(new Runnable() { @Override public void run() { closeGatt(); } }, 1500);
        } else {
            closeGatt();
        }
    }

    // ---------------- results ----------------

    void openInApp() {
        if (saved == null) return;
        getSharedPreferences(PREFS, MODE_PRIVATE).edit().putString(PENDING_IMPORT, saved.getAbsolutePath()).apply();
        Intent i = new Intent(this, MainActivity.class);
        i.addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        startActivity(i);
        finish();
    }

    void saveAs() {
        if (result == null) return;
        Intent i = new Intent(Intent.ACTION_CREATE_DOCUMENT);
        i.addCategory(Intent.CATEGORY_OPENABLE);
        i.setType("application/octet-stream");
        i.putExtra(Intent.EXTRA_TITLE, saved != null ? saved.getName() : "card.ddd");
        try { startActivityForResult(i, REQ_SAVE); } catch (Exception e) { add("нет приложения для сохранения: " + e.getMessage()); }
    }

    @Override
    protected void onActivityResult(int req, int res, Intent data) {
        super.onActivityResult(req, res, data);
        if (req != REQ_SAVE || res != RESULT_OK || data == null || data.getData() == null || result == null) return;
        Uri uri = data.getData();
        try {
            OutputStream o = getContentResolver().openOutputStream(uri);
            if (o == null) throw new java.io.IOException("поток недоступен");
            try { o.write(result); } finally { o.close(); }
            add("Файл сохранён");
        } catch (Exception e) {
            add("Сохранение не удалось: " + e.getMessage());
        }
    }

    void closeGatt() {
        ui.removeCallbacks(watchdog);
        ops.clear();
        opBusy = false;
        if (gatt != null) { BluetoothGatt g = gatt; gatt = null; safeClose(g); }
    }

    static void safeClose(BluetoothGatt g) {
        try { g.disconnect(); g.close(); } catch (SecurityException ignored) { }
    }

    @Override
    protected void onDestroy() {
        closeGatt();
        super.onDestroy();
    }
}
