package io.github.zeffuro.lasttable.prototype;

import android.app.Activity;
import android.content.pm.ApplicationInfo;
import android.graphics.Color;
import android.graphics.Insets;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.WindowInsets;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;

import androidx.webkit.WebViewAssetLoader;
import androidx.webkit.WebViewFeature;

import java.io.File;

public final class MainActivity extends Activity {
    private static final String GAME_PATH = "/assets/game/";
    private static final String GAME_ORIGIN = "https://" + WebViewAssetLoader.DEFAULT_DOMAIN;
    private static final String GAME_URL = GAME_ORIGIN + GAME_PATH + "index.html";

    private FrameLayout content;
    private WebView webView;
    private AndroidSaves saves;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        content = new FrameLayout(this);
        content.setBackgroundColor(Color.BLACK);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            getWindow().setDecorFitsSystemWindows(false);
            content.setOnApplyWindowInsetsListener((view, insets) -> {
                Insets safe = insets.getInsets(WindowInsets.Type.systemBars()
                    | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
                view.setPadding(safe.left, safe.top, safe.right, safe.bottom);
                return WindowInsets.CONSUMED;
            });
        }

        webView = new WebView(this);
        webView.setBackgroundColor(Color.BLACK);
        WebView.setWebContentsDebuggingEnabled(
            (getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0);

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);

        WebViewAssetLoader assetLoader = new WebViewAssetLoader.Builder()
            .addPathHandler(GAME_PATH, new WebViewAssetLoader.AssetsPathHandler(this))
            .build();
        webView.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                if (isGameUri(request.getUrl())) {
                    WebResourceResponse response = assetLoader.shouldInterceptRequest(request.getUrl());
                    if (response != null) {
                        return response;
                    }
                }
                return new WebResourceResponse("text/plain", "UTF-8", 404, "Not Found", null, null);
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return !isGameUri(request.getUrl());
            }

            @Override
            @SuppressWarnings("deprecation")
            public boolean shouldOverrideUrlLoading(WebView view, String url) {
                return !isGameUri(Uri.parse(url));
            }
        });

        content.addView(webView, new FrameLayout.LayoutParams(
            FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        setContentView(content);
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            webView.loadDataWithBaseURL(null, """
                <!doctype html><html lang="en"><meta name="viewport" content="width=device-width, initial-scale=1">
                <title>The Last Table</title><body style="background:#171412;color:#fff;font:1rem sans-serif;padding:1rem">
                <h1>The Last Table</h1><p>Update Android System WebView to play with reliable saves.</p></body></html>
                """, "text/html", "UTF-8", null);
            return;
        }
        saves = new AndroidSaves(new File(getFilesDir(), "zerith-saves"), GAME_ORIGIN, GAME_URL);
        saves.attach(webView);
        webView.loadUrl(GAME_URL);
    }

    private static boolean isGameUri(Uri uri) {
        String path = uri.getEncodedPath();
        return "https".equals(uri.getScheme())
            && WebViewAssetLoader.DEFAULT_DOMAIN.equals(uri.getEncodedAuthority())
            && path != null && path.startsWith(GAME_PATH);
    }

    @Override
    protected void onResume() {
        super.onResume();
        webView.onResume();
        webView.resumeTimers();
    }

    @Override
    protected void onPause() {
        webView.onPause();
        webView.pauseTimers();
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        if (saves != null) {
            saves.detach(webView);
        }
        content.removeView(webView);
        webView.destroy();
        super.onDestroy();
    }
}
