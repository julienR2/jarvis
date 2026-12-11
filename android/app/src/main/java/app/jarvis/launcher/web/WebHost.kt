package app.jarvis.launcher.web

import android.annotation.SuppressLint
import android.app.Activity
import android.content.Context
import android.content.MutableContextWrapper
import android.graphics.Bitmap
import android.graphics.Color
import android.net.Uri
import android.os.Message
import android.os.SystemClock
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.PermissionRequest
import android.webkit.RenderProcessGoneDetail
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import app.jarvis.launcher.BuildConfig
import app.jarvis.launcher.core.Urls
import org.json.JSONArray
import org.json.JSONObject

/**
 * The one WebView on the instance, kept warm for the whole process: the home
 * screen's overlay and the "Jarvis" entry both show this same view, so opening
 * Jarvis is instant and its state (route, drafts, scroll) carries over.
 *
 * It is created on a MutableContextWrapper and re-pointed at whichever activity
 * shows it, so its dialogs (confirm(), select menus) belong to a live window.
 */
@SuppressLint("StaticFieldLeak", "SetJavaScriptEnabled")
object WebHost {
    /** What the activity showing the WebView does for it. */
    interface Host {
        val activity: Activity
        fun requestMic(done: (Boolean) -> Unit)
        fun pickFiles(params: WebChromeClient.FileChooserParams, done: (Array<Uri>?) -> Unit)
        fun openExternal(uri: Uri)
        /** The page's login changed (signed in, out, or renewed). */
        fun onToken(token: String?) {}
    }

    private var view: WebView? = null
    private var wrapper: MutableContextWrapper? = null
    private var host: Host? = null
    private var instance: String? = null

    /** The instance's single-page app has finished loading (routes can switch in place). */
    var shellReady by mutableStateOf(false)
        private set
    /** The last main-frame load failed: Jarvis is unreachable. */
    var loadError by mutableStateOf<String?>(null)
        private set

    val webView: WebView? get() = view

    fun instanceUrl(): String? = instance

