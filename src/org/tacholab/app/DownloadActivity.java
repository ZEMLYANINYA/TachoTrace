package org.tacholab.app;

import android.app.Activity;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothGatt;
import android.bluetooth.BluetoothGattCallback;
import android.bluetooth.BluetoothGattCharacteristic;
import android.bluetooth.BluetoothGattDescriptor;
import android.bluetooth.BluetoothGattService;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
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
    static final int MAX_RECONNECTS = 2;
    /** CORTE transport spec 4.6.2: after our credit write the VU answers with its credits for us. */
    static final long CREDIT_HANDSHAKE_MS = 2500;
    FlowControl flow = new FlowControl();
    boolean handshakeTimerStarted, flowClosing, creditCccdPending;
    long connectedAt, writeIssuedAt;
    long lastAckAt;
    /** KWP timer: only VU data resets it (not write callbacks, credits or UI). */
    long lastRxAt;
    int reconnects;
    boolean linkProblem, userCancelled;
    /** Diagnostic trace without card payload: timings, SIDs, block numbers, statuses. */
    final StringBuilder diag = new StringBuilder();
    long diagT0;
    int opSeq;
    /** Phone power events -> trace (engine-start marker: cranking drops the charger). */
    private final PowerTrace powerTrace = new PowerTrace();
    private BroadcastReceiver powerRx;

    final Handler ui = new Handler(Looper.getMainLooper());
    /** A queued GATT write. FIFO writes are gated by the VU's credits (spec flow control). */
    static final class Op {
        final Runnable run; final boolean fifo, closing;
        Op(Runnable run, boolean fifo, boolean closing) { this.run = run; this.fifo = fifo; this.closing = closing; }
    }
    final ArrayDeque<Op> ops = new ArrayDeque<Op>();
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
            long now = SystemClock.elapsedRealtime();
            long limit = cd == null ? SETUP_TIMEOUT
                    : (cd.state() == CardDownload.State.TRANSFER && cd.blocks() == 0 ? CARD_READ_TIMEOUT : STEP_TIMEOUT);
            // Setup phase: any progress counts. KWP phase: only data from the VU counts.
            long silence = now - (cd == null ? lastActivity : lastRxAt);
            if (opBusy && writeIssuedAt > 0 && now - writeIssuedAt > WRITE_RESPONSE_TIMEOUT_MS) {
                // Field test: the VU's Bluetooth stack can hang completely (no ATT response, link drops 0x22 later).
                String why = "связь с ВУ потеряна: нет ответа на запись " + (WRITE_RESPONSE_TIMEOUT_MS / 1000) + " с";
                trace("WATCHDOG write-response timeout op#" + opSeq + " q=" + ops.size());
                linkProblem = true;
                if (cd != null) cd.transportError(why); else failed(why, false);
                return;
            }
            // Retry only when the request really went out (nothing queued or in flight).
            if (cd != null && cd.state() == CardDownload.State.TRANSFER && cd.blocks() > 0
                    && silence > STALL_RETRY_MS && !opBusy && ops.isEmpty() && cd.retryStall()) {
                trace("RETRY after " + silence + "ms silence, block " + cd.blocks());
                lastRxAt = now;
                ui.postDelayed(this, 500);
                return;
            }
            if (silence > limit) {
                trace("WATCHDOG silence " + silence + "ms state=" + (cd == null ? "SETUP" : cd.state()));
                // A stall in the middle of the data phase after retries: the link is the suspect.
                if (cd != null && cd.state() == CardDownload.State.TRANSFER && cd.blocks() > 0) linkProblem = true;
                if (cd != null) cd.timeout(); else { linkProblem = true; failed("таймаут подключения", false); }
                return;
            }
            ui.postDelayed(this, 500);
        }
    };

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        setTitle("Скачать карту • Smart Tacho V2");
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
        setStatus("Перед стартом:\n• твоя карта в слоте 1\n• машина стоит\n• тахограф сопряжён с телефоном\n"
                + "• зажигание не обязательно: Bluetooth ВУ работает какое-то время после выключения; если тахограф не находится — включи зажигание\n\n"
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
        cancelBtn = button("Отмена", new View.OnClickListener() { @Override public void onClick(View v) {
            userCancelled = true;
            ui.removeCallbacks(restart);
            if (cd != null && !cd.ended()) cd.cancel(); else failed("отменено", false);
        } });
        row.addView(startBtn); row.addView(cancelBtn);
        root.addView(row);
        LinearLayout row2 = new LinearLayout(this);
        row2.setOrientation(LinearLayout.HORIZONTAL);
        openBtn = button("Открыть в TachoLab", new View.OnClickListener() { @Override public void onClick(View v) { openInApp(); } });
        saveBtn = button("Сохранить DDD…", new View.OnClickListener() { @Override public void onClick(View v) { saveAs(); } });
        row2.addView(openBtn); row2.addView(saveBtn);
        root.addView(row2);
        root.addView(button("Копировать диагностику", new View.OnClickListener() { @Override public void onClick(View v) {
            android.content.ClipboardManager cm = (android.content.ClipboardManager) getSystemService(CLIPBOARD_SERVICE);
            if (cm != null) {
                cm.setPrimaryClip(android.content.ClipData.newPlainText("TachoLab diag", diag.toString()));
                android.widget.Toast.makeText(DownloadActivity.this, "Диагностика скопирована (без данных карты)", android.widget.Toast.LENGTH_SHORT).show();
            }
        } }));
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

    /** Restart from block 1 after a link-level failure (resume mid-file is not supported by the protocol as observed). */
    private final Runnable restart = new Runnable() { @Override public void run() { if (!userCancelled) connect(); } };

    void trace(String ev) {
        long now = SystemClock.elapsedRealtime();
        if (diagT0 == 0) diagT0 = now;
        diag.append(String.format(Locale.ROOT, "%8d %s%n", now - diagT0, ev));
    }

    void startDownload() {
        reconnects = 0; userCancelled = false;
        diag.setLength(0); diagT0 = 0;
        trace("SESSION app=0.5 ble=0.4.6 api=" + android.os.Build.VERSION.SDK_INT + " model=" + android.os.Build.MODEL);
        watchPower();
        connect();
    }

    /** Registers once; the sticky battery intent also gives the initial POWER line for this session. */
    private void watchPower() {
        if (powerRx != null) return;
        powerRx = new BroadcastReceiver() {
            @Override public void onReceive(Context c, Intent i) {
                String a = i.getAction();
                if (Intent.ACTION_POWER_CONNECTED.equals(a)) trace(PowerTrace.edge(true));
                else if (Intent.ACTION_POWER_DISCONNECTED.equals(a)) trace(PowerTrace.edge(false));
                else if (Intent.ACTION_BATTERY_CHANGED.equals(a)) {
                    String line = powerTrace.battery(i.getIntExtra("plugged", 0), i.getIntExtra("status", 1),
                            i.getIntExtra("level", -1), i.getIntExtra("voltage", 0));
                    if (line != null) trace(line);
                }
            }
        };
        IntentFilter f = new IntentFilter();
        f.addAction(Intent.ACTION_POWER_CONNECTED);
        f.addAction(Intent.ACTION_POWER_DISCONNECTED);
        f.addAction(Intent.ACTION_BATTERY_CHANGED);
        try { registerReceiver(powerRx, f); } catch (RuntimeException e) { powerRx = null; trace("POWER watch unavailable: " + e); }
    }

    void connect() {
        if (device == null) return;
        closeGatt();
        linkProblem = false;
        trace("CONNECT attempt " + (reconnects + 1));
        cd = null; result = null; saved = null; re = new Kwp.Reassembler(); lastAckAt = 0; writeIssuedAt = 0;
        flow = new FlowControl(); handshakeTimerStarted = false; flowClosing = false; creditCccdPending = false;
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
                trace("CONN status=" + st + " state=" + state);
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
                    linkProblem = true;
                    if (cd != null) cd.transportError(why); // reported once; no stop possible without link
                    else failed(why, false);
                }
            }});
        }

        @Override public void onMtuChanged(final BluetoothGatt g, final int mtu, final int st) {
            ui.post(new Runnable() { @Override public void run() {
                if (g != gatt) return;
                touch();
                add("MTU " + mtu + (mtu < 247 ? " (меньше ожидаемого 247, продолжаю)" : ""));
                trace("MTU " + mtu + " status=" + st);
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
                    failed("сервис выкачки Smart Tacho V2 не найден — это не тахограф второй версии (Smart 2) или Bluetooth ITS отключён", false); return;
                }
                add("Сервис выкачки найден, включаю indications…");
                boolean ok;
                try {
                    // Same link pace as the reference session (30 ms interval instead of ~17.5 ms).
                    if (g.requestConnectionPriority(BluetoothGatt.CONNECTION_PRIORITY_BALANCED)) add("Режим соединения: balanced");
                    ok = g.setCharacteristicNotification(dataChar, true);
                    // Spec 4.1: indications on BOTH FIFO and Credits; the credits CCCD is written after the FIFO one.
                    creditCccdPending = creditChar.getDescriptor(CCCD) != null && g.setCharacteristicNotification(creditChar, true);
                    cccd.setValue(BluetoothGattDescriptor.ENABLE_INDICATION_VALUE);
                    ok = ok && g.writeDescriptor(cccd);
                } catch (SecurityException e) { ok = false; }
                if (!ok) failed("не удалось включить indications", false);
                else { opBusy = true; writeIssuedAt = SystemClock.elapsedRealtime(); } // completes in onDescriptorWrite
            }});
        }

        @Override public void onDescriptorWrite(final BluetoothGatt g, final BluetoothGattDescriptor d, final int st) {
            ui.post(new Runnable() { @Override public void run() {
                if (g != gatt) return;
                touch();
                opBusy = false;
                trace("CCCD " + (CREDIT.equals(d.getCharacteristic().getUuid()) ? "credits" : "fifo") + " st=" + st);
                if (st != 0) { failed("CCCD: " + BleActivity.statusHint(st), false); return; }
                if (creditCccdPending) {
                    creditCccdPending = false;
                    BluetoothGattDescriptor cc = creditChar.getDescriptor(CCCD);
                    boolean ok;
                    try {
                        cc.setValue(BluetoothGattDescriptor.ENABLE_INDICATION_VALUE);
                        ok = g.writeDescriptor(cc);
                    } catch (SecurityException e) { ok = false; }
                    if (ok) { opBusy = true; writeIssuedAt = SystemClock.elapsedRealtime(); add("Подписка на кредиты ВУ…"); return; }
                    add("Подписка на кредиты не удалась — работаю как эталон");
                }
                // The SE5000 renegotiates connection parameters ~6 s after connect; an ack sent during that
                // was lost in the field test. The reference app starts the download after ~8 s.
                long wait = Math.max(0, connectedAt + SETTLE_AFTER_CONNECT_MS - SystemClock.elapsedRealtime());
                add("Indications включены. Ожидание стабилизации соединения " + ((wait + 999) / 1000) + " с…");
                setStatus("Ожидание стабилизации соединения…");
                ui.postDelayed(new Runnable() { @Override public void run() {
                    if (g != gatt || cd != null) return;
                    touch();
                    add("Старт сессии Appendix 7.");
                    trace("KWP start");
                    lastRxAt = SystemClock.elapsedRealtime();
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
                trace("WR done op#" + opSeq + " st=" + st + " dt=" + (SystemClock.elapsedRealtime() - writeIssuedAt) + "ms q=" + ops.size());
                if (st != 0) {
                    add("запись отклонена: " + BleActivity.statusHint(st));
                    if (cd != null) cd.transportError("запись отклонена: " + BleActivity.statusHint(st));
                    return;
                }
                runNext();
            }});
        }

        @Override
        @SuppressWarnings("deprecation")
        public void onCharacteristicChanged(final BluetoothGatt g, final BluetoothGattCharacteristic c) {
            if (CREDIT.equals(c.getUuid())) {
                final byte[] cr = c.getValue();
                final int value = cr == null || cr.length == 0 ? -1 : cr[0] & 0xFF;
                ui.post(new Runnable() { @Override public void run() { if (g == gatt) onVuCredits(value); } });
                return;
            }
            if (!DATA.equals(c.getUuid())) return;
            final byte[] raw = c.getValue();
            final byte[] v = raw == null ? null : raw.clone(); // copy on the binder thread
            ui.post(new Runnable() { @Override public void run() {
                if (g != gatt || cd == null || v == null || cd.ended()) return; // after an error: ignore leftovers
                touch();
                lastRxAt = SystemClock.elapsedRealtime();
                cd.onIndication();
                try {
                    int droppedBefore = re.dropped();
                    byte[] frame = re.feed(v);
                    if (re.dropped() != droppedBefore) {
                        trace("RX partial message discarded (VU retransmission), total " + re.dropped());
                        add("ВУ повторил блок с начала — недособранная копия отброшена");
                        cd.onPartialDropped();
                    }
                    if (frame != null) { trace("RX " + describe(frame)); cd.onFrame(frame); }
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
    void enqueue(Op op) { ops.add(op); runNext(); }

    void runNext() {
        if (opBusy || gatt == null) return;
        Op op = ops.peek();
        if (op == null) return;
        if (op.fifo && !flow.canWrite(op.closing)) {           // wait for VU credits (or handshake timeout)
            return;
        }
        ops.poll();
        if (op.fifo) flow.onFifoWrite();
        opBusy = true;
        writeIssuedAt = SystemClock.elapsedRealtime();
        opSeq++;
        op.run.run();
    }

    void write(BluetoothGattCharacteristic c, byte[] value) { write(c, value, false); }

    @SuppressWarnings("deprecation")
    void write(final BluetoothGattCharacteristic c, final byte[] value, boolean closing) {
        boolean fifo = c != null && DATA.equals(c.getUuid());
        enqueue(new Op(new Runnable() { @Override public void run() {
            boolean ok;
            try {
                c.setWriteType(BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT);
                c.setValue(value);
                ok = gatt != null && gatt.writeCharacteristic(c);
            } catch (SecurityException e) { ok = false; }
            if (!ok) {
                opBusy = false;
                add("стек не принял запись");
                trace("WR rejected by stack op#" + opSeq);
                linkProblem = true;
                if (cd != null) cd.transportError("стек Bluetooth не принял запись");
            }
        }}, fifo, closing));
    }

    // ---------------- CardDownload.Link ----------------

    @Override public void send(final byte[] segment) {
        boolean ack = segment.length == 10 && (segment[2] & 0xFF) == 0x80 && (segment[6] & 0xFF) == Kwp.SID_ACK_SUB;
        if (!ack) { trace("TX " + describeRequest(segment)); write(dataChar, segment); return; }
        long now = SystemClock.uptimeMillis();
        long at = Math.max(now + ACK_MIN_DELAY_MS, lastAckAt + ACK_PERIOD_MS);
        lastAckAt = at;
        trace("TX " + describeRequest(segment) + " delay=" + (at - now) + "ms");
        ui.postAtTime(new Runnable() { @Override public void run() {
            if (cd != null && !cd.ended() && gatt != null) write(dataChar, segment); // never after Stop/failure
        }}, at);
    }

    @Override public void credit(int n) {
        trace("CREDIT " + n);
        write(creditChar, new byte[]{(byte) Math.min(n, CardDownload.CREDIT_MAX)});
        if (!handshakeTimerStarted) {
            handshakeTimerStarted = true;
            ui.postDelayed(new Runnable() { @Override public void run() {
                if (gatt == null || flow.mode() != FlowControl.Mode.HANDSHAKE) return;
                flow.handshakeTimeout();
                add("ВУ не прислал кредиты за " + CREDIT_HANDSHAKE_MS / 1000.0 + " с — работаю как эталон (без ограничения записи)");
                trace("FLOW legacy (no credit indication)");
                runNext();
            }}, CREDIT_HANDSHAKE_MS);
        }
    }

    /** Credit indication from the VU: how many FIFO packets we may write (spec 4.2.3). */
    void onVuCredits(int value) {
        if (value < 0) return;
        boolean first = flow.mode() != FlowControl.Mode.SPEC;
        boolean open = flow.onCreditIndication(value);
        trace("CREDIT_RX " + value + " tx=" + flow.txCredits() + " mode=" + flow.mode());
        if (!open) {
            if (flowClosing || cd == null || cd.ended()) return;     // our own close echoed back
            linkProblem = true;
            cd.transportError("ВУ закрыл канал передачи (кредиты 0xFF)");
            return;
        }
        if (first) add("Канал по спецификации CORTE: ВУ выдал " + value + " кредитов на запись");
        runNext();
    }

    /** Spec 4.6.2: terminate the flow-control connection with credits = -1 (0xFF). */
    @SuppressWarnings("deprecation")
    void closeFlow() {
        if (flowClosing || gatt == null || creditChar == null) return;
        flowClosing = true;
        trace("FLOW close (credits 0xFF)");
        enqueue(new Op(new Runnable() { @Override public void run() {
            boolean ok;
            try {
                creditChar.setWriteType(BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT);
                creditChar.setValue(new byte[]{(byte) CardDownload.CREDIT_DISCONNECT});
                ok = gatt != null && gatt.writeCharacteristic(creditChar);
            } catch (SecurityException e) { ok = false; }
            if (!ok) opBusy = false;
        }}, false, true));
    }

    /** SID / block counter / NRC only — never payload. */
    static String describe(byte[] frame) {
        try {
            byte[] d = Kwp.parse(frame);
            int sid = d[0] & 0xFF;
            if (sid == 0x76 && d.length >= 4) return "sid=76 blk=" + (((d[2] & 0xFF) << 8) | (d[3] & 0xFF)) + " len=" + d.length;
            if (sid == 0x7F && d.length >= 3) return String.format(Locale.ROOT, "sid=7F req=%02X nrc=%02X", d[1] & 0xFF, d[2] & 0xFF);
            return String.format(Locale.ROOT, "sid=%02X len=%d", sid, d.length);
        } catch (Kwp.ProtocolException e) { return "bad frame: " + e.getMessage(); }
    }

    static String describeRequest(byte[] seg) {
        int fmt = seg[2] & 0xFF, sid = fmt == 0x80 ? seg[6] & 0xFF : seg[5] & 0xFF;
        if (sid == Kwp.SID_ACK_SUB) return "sid=83 ack=" + (((seg[8] & 0xFF) << 8) | (seg[9] & 0xFF));
        return String.format(Locale.ROOT, "sid=%02X", sid);
    }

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
        add("Готово: " + cd.blocks() + " блоков, " + ddd.length + " байт, " + Ddd.blockCount(ddd) + " разделов. Ожиданий ВУ: " + cd.pendingResponses()
                + ", повторов: " + cd.retries() + ", переподключений: " + reconnects);
        trace("DONE blocks=" + cd.blocks() + " bytes=" + ddd.length + " retries=" + cd.retries() + " reconnects=" + reconnects);
        setStatus("Карта скачана: " + (ddd.length / 1024) + " КБ.\nОткрой в TachoLab для анализа или сохрани файл DDD.");
        startBtn.setText("Скачать ещё раз");
        startBtn.setEnabled(true); cancelBtn.setEnabled(false);
        openBtn.setEnabled(saved != null); saveBtn.setEnabled(true);
        closeFlow();                                            // spec: credits 0xFF ends the flow-control connection
        ui.postDelayed(new Runnable() { @Override public void run() { closeGatt(); } }, 800);
    }

    @Override public void failed(String reason, boolean sendStop) {
        add("ОШИБКА: " + reason);
        trace("FAIL " + reason + (cd != null ? " blocks=" + cd.blocks() + " retries=" + cd.retries() : "") + " link=" + linkProblem);
        if (linkProblem && !userCancelled && reconnects < MAX_RECONNECTS) {
            // VU Bluetooth hang / dropped link: reconnect and start over from block 1 (partial data is discarded).
            reconnects++;
            ops.clear();
            boolean writeHung = opBusy;
            if (sendStop && gatt != null && dataChar != null && !writeHung) write(dataChar, Kwp.segment(Kwp.stopCommunication()), true);
            if (!writeHung) closeFlow();
            add("Переподключение " + reconnects + "/" + MAX_RECONNECTS + " через 4 с — выкачка начнётся заново с блока 1");
            setStatus("Связь с ВУ прервалась. Переподключение " + reconnects + "/" + MAX_RECONNECTS + "…");
            trace("RECONNECT " + reconnects + " in 4000ms (writeHung=" + writeHung + ")");
            ui.postDelayed(new Runnable() { @Override public void run() { closeGatt(); } }, 1500);
            ui.postDelayed(restart, 4000);
            return;
        }
        if (linkProblem && reconnects >= MAX_RECONNECTS)
            reason += "\n\nЕсли повторяется: выключи и включи зажигание (сброс Bluetooth тахографа) и попробуй снова.";
        setStatus("Не получилось: " + reason + "\n\nПроверь карту в слоте 1, зажигание и что другое приложение не подключено к тахографу. Журнал ниже можно скопировать.");
        startBtn.setText("Повторить");
        startBtn.setEnabled(true); cancelBtn.setEnabled(false);
        ops.clear();
        if (sendStop && gatt != null && dataChar != null) {
            // If a write is still in flight, the stop goes out from onCharacteristicWrite -> runNext().
            write(dataChar, Kwp.segment(Kwp.stopCommunication()), true); // leave the VU in a clean state
            closeFlow();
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
        if (powerRx != null) { try { unregisterReceiver(powerRx); } catch (RuntimeException ignored) { } powerRx = null; }
        closeGatt();
        super.onDestroy();
    }
}
