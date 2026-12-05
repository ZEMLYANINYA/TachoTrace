package org.tacholab.app;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.view.Window;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

/** Thin shell: all logic lives in assets/bundle.html. No JS bridge, no network. */
public class MainActivity extends Activity {
    static final int PICK = 100;
    ValueCallback<Uri[]> pending;
    WebView web;
    boolean pageReady;

    @Override
    protected void onCreate(Bundle state) {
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
        s.setGeolocationEnabled(false);
        s.setSaveFormData(false);
        web.setWebChromeClient(new PickerChrome(this));
        web.setWebViewClient(new NavClient(this));
        setContentView(web);
        web.loadUrl("file:///android_asset/bundle.html");
    }

    /** Always resolve the previous callback, otherwise the WebView file input stays blocked. */
    void cancelPending() {
        if (pending != null) {
            pending.onReceiveValue(null);
            pending = null;
        }
    }

    boolean openChooser(ValueCallback<Uri[]> cb, WebChromeClient.FileChooserParams params) {
        cancelPending();
        pending = cb;
        try {
            startActivityForResult(params.createIntent(), PICK);
            return true;
        } catch (ActivityNotFoundException e) {
            pending = null;
            return false; // WebView resolves the callback itself when we return false
        }
    }

    @Override
    protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        if (request == PICK && pending != null) {
            pending.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(result, data));
            pending = null;
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        importPending();
    }

    /**
     * Hands a card downloaded over Bluetooth to the page. Only a sanitized file name and base64
     * (alphabet [A-Za-z0-9+/=]) are put into the script, so nothing can break out of the string literal.
     */
    void importPending() {
        if (!pageReady || web == null) return;
        android.content.SharedPreferences p = getSharedPreferences(DownloadActivity.PREFS, MODE_PRIVATE);
        String path = p.getString(DownloadActivity.PENDING_IMPORT, null);
        if (path == null) return;
        p.edit().remove(DownloadActivity.PENDING_IMPORT).apply();
        java.io.File f = new java.io.File(path);
        if (!f.isFile() || f.length() == 0 || f.length() > 1048576) return;
        byte[] b = new byte[(int) f.length()];
        try {
            java.io.DataInputStream in = new java.io.DataInputStream(new java.io.FileInputStream(f));
            try { in.readFully(b); } finally { in.close(); }
        } catch (java.io.IOException e) { return; }
        String name = f.getName().replaceAll("[^A-Za-z0-9_.-]", "_");
        String b64 = android.util.Base64.encodeToString(b, android.util.Base64.NO_WRAP);
        // third argument: download moment (ms) = when DownloadActivity wrote the file; a plain number, safe to inline
        web.evaluateJavascript("window.tacholabImport&&window.tacholabImport('" + name + "','" + b64 + "'," + f.lastModified() + ")", null);
    }

    @Override
    protected void onDestroy() {
        cancelPending();
        super.onDestroy();
    }
}

class PickerChrome extends WebChromeClient {
    private final MainActivity activity;
    PickerChrome(MainActivity a) { activity = a; }

    @Override
    public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> cb, FileChooserParams params) {
        return activity.openChooser(cb, params);
    }
}

/** Blocks every navigation; only the internal Bluetooth route opens a native screen. */
class NavClient extends WebViewClient {
    private final MainActivity activity;
    NavClient(MainActivity a) { activity = a; }

    @Override
    public boolean shouldOverrideUrlLoading(WebView view, String url) {
        if ("tacholab://bluetooth".equals(url)) {
            activity.startActivity(new Intent(activity, BleActivity.class));
        }
        return true;
    }

    @Override
    public void onPageFinished(WebView view, String url) {
        activity.pageReady = true;
        activity.importPending();
    }
}
