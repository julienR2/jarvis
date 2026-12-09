package app.jarvis.launcher

import android.annotation.SuppressLint
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Intent
import android.content.pm.LauncherApps
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.os.UserHandle
import android.provider.Settings
import android.view.inputmethod.InputMethodManager
import android.webkit.WebChromeClient
import android.widget.FrameLayout
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.SystemBarStyle
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.Modifier
import androidx.core.content.FileProvider
import androidx.core.view.WindowCompat
import androidx.lifecycle.lifecycleScope
import app.jarvis.launcher.core.Urls
import app.jarvis.launcher.ui.DragLayer
import app.jarvis.launcher.ui.Drawer
import app.jarvis.launcher.ui.HomeScreen
import app.jarvis.launcher.ui.JarvisOverlay
import app.jarvis.launcher.ui.JarvisTheme
import app.jarvis.launcher.ui.LauncherActions
import app.jarvis.launcher.ui.LauncherUi
import app.jarvis.launcher.ui.OverlayMode
import app.jarvis.launcher.ui.SetupScreen
import app.jarvis.launcher.web.WebHost
import app.jarvis.launcher.web.WebPickers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import org.json.JSONArray
import kotlin.coroutines.resume

/**
 * The home screen (docs/launcher.md, direction A). Native and instant: the
 * grid, dock, drawer and bar never wait on Jarvis. Jarvis itself is the warm
 * WebView, shown over the home screen full screen or as a sheet.
 */
class LauncherActivity : ComponentActivity(), WebHost.Host, LauncherActions {
    private lateinit var model: HomeModel
    private lateinit var pickers: WebPickers
    private val ui = LauncherUi()
    private var container: FrameLayout? = null
    /** History position when the overlay was opened: back walks the page's history down to it, then closes. */
    private var openedAt = 0
    private var started = false

    override val activity get() = this