    private fun create(context: Context): WebView {
        // Debug builds can be inspected from chrome://inspect.
        if (BuildConfig.DEBUG) WebView.setWebContentsDebuggingEnabled(true)
        val w = MutableContextWrapper(context)
        wrapper = w
        val v = WebView(w)
        v.setBackgroundColor(Color.TRANSPARENT)
        v.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            databaseEnabled = true
            // Dictation starts from the launcher's mic button without a tap in the page.
            mediaPlaybackRequiresUserGesture = false
            setSupportMultipleWindows(true)
            javaScriptCanOpenWindowsAutomatically = true
            allowFileAccess = false
            allowContentAccess = true
            userAgentString = "$userAgentString JarvisLauncher/${BuildConfig.VERSION_NAME}"
        }
        CookieManager.getInstance().setAcceptCookie(true)
        CookieManager.getInstance().setAcceptThirdPartyCookies(v, true)
        v.webViewClient = Client()
        v.webChromeClient = Chrome()
        v.setDownloadListener { url, _, _, _, _ -> host?.openExternal(Uri.parse(url)) }
        return v
    }

    /** The warm WebView, created on first use and loaded with the instance. */
    fun prepare(activity: Activity, instanceUrl: String): WebView {
        val v = view ?: create(activity).also { view = it }
        if (instance != instanceUrl) {
            instance = instanceUrl
            shellReady = false
            v.loadUrl("$instanceUrl/")
        }
        return v
    }

    /**
     * Puts the WebView in [container], taking it from wherever it was.
     * [shown]: whether the page is on screen there (the home screen keeps it
     * hidden behind the grid until Jarvis is opened).
     */
    fun attach(container: FrameLayout, newHost: Host, shown: Boolean = true) {
        val v = view ?: return
        host = newHost
        wrapper?.baseContext = newHost.activity
        if (v.parent !== container) {
            (v.parent as? ViewGroup)?.removeView(v)
            container.addView(v, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT))
        }
        setShown(shown)
    }

    /**
     * On screen or not. Hidden, the view is INVISIBLE, which the page sees as
     * `document.visibilityState === 'hidden'`: it stops drawing and animating,
     * and (inside the launcher only) closes its live streams, whose heartbeat
     * would otherwise keep the radio awake all day (frontend/src/api.ts).
     * Its DOM and state stay, so showing it again is instant.
     */
    fun setShown(shown: Boolean) {
        val v = view ?: return
        v.visibility = if (shown) View.VISIBLE else View.INVISIBLE
        if (shown) v.onResume() else v.onPause()
    }

    private val started = HashSet<Host>()

    /**
     * An activity that can show the page started or stopped. With none
     * started (screen off, another app in front), every JavaScript timer of
     * the page stops too — `pauseTimers` is process-wide, hence the count.
     */
    fun foreground(h: Host, isStarted: Boolean) {
        val before = started.isNotEmpty()
        if (isStarted) started.add(h) else started.remove(h)
        val now = started.isNotEmpty()
        if (before == now) return
        if (now) view?.resumeTimers() else view?.pauseTimers()
    }

    /** [oldHost] is going away: nothing of it is kept. */
    fun release(oldHost: Host) {
        foreground(oldHost, false)
        if (host !== oldHost) return
        host = null
        wrapper?.baseContext = oldHost.activity.applicationContext
    }

    /**
     * Opens [path] (`/c/42`, `/?compose=voice`) of the instance. On the app
     * shell already, the route switches in place — no reload, the page stays
     * warm — the way the app's own links do it: a history entry, then the
     * popstate the router listens to.
     */
    fun go(path: String) {
        val v = view ?: return
        val base = instance ?: return
        val current = v.url
        if (shellReady && current != null && Urls.isAppShell(current, base)) {
            val full = (java.net.URI(base).rawPath ?: "").trimEnd('/') + path
            v.evaluateJavascript(
                """
                (function (p) {
                  var s = history.state || {};
                  var idx = typeof s.idx === 'number' ? s.idx + 1 : 1;
                  history.pushState({ usr: null, key: Math.random().toString(36).slice(2, 10), idx: idx }, '', p);
                  window.dispatchEvent(new PopStateEvent('popstate', { state: history.state }));
                })(${JSONObject.quote(full)});
                """.trimIndent(),
                null,
            )
        } else {
            v.loadUrl(base + path)
        }
    }

    /** Loads the instance again: after an error, or a crash of the page's process. */
    fun reload() {
        val v = view ?: return
        val base = instance ?: return
        loadError = null
        if (v.url.isNullOrEmpty() || v.url == "about:blank") v.loadUrl("$base/") else v.reload()
    }

    /** Runs [js] and hands its JSON result to [done]. */
    fun eval(js: String, done: (String?) -> Unit = {}) {
        val v = view ?: return done(null)
        v.evaluateJavascript(js) { done(it) }
    }

    /**
     * Taps a point of the page, given in CSS pixels, as a finger would: the
     * page sees a real gesture, which is what lets its file input open the
     * picker (a script's click() alone may not).
     */
    fun tap(cssX: Float, cssY: Float) {
        val v = view ?: return
        val d = v.resources.displayMetrics.density
        val x = cssX * d
        val y = cssY * d
        val t = SystemClock.uptimeMillis()
        val down = MotionEvent.obtain(t, t, MotionEvent.ACTION_DOWN, x, y, 0)
        val up = MotionEvent.obtain(t, t + 50, MotionEvent.ACTION_UP, x, y, 0)
        down.source = android.view.InputDevice.SOURCE_TOUCHSCREEN
        up.source = android.view.InputDevice.SOURCE_TOUCHSCREEN
        v.dispatchTouchEvent(down)
        v.dispatchTouchEvent(up)
        down.recycle()
        up.recycle()
    }

    /** The current history position, to tell how far back belongs to what was opened. */
    fun historyIndex(): Int = view?.copyBackForwardList()?.currentIndex ?: 0

    fun canGoBack() = view?.canGoBack() == true
    fun goBack() = view?.goBack()

    fun flush() = CookieManager.getInstance().flush()

    private fun readToken() {
        val base = instance ?: return
        val url = view?.url ?: return
        if (!Urls.isAppShell(url, base)) return
        eval("localStorage.getItem('token')") { raw ->
            // evaluateJavascript hands back JSON: "\"eyJ…\"" or "null".
            val token = try {
                if (raw == null || raw == "null") null else JSONArray("[$raw]").optString(0).takeIf { it.isNotEmpty() }
            } catch (_: Exception) {
                null
            }
            host?.onToken(token)
        }
    }

    private class Client : WebViewClient() {
        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
            if (!request.isForMainFrame) return false
            val url = request.url.toString()
            val base = instance ?: return false
            // The instance's own pages stay; everything else is the browser's.
            if (Urls.isInside(url, base)) return false
            host?.openExternal(request.url)
            return true
        }

        override fun onPageStarted(view: WebView, url: String, favicon: Bitmap?) {
            shellReady = false
        }

        override fun onPageFinished(view: WebView, url: String) {
            val base = instance ?: return
            shellReady = Urls.isAppShell(url, base)
            readToken()
        }

        // The app's own route changes (login → home) come through here.
        override fun doUpdateVisitedHistory(view: WebView, url: String, isReload: Boolean) {
            readToken()
        }

        override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
            if (request.isForMainFrame) loadError = error.description?.toString() ?: "unreachable"
        }

        override fun onPageCommitVisible(view: WebView, url: String) {
            loadError = null
        }

        // The page's process died (memory pressure): start a fresh WebView
        // rather than taking the launcher down with it.
        override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
            val parent = view.parent as? FrameLayout
            val h = host
            parent?.removeView(view)
            view.destroy()
            WebHost.view = null
            val base = instance
            instance = null
            if (h != null && base != null) {
                prepare(h.activity, base)
                if (parent != null) attach(parent, h, shown = view.visibility == View.VISIBLE)
            }
            return true
        }
    }

    private class Chrome : WebChromeClient() {
        override fun onPermissionRequest(request: PermissionRequest) {
            val base = instance
            // Asked by origin: the microphone is the instance's to have, no one else's.
            val fromInstance = base != null && Urls.sameOrigin(request.origin.toString(), base)
            val wantsMicOnly = request.resources.all { it == PermissionRequest.RESOURCE_AUDIO_CAPTURE }
            val h = host
            if (!fromInstance || !wantsMicOnly || h == null) {
                request.deny()
                return
            }
            h.requestMic { granted ->
                if (granted) request.grant(arrayOf(PermissionRequest.RESOURCE_AUDIO_CAPTURE)) else request.deny()
            }
        }

        override fun onShowFileChooser(
            webView: WebView,
            filePathCallback: ValueCallback<Array<Uri>>,
            fileChooserParams: FileChooserParams,
        ): Boolean {
            val h = host
            if (h == null) {
                filePathCallback.onReceiveValue(null)
                return true
            }
            h.pickFiles(fileChooserParams) { filePathCallback.onReceiveValue(it) }
            return true
        }

        // target=_blank and window.open: the browser, never a second WebView.
        override fun onCreateWindow(view: WebView, isDialog: Boolean, isUserGesture: Boolean, resultMsg: Message): Boolean {
            val probe = WebView(view.context)
            probe.webViewClient = object : WebViewClient() {
                override fun shouldOverrideUrlLoading(v: WebView, request: WebResourceRequest): Boolean {
                    host?.openExternal(request.url)
                    v.destroy()
                    return true
                }
            }
            (resultMsg.obj as WebView.WebViewTransport).webView = probe
            resultMsg.sendToTarget()
            return true
        }
    }
}
