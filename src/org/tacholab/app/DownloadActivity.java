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
import android.widget.CheckBox;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import java.io.File;
import java.io.FileOutputStream;
import java.io.OutputStream;
import java.text.SimpleDateFormat;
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
    /** TT-R2-005: explicit lab switch, default off. The profile is never derived from the device name. */
    static final String PREF_SE5000_LAB = "se5000_lab";
    static final long SETUP_TIMEOUT = 25000, CARD_READ_TIMEOUT = 90000, STEP_TIMEOUT = 20000;
    /** Reference app paces one block per ~270 ms; a faster phone made the SE5000 stall mid-transfer. */
    static final long ACK_PERIOD_MS = 265, ACK_MIN_DELAY_MS = 40, STALL_RETRY_MS = 3000,
            SETTLE_AFTER_CONNECT_MS = 8000, WRITE_RESPONSE_TIMEOUT_MS = WriteTracker.WRITE_RESPONSE_TIMEOUT_MS;
    static final int MAX_RECONNECTS = 2;
    /** CORTE transport spec 4.6.2: after our credit write the VU answers with its credits for us. */
    static final long CREDIT_HANDSHAKE_MS = 2500;
    /** Standard mode is strict (CORTE 4.3): no credit indication = failed handshake, never an automatic "legacy" without gating. */
    FlowControl flow = new FlowControl();
    boolean handshakeTimerStarted, handshakePending, flowClosing, creditCccdPending;
    /** ATT MTU; 23 until onMtuChanged says otherwise. Every outgoing request (max 17 B) fits even the default (TT-AUD-013). */
    int mtu = 23;
    /** TT-AUD-007: delayed tasks of a GATT session die with the session. */
    final SessionGuard guard = new SessionGuard();
    /** TT-R2-002: the ONE GATT write in flight (epoch, characteristic, CardDownload request id). */
    final WriteTracker writes = new WriteTracker();
    /** TT-R2-005: transport policy of this download, fixed at its start and written to the trace. */
    TransportPolicy policy = TransportPolicy.STRICT;
    /** TT-AUD-015: best-effort teardown when the screen goes away mid-session is bounded by this. */
    static final long TEARDOWN_MS = 700;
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
    /** Queued GATT writes. FIFO writes are gated by the VU's credits (spec flow control); control writes are not (TT-AUD-006). */
    final OpQueue ops = new OpQueue();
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
    CheckBox labBox;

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
                writes.markAmbiguous();                          // the write may or may not have reached the VU: no late callback is trusted, nothing is written on this GATT any more (TT-R2-002)
                linkProblem = true;
                if (cd != null) cd.transportError(why); else failed(why, false);
                return;
            }
            if (cd != null) {                                   // absolute deadlines: VU chatter does not extend them (TT-AUD-009)
                cd.tick();
                if (cd.ended()) { ui.postDelayed(this, 500); return; }
            }
            // Retry only when the request really went out (nothing queued or in flight).
            if (cd != null && cd.state() == CardDownload.State.TRANSFER && cd.blocks() > 0
                    && silence > STALL_RETRY_MS && !opBusy && ops.isEmpty() && SystemClock.uptimeMillis() >= lastAckAt && cd.retryStall()) {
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
        labBox = new CheckBox(this);
        labBox.setText("Лаб-режим SE5000 (эксперимент): добавочные кредиты при обрывах блока. Только для Stoneridge SE5000; по умолчанию выключен (строгий транспорт по CORTE)");
        labBox.setTextSize(13);
        labBox.setChecked(getSharedPreferences(PREFS, MODE_PRIVATE).getBoolean(PREF_SE5000_LAB, false));
        root.addView(labBox);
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
        ui.removeCallbacks(restart);                            // a pending auto-restart must not start a second session
        diag.setLength(0); diagT0 = 0;
        trace("SESSION app=0.5 ble=0.4.8 api=" + android.os.Build.VERSION.SDK_INT + " model=" + android.os.Build.MODEL);
        boolean lab = labBox != null && labBox.isChecked();
        getSharedPreferences(PREFS, MODE_PRIVATE).edit().putBoolean(PREF_SE5000_LAB, lab).apply();
        policy = TransportPolicy.of(lab);
        trace("POLICY " + policy.describe() + " reason=" + (lab ? "explicit-user-switch" : "default"));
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
        writes.reset();
        flow = new FlowControl(); handshakeTimerStarted = false; handshakePending = false; flowClosing = false; creditCccdPending = false; mtu = 23;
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
                if (st == 0 && mtu >= 23) DownloadActivity.this.mtu = mtu;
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
                if (dataChar == null || creditChar == null) {
                    failed("сервис выкачки Smart Tacho V2 не найден — это не тахограф второй версии (Smart 2) или Bluetooth ITS отключён", false); return;
                }
                BluetoothGattDescriptor cccd = dataChar.getDescriptor(CCCD), cccdCredits = creditChar.getDescriptor(CCCD);
                trace("PROPS fifo=0x" + Integer.toHexString(dataChar.getProperties()) + " credits=0x" + Integer.toHexString(creditChar.getProperties())
                        + " cccd fifo=" + (cccd != null) + " credits=" + (cccdCredits != null));
                if (cccd == null || cccdCredits == null) {
                    // CORTE 4.1: indications on BOTH characteristics; without them there is no credit exchange (TT-AUD-004).
                    failed("у ВУ нет CCCD на " + (cccd == null ? "FIFO" : "Credits") + ": кредитный обмен по спецификации CORTE невозможен", false); return;
                }
                add("Сервис выкачки найден, включаю indications…");
                boolean ok;
                try {
                    // Same link pace as the reference session (30 ms interval instead of ~17.5 ms).
                    if (g.requestConnectionPriority(BluetoothGatt.CONNECTION_PRIORITY_BALANCED)) add("Режим соединения: balanced");
                    // Every step must succeed before the handshake: local subscription of both, then the FIFO CCCD write
                    // here and the Credits CCCD write after it (onDescriptorWrite).
                    ok = g.setCharacteristicNotification(dataChar, true) && g.setCharacteristicNotification(creditChar, true);
                    if (ok) {
                        cccd.setValue(BluetoothGattDescriptor.ENABLE_INDICATION_VALUE);
                        ok = g.writeDescriptor(cccd);
                    }
                } catch (SecurityException e) { ok = false; }
                if (!ok) failed("не удалось включить indications на FIFO и Credits (обе подписки обязательны, CORTE 4.1)", false);
                else { creditCccdPending = true; opBusy = true; writeIssuedAt = SystemClock.elapsedRealtime(); } // completes in onDescriptorWrite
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
                    failed("не удалось включить indications на Credits (CORTE 4.1): без них handshake кредитов невозможен", false); return;
                }
                // The SE5000 renegotiates connection parameters ~6 s after connect; an ack sent during that
                // was lost in the field test. The reference app starts the download after ~8 s.
                long wait = Math.max(0, connectedAt + SETTLE_AFTER_CONNECT_MS - SystemClock.elapsedRealtime());
                add("Indications включены. Ожидание стабилизации соединения " + ((wait + 999) / 1000) + " с…");
                setStatus("Ожидание стабилизации соединения…");
                ui.postDelayed(guard.wrap(new Runnable() { @Override public void run() {
                    if (g != gatt || cd != null) return;
                    touch();
                    add("Старт сессии Appendix 7.");
                    trace("KWP start");
                    lastRxAt = SystemClock.elapsedRealtime();
                    cd = new CardDownload(DownloadActivity.this, 1, CardDownload.SYSTEM_CLOCK, policy);
                    cd.start();
                }}), wait);
            }});
        }

        @Override public void onCharacteristicWrite(final BluetoothGatt g, BluetoothGattCharacteristic c, final int st) {
            final UUID written = c.getUuid();
            final boolean fifoWritten = DATA.equals(written), creditWritten = CREDIT.equals(written);
            ui.post(new Runnable() { @Override public void run() {
                if (g != gatt) return;
                touch();
                if (!fifoWritten && !creditWritten) { trace("WR callback ignored: foreign characteristic"); return; }
                // TT-R2-002: Android's callback carries no request id. It is matched to the ONE operation in flight (epoch +
                // characteristic); a stale, duplicate or post-timeout callback changes no timer, frees no slot, starts no write.
                WriteTracker.Kind k = writes.complete(guard.epoch(), fifoWritten);
                if (k != WriteTracker.Kind.MATCH) {
                    trace("WR callback ignored: " + k + " st=" + st + " char=" + (fifoWritten ? "fifo" : "credits"));
                    if (k == WriteTracker.Kind.WRONG_CHARACTERISTIC) {   // the correlation itself is lost: this GATT is not reused
                        writes.markAmbiguous();
                        linkProblem = true;
                        String why = "неоднозначное подтверждение записи (не та характеристика)";
                        if (cd != null) cd.transportError(why); else failed(why, false);
                    }
                    return;
                }
                opBusy = false;
                final int rid = writes.reqId();
                trace("WR done op#" + writes.opId() + " req=" + rid + " st=" + st + " dt=" + (SystemClock.elapsedRealtime() - writeIssuedAt) + "ms q=" + ops.size());
                if (st != 0) {
                    add("запись отклонена: " + BleActivity.statusHint(st));
                    if (cd != null) cd.transportError("запись отклонена: " + BleActivity.statusHint(st));
                    return;
                }
                // The credit handshake window and the KWP answer deadline start when Android confirmed the write, not when it was
                // queued: an early credit indication has already been handled (flow is SPEC) and the timer becomes a no-op.
                // The confirmation updates only the request it was issued for (a stale id is ignored by CardDownload).
                if (creditWritten && handshakePending) { handshakePending = false; startHandshakeWindow(); }
                else if (fifoWritten && cd != null) cd.onRequestWritten(rid);
                runNext();
            }});
        }

        @Override
        @SuppressWarnings("deprecation")
        public void onCharacteristicChanged(final BluetoothGatt g, final BluetoothGattCharacteristic c) {
            if (CREDIT.equals(c.getUuid())) {
                final byte[] raw = c.getValue();
                final byte[] cr = raw == null ? new byte[0] : raw.clone();     // copy on the binder thread
                ui.post(new Runnable() { @Override public void run() { if (g == gatt) onVuCredits(cr); } });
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
    void enqueue(OpQueue.Op op) { ops.add(op); runNext(); }

    void runNext() {
        if (opBusy || gatt == null || writes.ambiguous()) return;   // after an ATT timeout nothing is written on this GATT (TT-R2-002)
        OpQueue.Op op = ops.next(flow);                    // FIFO write only with a credit; a control write may pass a waiting one
        if (op == null) return;
        opBusy = true;
        writeIssuedAt = SystemClock.elapsedRealtime();
        opSeq++;
        writes.begin(guard.epoch(), opSeq, op.fifo, op.reqId, writeIssuedAt);
        op.run.run();
    }

    @SuppressWarnings("deprecation")
    void write(final BluetoothGattCharacteristic c, final byte[] value, final int reqId) {
        boolean fifo = c != null && DATA.equals(c.getUuid());
        if (fifo && !Kwp.fitsMtu(value, mtu)) {
            trace("TX refused: " + value.length + " B do not fit MTU " + mtu);
            if (cd != null) cd.transportError("запрос не помещается в MTU " + mtu);
            return;
        }
        enqueue(new OpQueue.Op(new Runnable() { @Override public void run() {
            boolean ok;
            try {
                c.setWriteType(BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT);
                c.setValue(value);
                ok = gatt != null && gatt.writeCharacteristic(c);
            } catch (SecurityException e) { ok = false; }
            if (!ok) {
                opBusy = false;
                writes.cancel();
                add("стек не принял запись");
                trace("WR rejected by stack op#" + opSeq);
                linkProblem = true;
                if (cd != null) cd.transportError("стек Bluetooth не принял запись");
            } else {
                trace("WR issued op#" + opSeq + " len=" + value.length + " tx=" + flow.txCredits());   // accepted by the Android API, not yet confirmed
            }
        }}, fifo, reqId));
    }

    // ---------------- CardDownload.Link ----------------

    @Override public void send(final byte[] segment) {
        final int rid = cd == null ? 0 : cd.requestId();         // TT-R2-002: the write carries the id of the request it serves
        // TT-AUD-018: the ACK segment is 11 bytes; the former "length == 10" never matched, so the pacing below never ran.
        if (Kwp.ackCounter(segment) < 0) { trace("TX " + describeRequest(segment) + " req=" + rid); write(dataChar, segment, rid); return; }
        long now = SystemClock.uptimeMillis();
        long at = Math.max(now + ACK_MIN_DELAY_MS, lastAckAt + ACK_PERIOD_MS);
        lastAckAt = at;
        trace("TX " + describeRequest(segment) + " req=" + rid + " delay=" + (at - now) + "ms");
        ui.postAtTime(guard.wrap(new Runnable() { @Override public void run() {
            // never after Stop/failure, into a newer session, or once another request replaced this one (TT-R2-002)
            if (cd != null && !cd.ended() && gatt != null && cd.requestId() == rid) write(dataChar, segment, rid);
            else trace("ACK req=" + rid + " dropped: superseded or session over");
        }}), at);
    }

    @Override public void credit(int n) {
        trace("CREDIT " + n);
        if (!handshakeTimerStarted) { handshakeTimerStarted = true; handshakePending = true; }   // first credit = the handshake write
        write(creditChar, new byte[]{(byte) Math.min(n, CardDownload.CREDIT_MAX)}, 0);
    }

    /**
     * CORTE 4.3: "credits must have been received before sending data on the FIFO". After our confirmed credit write the VU has
     * CREDIT_HANDSHAKE_MS to answer with its credits. No answer = no channel: the session fails (TT-AUD-001), it does not
     * fall back to writing without credits. A credit indication that arrived before the write callback already moved flow to SPEC.
     */
    void startHandshakeWindow() {
        trace("HANDSHAKE window " + CREDIT_HANDSHAKE_MS + "ms");
        ui.postDelayed(guard.wrap(new Runnable() { @Override public void run() {
            if (gatt == null || flow.mode() != FlowControl.Mode.HANDSHAKE) return;
            if (flow.handshakeTimeout()) {                       // lab mode only
                add("ВУ не прислал кредиты — лабораторный режим LEGACY (без ограничения записи)");
                trace("FLOW legacy (lab, no credit indication)");
                runNext();
                return;
            }
            String why = "ВУ не выдал кредиты за " + CREDIT_HANDSHAKE_MS / 1000.0 + " с после записи наших: канал по спецификации CORTE не установлен";
            trace("FLOW handshake failed: no credit indication");
            linkProblem = true;
            if (cd != null) cd.transportError(why); else failed(why, false);
        }}), CREDIT_HANDSHAKE_MS);
    }

    /**
     * Credit indication from the VU: how many FIFO packets we may write (spec 4.2.3). INTEGER (0..255) = exactly one byte
     * (TT-R2-004): anything else is malformed and changes nothing. A grant of 0 adds nothing and does not open the channel.
     */
    void onVuCredits(byte[] payload) {
        boolean first = flow.mode() != FlowControl.Mode.SPEC;
        FlowControl.Outcome o = flow.onCreditPayload(payload);
        if (o == FlowControl.Outcome.MALFORMED) { trace("CREDIT_RX malformed payload len=" + (payload == null ? -1 : payload.length) + " ignored, balance unchanged"); return; }
        trace("CREDIT_RX " + (payload.length == 1 ? (payload[0] & 0xFF) : -1) + " tx=" + flow.txCredits() + " mode=" + flow.mode() + " zeroGrants=" + flow.zeroGrants());
        if (o == FlowControl.Outcome.REFUSED) {
            // our own close echoed back / a late credit after a dead handshake: nothing to report
            if (flowClosing || cd == null || cd.ended() || flow.mode() != FlowControl.Mode.CLOSED) return;
            linkProblem = true;
            cd.transportError("ВУ закрыл канал передачи (кредиты 0xFF)");
            return;
        }
        if (flow.mode() == FlowControl.Mode.SPEC && first) add("Канал по спецификации CORTE: ВУ выдал " + flow.txCredits() + " кредитов на запись");
        else if (flow.mode() == FlowControl.Mode.HANDSHAKE) add("ВУ выдал 0 кредитов: жду положительный баланс в окне рукопожатия");
        runNext();
    }

    /** Spec 4.6.2: terminate the flow-control connection with credits = -1 (0xFF). */
    @SuppressWarnings("deprecation")
    void closeFlow() {
        if (flowClosing || gatt == null || creditChar == null) return;
        flowClosing = true;
        trace("FLOW close (credits 0xFF)");
        enqueue(new OpQueue.Op(new Runnable() { @Override public void run() {
            int dropped = ops.dropFifo();                    // the flow connection goes down: waiting FIFO writes can never be sent
            if (dropped > 0) trace("FLOW close: dropped " + dropped + " queued FIFO write(s)");
            boolean ok;
            try {
                creditChar.setWriteType(BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT);
                creditChar.setValue(new byte[]{(byte) CardDownload.CREDIT_DISCONNECT});
                ok = gatt != null && gatt.writeCharacteristic(creditChar);
            } catch (SecurityException e) { ok = false; }
            if (!ok) { opBusy = false; writes.cancel(); }
        }}, false));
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
        int ctr = Kwp.ackCounter(seg);
        if (ctr >= 0) return "sid=83 ack=" + ctr;
        int sid = Kwp.requestSid(seg);
        return sid < 0 ? "sid=??" : String.format(Locale.ROOT, "sid=%02X", sid);
    }

    @Override public void progress(String s) { setStatus(s); add(s); }

    @Override public void finished(byte[] ddd) {
        result = ddd;
        try {
            File dir = new File(getFilesDir(), "downloads");
            if (!dir.isDirectory() && !dir.mkdirs()) throw new java.io.IOException("нет папки");
            saved = File.createTempFile("card_" + new SimpleDateFormat("yyyyMMdd_HHmm", Locale.ROOT).format(new Date()) + "_", ".ddd", dir);
            FileOutputStream o = new FileOutputStream(saved);
            try { o.write(ddd); } finally { o.close(); }
        } catch (Exception e) {
            saved = null;
            add("не удалось сохранить во внутреннюю память: " + e.getMessage());
        }
        add(Ddd.describe(ddd));                                 // structure only: signatures are NOT verified (TT-AUD-012)
        add("Статус файла: " + cd.status().summary());          // TT-R2-006: five separate claims, none of them "complete" or "authentic"
        if (!cd.closeConfirmed()) add("Передача завершена штатно, структура файла в порядке; ВУ не подтвердил закрытие сеанса — файл сохранён с этим предупреждением");
        add("Готово: " + cd.blocks() + " блоков, " + ddd.length + " байт, " + Ddd.blockCount(ddd) + " разделов. Ожиданий ВУ: " + cd.pendingResponses()
                + ", повторов: " + cd.retries() + ", переподключений: " + reconnects);
        trace("DONE blocks=" + cd.blocks() + " bytes=" + ddd.length + " retries=" + cd.retries() + " reconnects=" + reconnects
                + " closeConfirmed=" + cd.closeConfirmed() + " status[" + cd.status().summary() + "] policy=" + policy.describe());
        setStatus("Карта скачана: " + (ddd.length / 1024) + " КБ.\nКонец передачи получен, структура файла проверена. Полнота набора данных не доказана, подписи не проверены."
                + (cd.closeConfirmed() ? "" : "\nВУ не подтвердил закрытие сеанса.")
                + "\nОткрой в TachoTrace Fleet для анализа или сохрани файл DDD.");
        startBtn.setText("Скачать ещё раз");
        startBtn.setEnabled(true); cancelBtn.setEnabled(false);
        openBtn.setEnabled(saved != null); saveBtn.setEnabled(true);
        closeFlow();                                            // spec: credits 0xFF ends the flow-control connection
        ui.postDelayed(guard.wrap(new Runnable() { @Override public void run() { closeGatt(); } }), 800);
    }

    @Override public void failed(String reason, boolean sendStop) {
        add("ОШИБКА: " + reason);
        trace("FAIL " + reason + (cd != null ? " blocks=" + cd.blocks() + " retries=" + cd.retries() : "") + " link=" + linkProblem);
        if (linkProblem && !userCancelled && reconnects < MAX_RECONNECTS) {
            // VU Bluetooth hang / dropped link: reconnect and start over from block 1 (partial data is discarded).
            reconnects++;
            ops.clear();
            boolean writeHung = opBusy;
            // StopCommunication is a FIFO packet: it needs a credit like any other (TT-AUD-002); the transport close does not.
            if (sendStop && gatt != null && dataChar != null && !writeHung && canQueueStop()) write(dataChar, Kwp.segment(Kwp.stopCommunication()), 0);
            if (!writeHung) closeFlow();
            add("Переподключение " + reconnects + "/" + MAX_RECONNECTS + " через 4 с — выкачка начнётся заново с блока 1");
            setStatus("Связь с ВУ прервалась. Переподключение " + reconnects + "/" + MAX_RECONNECTS + "…");
            trace("RECONNECT " + reconnects + " in 4000ms (writeHung=" + writeHung + ")");
            ui.postDelayed(guard.wrap(new Runnable() { @Override public void run() { closeGatt(); } }), 1500);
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
            // If a write is still in flight, the stop goes out from onCharacteristicWrite -> runNext(). It never overtakes the
            // credit gate; the flow-control close (credits 0xFF) is not held back by it. Bounded: the GATT is closed in 1.5 s.
            boolean stop = canQueueStop();
            if (stop) write(dataChar, Kwp.segment(Kwp.stopCommunication()), 0);
            closeFlow();
            add(stop ? "StopCommunication поставлен в очередь (факт записи — в журнале диагностики: WR issued/done)"
                    : "StopCommunication не отправлен: нет кредитов на запись (канал не установлен)");
            ui.postDelayed(guard.wrap(new Runnable() { @Override public void run() { closeGatt(); } }), 1500);
        } else {
            closeGatt();
        }
    }

    /** A StopCommunication can only ever leave if the credit gate may open: SPEC (credits can arrive) or lab LEGACY. */
    boolean canQueueStop() {
        if (writes.ambiguous()) return false;                   // after an ATT timeout nothing more is written on this GATT
        FlowControl.Mode m = flow.mode();
        return m == FlowControl.Mode.SPEC || m == FlowControl.Mode.LEGACY;
    }

    // ---------------- results ----------------

    void openInApp() {
        if (saved == null) return;
        android.content.SharedPreferences prefs=getSharedPreferences(PREFS,MODE_PRIVATE);
        String previous=prefs.getString(PENDING_IMPORT,null);
        if(previous!=null&&!previous.equals(saved.getAbsolutePath())){
            add("Предыдущий DDD ещё ожидает импорта. Сохрани этот файл вручную, затем восстанови предыдущий.");
            return;
        }
        if(!prefs.edit().putString(PENDING_IMPORT,saved.getAbsolutePath()).commit()){
            add("Не удалось поставить DDD в очередь импорта. Сохрани файл вручную.");return;
        }
        // Fleet launches OcrActivity, not the original bare MainActivity.
        Intent i = getPackageManager().getLaunchIntentForPackage(getPackageName());
        if (i == null) { add("Не удалось открыть приложение; сохрани DDD вручную"); return; }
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
        guard.next();                                           // everything delayed in this session is stale from now on (TT-AUD-007)
        ui.removeCallbacks(watchdog);
        ops.clear();
        opBusy = false;
        if (gatt != null) { BluetoothGatt g = gatt; gatt = null; safeClose(g); }
    }

    static void safeClose(BluetoothGatt g) {
        try { g.disconnect(); g.close(); } catch (SecurityException ignored) { }
    }

    /**
     * TT-AUD-015: the screen goes away while a KWP session is open. One bounded best-effort StopCommunication (only if a credit
     * and the GATT are free right now), then the GATT is closed after TEARDOWN_MS by a handler that does not hold the Activity.
     * A process kill cannot do any of this: the next session starts with its own StopCommunication (STOP0).
     */
    @SuppressWarnings("deprecation")
    private void teardownOnDestroy() {
        final BluetoothGatt g = gatt;
        boolean active = g != null && cd != null && !cd.ended() && cd.state() != CardDownload.State.IDLE;
        if (!active || opBusy || writes.ambiguous() || dataChar == null || !flow.canWrite()) return;
        try {
            dataChar.setWriteType(BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT);
            dataChar.setValue(Kwp.segment(Kwp.stopCommunication()));
            if (!g.writeCharacteristic(dataChar)) return;
        } catch (SecurityException e) { return; }
        gatt = null;                                            // callbacks of this GATT are ignored from now on
        new Handler(Looper.getMainLooper()).postDelayed(new Runnable() { @Override public void run() { safeClose(g); } }, TEARDOWN_MS);
    }

    @Override
    protected void onDestroy() {
        userCancelled = true;                                   // nothing may restart a download once the screen is gone
        ui.removeCallbacksAndMessages(null);                    // restart, delayed closes, ACKs, handshake window, watchdog
        if (powerRx != null) { try { unregisterReceiver(powerRx); } catch (RuntimeException ignored) { } powerRx = null; }
        teardownOnDestroy();
        closeGatt();
        super.onDestroy();
    }
}