    private val packages = object : LauncherApps.Callback() {
        override fun onPackageRemoved(packageName: String, user: UserHandle) = model.refreshPhone()
        override fun onPackageAdded(packageName: String, user: UserHandle) = model.refreshPhone()
        override fun onPackageChanged(packageName: String, user: UserHandle) = model.refreshPhone()
        override fun onPackagesAvailable(packageNames: Array<out String>, user: UserHandle, replacing: Boolean) = model.refreshPhone()
        override fun onPackagesUnavailable(packageNames: Array<out String>, user: UserHandle, replacing: Boolean) = model.refreshPhone()
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // Light icons over the wallpaper; the overlay switches them to suit Jarvis's page.
        enableEdgeToEdge(SystemBarStyle.dark(Color.TRANSPARENT), SystemBarStyle.dark(Color.TRANSPARENT))
        model = HomeModel(this, lifecycleScope)
        pickers = WebPickers(this)
        model.instance?.let { WebHost.prepare(this, it) }
        getSystemService(LauncherApps::class.java).registerCallback(packages)
        model.refreshPhone()

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() = back()
        })

        setContent {
            JarvisTheme {
                val dark = isSystemInDarkTheme()
                LaunchedEffect(ui.overlay, dark) {
                    val c = WindowCompat.getInsetsController(window, window.decorView)
                    c.isAppearanceLightStatusBars = ui.overlay == OverlayMode.Full && !dark
                    c.isAppearanceLightNavigationBars = ui.overlay != OverlayMode.Hidden && !dark
                }
                Box(Modifier.fillMaxSize()) {
                    HomeScreen(model, ui, this@LauncherActivity)
                    Drawer(model, ui, this@LauncherActivity)
                    DragLayer(model, ui)
                    if (model.instance != null) {
                        JarvisOverlay(ui, this@LauncherActivity) { c ->
                            container = c
                            WebHost.attach(c, this@LauncherActivity)
                        }
                    }
                    if (ui.setup) {
                        SetupScreen(model.instance, onDone = { url ->
                            model.useInstance(url)
                            WebHost.prepare(this@LauncherActivity, url)
                            ui.setup = false
                            model.refreshJarvis()
                            model.checkUpdate(force = true)
                        }, onCancel = if (model.instance != null) ({ ui.setup = false }) else null)
                    }
                }
            }
        }
        if (model.instance == null) ui.setup = true
    }

    override fun onResume() {
        super.onResume()
        container?.let { WebHost.attach(it, this) }
        // Each time the home screen is shown: the apps, their names and counts.
        model.refreshJarvis()
        model.checkUpdate(force = !started)
        started = true
        if (installAfterGrant && packageManager.canRequestPackageInstalls()) {
            installAfterGrant = false
            installUpdate()
        }
    }

    override fun onPause() {
        super.onPause()
        WebHost.flush()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        // Home pressed: back to the grid, Jarvis kept as it was behind it.
        if (intent.hasCategory(Intent.CATEGORY_HOME) || intent.hasCategory(Intent.CATEGORY_LAUNCHER)) {
            ui.drawerOpen = false
            ui.homeMenu = false
            ui.drag.cancel()
            if (ui.overlay != OverlayMode.Hidden) dismissOverlay()
        }
    }

    override fun onDestroy() {
        getSystemService(LauncherApps::class.java).unregisterCallback(packages)
        WebHost.release(this)
        super.onDestroy()
    }

    private fun back() {
        when {
            ui.overlay == OverlayMode.Full && WebHost.historyIndex() > openedAt && WebHost.canGoBack() -> WebHost.goBack()
            ui.overlay != OverlayMode.Hidden -> dismissOverlay()
            ui.drawerOpen -> ui.drawerOpen = false
            // The home screen has nowhere to go back to; used as a plain app, it steps aside.
            !isDefaultHome() -> moveTaskToBack(true)
        }
    }

    private fun isDefaultHome(): Boolean {
        val home = packageManager.resolveActivity(Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME), 0)
        return home?.activityInfo?.packageName == packageName
    }

    // ── Jarvis over the home screen ─────────────────────────────────────────

    /** Shows the WebView in [mode], at [path] when given. [wholeHistory]: back may walk all of it (the ✳). */
    private fun showOverlay(mode: OverlayMode, path: String?, wholeHistory: Boolean = false) {
        val base = model.instance ?: run { ui.setup = true; return }
        WebHost.prepare(this, base)
        container?.let { WebHost.attach(it, this) }
        val before = WebHost.historyIndex()
        if (path != null) WebHost.go(path)
        openedAt = if (wholeHistory) 0 else before + if (path != null) 1 else 0
        ui.drawerOpen = false
        ui.overlay = mode
        WebHost.webView?.let {
            it.onResume()
            // The page's own focus() only brings the keyboard up in a focused view.
            it.requestFocus()
        }
    }

    override fun dismissOverlay() {
        if (ui.overlay == OverlayMode.Sheet) {
            // Closing the composer mid-dictation keeps the words, as text in its draft —
            // the same as Jarvis's own "edit first" button, which this presses.
            WebHost.eval("(function(){var b=document.querySelector('button[title=\"Transcribe to text\"]');if(b)b.click();})()")
        }
        ui.overlay = OverlayMode.Hidden
        WebHost.webView?.onPause()
        model.refreshJarvis()
    }

    override fun expandOverlay() {
        ui.overlay = OverlayMode.Full
    }

    override fun openJarvis() = showOverlay(OverlayMode.Full, if (model.signedOut) "/" else null, wholeHistory = true)

    override fun openJarvisApp(app: app.jarvis.launcher.core.JarvisApp, view: String?) {
        val q = when (view) {
            "app" -> "?view=app"
            "chat" -> "?view=chat"
            "thread" -> "?thread=new"
            else -> ""
        }
        showOverlay(OverlayMode.Full, "/c/${app.id}$q")
    }

    override fun compose(mode: String, text: String?) {
        if (model.instance == null) {
            ui.setup = true
            return
        }
        fun go() {
            if (model.signedOut) {
                toast("Sign in to Jarvis first")
                openJarvis()
                return
            }
            showOverlay(OverlayMode.Sheet, Urls.composeRoute(mode, text))
            if (mode == "files") tapAttach()
            if (mode == "text") showKeyboard()
        }
        if (model.reachable == false) {
            // Maybe it's back: one quick try before saying it isn't.
            model.refreshJarvis { ok -> if (ok) go() else toast("Jarvis is unreachable") }
        } else {
            go()
        }
    }

    /**
     * The page can't open its file picker without a tap of its own, so the
     * launcher taps Jarvis's Attach button for the owner, once the composer is
     * there and the sheet has its size.
     */
    private fun tapAttach() {
        lifecycleScope.launch {
            delay(400)
            repeat(25) {
                val at = evalJson(
                    """
                    (function () {
                      if (location.search.indexOf('compose=') >= 0) return null;
                      var b = document.querySelector('button[title="Attach file"]');
                      if (!b) return null;
                      b.scrollIntoView({ block: 'center' });
                      var r = b.getBoundingClientRect();
                      return r.width ? [r.left + r.width / 2, r.top + r.height / 2] : null;
                    })()
                    """.trimIndent(),
                )
                if (at != null && at.length() == 2) {
                    WebHost.tap(at.getDouble(0).toFloat(), at.getDouble(1).toFloat())
                    return@launch
                }
                delay(150)
            }
        }
    }

    /** The page focuses its composer; a page alone can't bring the keyboard up, so the launcher does. */
    private fun showKeyboard() {
        lifecycleScope.launch {
            repeat(10) {
                delay(200)
                val typing = evalJson("[document.activeElement ? document.activeElement.tagName : '']")?.optString(0) == "TEXTAREA"
                val v = WebHost.webView
                if (typing && v != null) {
                    getSystemService(InputMethodManager::class.java).showSoftInput(v, InputMethodManager.SHOW_IMPLICIT)
                    return@launch
                }
            }
        }
    }

    private suspend fun evalJson(js: String): JSONArray? = suspendCancellableCoroutine { cont ->
        WebHost.eval(js) { raw ->
            cont.resume(try { if (raw == null || raw == "null") null else JSONArray(raw) } catch (_: Exception) { null })
        }
    }

    override fun retryJarvis() {
        model.refreshJarvis { ok -> if (ok) WebHost.reload() else toast("Still unreachable") }
    }

    // ── Icons ──────────────────────────────────────────────────────────────

    override fun open(entry: Entry) {
        when (entry) {
            is PhoneEntry -> {
                try {
                    model.phone.launch(entry.app, null)
                } catch (_: Exception) {
                    toast("Couldn't open ${entry.name}")
                }
                ui.drawerOpen = false
            }
            is JarvisEntry -> openJarvisApp(entry.app, null)
        }
    }

    override fun copyAppLink(app: app.jarvis.launcher.core.JarvisApp) {
        lifecycleScope.launch {
            val link = model.appLink(app)
            if (link == null) {
                toast("Couldn't get the app link")
                return@launch
            }
            getSystemService(ClipboardManager::class.java).setPrimaryClip(ClipData.newPlainText(app.name, link))
            toast("App link copied. It opens the app alone, without the chat.")
        }
    }

    override fun appInfo(entry: Entry) {
        (entry as? PhoneEntry)?.let { model.phone.appInfo(it.app) }
    }

    override fun uninstall(entry: Entry) {
        (entry as? PhoneEntry)?.let { model.phone.uninstall(it.app) }
    }

    /** Swipe down: Android's notification shade. No public API; every launcher does this. */
    @SuppressLint("WrongConstant")
    override fun expandShade() {
        try {
            val sbm = getSystemService("statusbar")
            Class.forName("android.app.StatusBarManager").getMethod("expandNotificationsPanel").invoke(sbm)
        } catch (_: Exception) {
        }
    }

    override fun changeAddress() {
        ui.setup = true
    }

    override fun pickWallpaper() {
        try {
            startActivity(Intent.createChooser(Intent(Intent.ACTION_SET_WALLPAPER), "Wallpaper"))
        } catch (_: Exception) {
            toast("No wallpaper picker on this phone")
        }
    }

    override fun homeSettings() {
        try {
            startActivity(Intent(Settings.ACTION_HOME_SETTINGS))
        } catch (_: Exception) {
            startActivity(Intent(Settings.ACTION_SETTINGS))
        }
    }

    override fun checkForUpdate() {
        model.checkUpdate(force = true)
        toast("Checking for updates…")
    }

    /** Waiting on "install unknown apps" in Settings: the update goes on once it's granted. */
    private var installAfterGrant = false

    /**
     * "Update available": the APK the instance serves, handed to Android's
     * installer ("Update this app?"). Layout and login are kept: same app,
     * same key. The first time, Android asks to allow installs from here.
     */
    override fun installUpdate() {
        val v = model.update ?: return
        if (model.updateProgress != null) return
        if (!packageManager.canRequestPackageInstalls()) {
            installAfterGrant = true
            toast("Allow Jarvis Launcher to install its updates, then come back")
            startActivity(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:$packageName")))
            return
        }
        lifecycleScope.launch {
            val apk = model.downloadUpdate(v, java.io.File(cacheDir, "updates"))
            if (apk == null) {
                toast("The update didn't download — try again")
                return@launch
            }
            val uri = FileProvider.getUriForFile(this@LauncherActivity, "$packageName.files", apk)
            try {
                startActivity(
                    Intent(Intent.ACTION_VIEW)
                        .setDataAndType(uri, "application/vnd.android.package-archive")
                        .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK),
                )
            } catch (_: Exception) {
                toast("No installer on this phone")
            }
        }
    }

    override fun toast(text: String) {
        Toast.makeText(this, text, Toast.LENGTH_SHORT).show()
    }

    // ── WebHost.Host ─────────────────────────────────────────────────────────

    override fun requestMic(done: (Boolean) -> Unit) = pickers.requestMic(done)
    override fun pickFiles(params: WebChromeClient.FileChooserParams, done: (Array<Uri>?) -> Unit) = pickers.pickFiles(params, done)
    override fun openExternal(uri: Uri) = openOutside(this, uri)
    override fun onToken(token: String?) = model.onToken(token)
}
