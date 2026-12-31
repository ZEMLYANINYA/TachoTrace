package org.tacholab.app;

import android.Manifest;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.view.Window;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import org.json.JSONTokener;

import java.io.OutputStream;
import java.nio.charset.StandardCharsets;

/** Offline DDD shell. Exact native commands for GPS, CSV, optional OCR and BLE.
 * No general-purpose JavascriptInterface, network or broad storage permissions. */
public class MainActivity extends Activity {
    private static final String BUNDLE = "file:///android_asset/bundle.html";
    private static final int PICK = 100, EXPORT = 101, GPS_PERMISSION = 102;
    private static final int MAX_CSV_BYTES = 16 * 1024 * 1024;
    private static final long GPS_TIMEOUT_MS = 25000;
    private WebView web;
    private ValueCallback<Uri[]> pending;
    private byte[] exportBytes;
    private boolean exportBusy, locationBusy;
    private LocationManager manager;
    private LocationListener listener;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private final Runnable timeout = () -> finishLocation("gpsFailed", null);

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        requestWindowFeature(Window.FEATURE_NO_TITLE);
        web = new WebView(this);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setBlockNetworkLoads(true);
        s.setAllowFileAccess(false);
        s.setAllowFileAccessFromFileURLs(false);
        s.setAllowUniversalAccessFromFileURLs(false);
        s.setGeolocationEnabled(false); // native GPS only, with an explicit user action
        s.setSaveFormData(false);
        web.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> cb, FileChooserParams params) {
                cancelPending();
                if (!trustedPage()) return false;
                pending = cb;
                try { startActivityForResult(params.createIntent(), PICK); return true; }
                catch (ActivityNotFoundException e) { pending = null; return false; }
            }
        });
        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, String url) {
                if (trustedPage()) {
                    if ("tachotrace://fuel-location".equals(url)) requestLocation();
                    else if ("tachotrace://fuel-export".equals(url)) requestExport(false);
                    else if ("tachotrace://receipt-camera".equals(url)) onReceiptCommand(true);
                    else if ("tachotrace://receipt-gallery".equals(url)) onReceiptCommand(false);
                    else if ("tachotrace://ddd-bluetooth".equals(url)) onBluetoothCommand(false);
                    else if ("tachotrace://ddd-ble-retry".equals(url)) onBluetoothCommand(true);
                    else if ("tachotrace://ddd-ble-save".equals(url)) onBluetoothSavePending();
                    else if ("tachotrace://ddd-recovery-export".equals(url)) requestExport(true);
                    else if ("tachotrace://ddd-archive".equals(url)) onBluetoothArchive();
                }
                return true; // never navigate to any external content
            }
            @Override public void onPageFinished(WebView view, String url) {
                if (trustedPage()) onReceiptPageReady();
            }
        });
        setContentView(web);
        web.loadUrl(BUNDLE);
    }

    protected final boolean trustedPage() {
        if (web == null) return false;
        String u = web.getUrl();
        return BUNDLE.equals(u) || (u != null && u.startsWith(BUNDLE + "#"));
    }

    protected final void eval(String js) {
        if (trustedPage()) web.evaluateJavascript(js, null);
    }

    protected final boolean evalWithResult(String js, ValueCallback<String> result) {
        if (!trustedPage()) return false;
        web.evaluateJavascript(js,result);
        return true;
    }

    protected void onBluetoothCommand(boolean retry) {}
    protected void onBluetoothSavePending() {}
    protected void onBluetoothArchive() {}
    // Optional bundled OCR build overrides these narrow hooks; manual APK has no photo buttons.
    protected void onReceiptPageReady() {}
    protected void onReceiptCommand(boolean camera) {}

    private void cancelPending() {
        if (pending != null) { pending.onReceiveValue(null); pending = null; }
    }

    private boolean recoveryExport;
    private String exportObject(){return recoveryExport?"window.FleetRecovery":"window.FleetFuel";}
    private String exportMethod(String suffix){return exportObject()+"&&"+exportObject()+"."+"export"+suffix;}
    private void requestExport(boolean recovery) {
        if (exportBusy) {
            if(recovery!=recoveryExport)eval((recovery?"window.FleetRecovery":"window.FleetFuel")+".exportResult('exportFailed')");
            return;
        }
        exportBusy = true; recoveryExport=recovery;
        web.evaluateJavascript(exportMethod("Length")+"()", value -> {
            try {
                int length = Integer.parseInt(value);
                if (length <= 0 || length > (recoveryExport?16777216:MAX_CSV_BYTES)) throw new IllegalArgumentException();
                readExportChunk(new StringBuilder(length), length);
            } catch (Exception e) { finishExport("exportFailed"); }
        });
    }

    // Chromium/Android IPC has size limits: fetch the fixed snapshot in small chunks.
    private void readExportChunk(StringBuilder buffer, int length) {
        if (!exportBusy || !trustedPage()) { finishExport("exportFailed"); return; }
        if (buffer.length() == length) {
            try {
                byte[] bytes = buffer.toString().getBytes(StandardCharsets.UTF_8);
                if (bytes.length == 0 || bytes.length > (recoveryExport?16777216:MAX_CSV_BYTES)) throw new IllegalArgumentException();
                exportBytes = bytes;
                Intent i = new Intent(Intent.ACTION_CREATE_DOCUMENT);
                i.addCategory(Intent.CATEGORY_OPENABLE);
                i.setType(recoveryExport?"application/json":"text/csv");
                i.putExtra(Intent.EXTRA_TITLE, recoveryExport?"tachotrace-ledger-recovery.json":"tachotrace-fuel.csv");
                startActivityForResult(i, EXPORT);
            } catch (Exception e) { finishExport("exportFailed"); }
            return;
        }
        final int start = buffer.length(), end = Math.min(start + 16384, length);
        web.evaluateJavascript(exportMethod("Chunk")+"(" + start + "," + end + ")", value -> {
            if (!exportBusy) return;
            try {
                Object decoded = new JSONTokener(value).nextValue();
                if (!(decoded instanceof String) || ((String) decoded).length() != end-start) throw new IllegalArgumentException();
                buffer.append((String) decoded);
                readExportChunk(buffer, length);
            } catch (Exception e) { finishExport("exportFailed"); }
        });
    }

    private void finishExport(String status) {
        exportBusy = false; exportBytes = null;
        eval(exportMethod("Result")+"('" + status + "')");
    }

    private void requestLocation() {
        if (locationBusy) return;
        locationBusy = true;
        if (checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) != PackageManager.PERMISSION_GRANTED) {
            // Android 12+ requests both permissions together; approximate-only is not used as a precise GPS fix.
            requestPermissions(new String[]{Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION}, GPS_PERMISSION);
        } else startLocation();
    }

    @Override public void onRequestPermissionsResult(int code, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(code, permissions, results);
        if (code != GPS_PERMISSION || !locationBusy) return;
        if (checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED) startLocation();
        else finishLocation("gpsDenied", null);
    }

    private void startLocation() {
        try {
            manager = (LocationManager) getSystemService(Context.LOCATION_SERVICE);
            if (manager == null || !manager.isProviderEnabled(LocationManager.GPS_PROVIDER)) {
                finishLocation("gpsDisabled", null); return;
            }
            final long started = SystemClock.elapsedRealtimeNanos();
            listener = new LocationListener() {
                @Override public void onLocationChanged(Location location) {
                    if (!locationBusy || location == null || !location.hasAccuracy()) return;
                    // Do not accept cached coordinates from before the button press.
                    if (location.getElapsedRealtimeNanos() < started || location.getAccuracy() < 0 ||
                            (Double.isNaN(location.getLatitude()) || Double.isInfinite(location.getLatitude())) || (Double.isNaN(location.getLongitude()) || Double.isInfinite(location.getLongitude())) ||
                            (Float.isNaN(location.getAccuracy()) || Float.isInfinite(location.getAccuracy())) || location.getTime() <= 0) return;
                    finishLocation("gpsSaved", location);
                }
                @Override public void onProviderDisabled(String provider) { finishLocation("gpsDisabled", null); }
                @Override public void onProviderEnabled(String provider) {}
                @Override public void onStatusChanged(String provider, int status, Bundle extras) {}
            };
            handler.postDelayed(timeout, GPS_TIMEOUT_MS);
            manager.requestLocationUpdates(LocationManager.GPS_PROVIDER, 0L, 0f, listener, Looper.getMainLooper());
        } catch (SecurityException e) { finishLocation("gpsDenied", null); }
          catch (RuntimeException e) { finishLocation("gpsFailed", null); }
    }

    private void finishLocation(String status, Location l) {
        handler.removeCallbacks(timeout);
        if (listener != null && manager != null) {
            try { manager.removeUpdates(listener); } catch (RuntimeException ignored) {}
        }
        listener = null; manager = null; locationBusy = false;
        if (l == null) eval("window.FleetFuel&&window.FleetFuel.locationResult('" + status + "')");
        else eval("window.FleetFuel&&window.FleetFuel.locationResult('gpsSaved'," + l.getLatitude() + "," +
                l.getLongitude() + "," + l.getAccuracy() + "," + l.getTime() + ")");
    }

    @Override protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        if (request == PICK && pending != null) {
            pending.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(result, data));
            pending = null;
        } else if (request == EXPORT && exportBusy) {
            if (result != RESULT_OK || data == null || data.getData() == null) { finishExport("exportCancelled"); return; }
            Uri uri = data.getData();
            final byte[] bytes = exportBytes;
            if (bytes == null || !"content".equals(uri.getScheme())) { finishExport("exportFailed"); return; }
            // Content providers can be slow; never write on the UI thread.
            new Thread(() -> {
                boolean ok = false;
                try (OutputStream out = getContentResolver().openOutputStream(uri, "wt")) {
                    if (out != null) { out.write(bytes); out.flush(); ok = true; }
                } catch (Exception ignored) { ok = false; }
                final boolean saved = ok;
                runOnUiThread(() -> finishExport(saved ? "exportSaved" : "exportFailed"));
            }, "fuel-csv-export").start();
        }
    }

    @Override protected void onStop() {
        // Permission dialog may stop the activity; do not cancel permission prompts, only active GPS listening.
        if (listener != null) finishLocation("gpsCancelled", null);
        super.onStop();
    }

    @Override protected void onDestroy() {
        cancelPending();
        if (locationBusy) finishLocation("gpsCancelled", null);
        exportBusy = false; exportBytes = null;
        if (web != null) { web.destroy(); web = null; }
        super.onDestroy();
    }
}
