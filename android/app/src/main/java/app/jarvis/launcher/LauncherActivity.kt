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
import app.jarvis.launcher.ui.DragLayer
import app.jarvis.launcher.ui.Drawer
import app.jarvis.launcher.ui.FolderView
import app.jarvis.launcher.ui.RenameFolder
import app.jarvis.launcher.ui.HomeScreen
import app.jarvis.launcher.ui.JarvisOverlay
import app.jarvis.launcher.ui.JarvisTheme
import app.jarvis.launcher.ui.LauncherActions
import app.jarvis.launcher.ui.LauncherUi
import app.jarvis.launcher.ui.SetupScreen
import app.jarvis.launcher.web.WebHost
import app.jarvis.launcher.web.WebPickers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/**
 * The home screen (docs/launcher.md, direction A). Native and instant: the
 * grid, dock, drawer and bar never wait on Jarvis. Jarvis itself is the warm
 * WebView, shown over the home screen full screen or as a sheet.
 */
class LauncherActivity : ComponentActivity(), WebHost.Host, LauncherActions {
    private lateinit var model: HomeModel
    private lateinit var composer: Composer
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
        // A pinned shortcut changed, was disabled or unpinned by its app.
        override fun onShortcutsChanged(packageName: String, shortcuts: MutableList<android.content.pm.ShortcutInfo>, user: UserHandle) = model.refreshPhone()
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // Light icons over the wallpaper; the overlay switches them to suit Jarvis's page.
        enableEdgeToEdge(SystemBarStyle.dark(Color.TRANSPARENT), SystemBarStyle.dark(Color.TRANSPARENT))
        model = HomeModel(this, lifecycleScope)
        composer = Composer(this, lifecycleScope) { model.api() }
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
                LaunchedEffect(ui.jarvisOpen, dark) {
                    val c = WindowCompat.getInsetsController(window, window.decorView)
                    c.isAppearanceLightStatusBars = ui.jarvisOpen && !dark
                    c.isAppearanceLightNavigationBars = ui.jarvisOpen && !dark
                }
                Box(Modifier.fillMaxSize()) {
                    HomeScreen(model, composer, ui, this@LauncherActivity)
                    Drawer(model, ui, this@LauncherActivity)
                    FolderView(model, ui, this@LauncherActivity)
                    DragLayer(model, ui)
                    RenameFolder(model, ui)
                    if (model.instance != null) {
                        JarvisOverlay(ui) { c ->
                            container = c
                            WebHost.attach(c, this@LauncherActivity, shown = ui.jarvisOpen)
                        }
                    }
                    if (ui.setup) {
                        SetupScreen(model.instance, onDone = { url ->
                            model.useInstance(url)
                            WebHost.prepare(this@LauncherActivity, url)
                            ui.setup = false
                            model.refreshJarvis(force = true)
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
        container?.let { WebHost.attach(it, this, shown = ui.jarvisOpen) }
        model.placePinned(ui.page)
        // Each time the home screen is shown: the apps, their names and counts.
        model.refreshJarvis()
        model.checkUpdate(force = !started)
        model.api()?.let { api ->
            lifecycleScope.launch {
                Health.upload(this@LauncherActivity, api)
                Launches.upload(this@LauncherActivity, api)
            }
        }
        lifecycleScope.launch { app.jarvis.launcher.report.ReportQueue.flush(this@LauncherActivity) }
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
            ui.openFolder = null
            ui.renaming = null
            ui.drag.cancel()
            ui.blurBar++
            if (ui.jarvisOpen) closeJarvis()
        }
    }

    override fun onStart() {
        super.onStart()
        WebHost.foreground(this, true)
        Health.foreground(this, true)
    }

    override fun onStop() {
        WebHost.foreground(this, false)
        Health.foreground(this, false)
        super.onStop()
        // Leaving mid-dictation keeps the words, as text in the bar, like Jarvis's composer.
        if (composer.recording) composer.finishRecording(andSend = false, onSent = {}, onFailed = {})
    }

    override fun onDestroy() {
        getSystemService(LauncherApps::class.java).unregisterCallback(packages)
        WebHost.release(this)
        super.onDestroy()
    }

    private fun back() {
        when {
            ui.jarvisOpen && WebHost.historyIndex() > openedAt && WebHost.canGoBack() -> WebHost.goBack()
            ui.jarvisOpen -> closeJarvis()
            ui.drawerOpen -> ui.drawerOpen = false
            ui.openFolder != null -> ui.openFolder = null
            // The home screen has nowhere to go back to; used as a plain app, it steps aside.
            !isDefaultHome() -> moveTaskToBack(true)
        }
    }

    private fun isDefaultHome(): Boolean {
        val home = packageManager.resolveActivity(Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME), 0)
        return home?.activityInfo?.packageName == packageName
    }

    // ── Jarvis over the home screen ─────────────────────────────────────────

    /**
     * Jarvis over the home screen, at [path]. Back walks the page's history
     * down to where it was opened, then comes back here.
     */
    private fun showJarvis(path: String) {
        val base = model.instance ?: run { ui.setup = true; return }
        WebHost.prepare(this, base)
        container?.let { WebHost.attach(it, this, shown = true) }
        val before = WebHost.historyIndex()
        WebHost.go(path)
        openedAt = before + 1
        ui.drawerOpen = false
        ui.jarvisOpen = true
        WebHost.webView?.requestFocus()
    }

    override fun closeJarvis() {
        ui.jarvisOpen = false
        WebHost.setShown(false)
        model.refreshJarvis(force = true)
    }

    /** ✳: Today, a fresh start — nothing to go back to, so back closes it. */
    override fun openJarvis() = showJarvis("/")

    override fun openJarvisApp(app: app.jarvis.launcher.core.JarvisApp, view: String?) {
        val q = when (view) {
            // The app view: the app full screen, its chat in a sheet (docs/launcher.md).
            null, "app" -> "?view=launcher"
            "chat" -> "?view=chat"
            "thread" -> "?thread=new"
            else -> ""
        }
        showJarvis("/c/${app.id}$q")
    }

    override fun openChat(chat: app.jarvis.launcher.core.JarvisChat) = showJarvis("/c/${chat.id}")

    // ── The bar ──────────────────────────────────────────────────────────────

    override fun ask(text: String) {
        ui.drawerOpen = false
        composer.edit(app.jarvis.launcher.core.Outgoing.withTranscript(composer.text, text))
        ui.focusBar++
    }

    private fun failed(why: Composer.Failure) {
        when (why) {
            Composer.Failure.Unreachable -> toast("Jarvis is unreachable — your message is kept")
            Composer.Failure.SignedOut -> {
                toast("Sign in to Jarvis first")
                openJarvis()
            }
            Composer.Failure.Failed -> toast("Couldn't send — try again")
            Composer.Failure.Transcription -> toast("Couldn't transcribe the recording")
        }
    }

    /** Sent: the new chat opens in the sheet, over the home screen (docs/launcher.md, *The bar*). */
    private fun sent(id: String) {
        ui.blurBar++
        SheetActivity.open(this, id)
        model.refreshJarvis(force = true)
    }

    override fun send() {
        if (model.instance == null) { ui.setup = true; return }
        composer.send(::sent, ::failed)
    }

    override fun attach() {
        if (model.instance == null) { ui.setup = true; return }
        pickers.pickAny { uris -> if (uris != null) composer.attach(uris.toList()) }
    }

    override fun record() {
        if (model.instance == null) { ui.setup = true; return }
        if (model.signedOut) { failed(Composer.Failure.SignedOut); return }
        pickers.requestMic { granted ->
            if (!granted) toast("Jarvis Launcher needs the microphone to dictate")
            else if (!composer.startRecording()) toast("Couldn't start the microphone")
        }
    }

    override fun stopRecording(andSend: Boolean) = composer.finishRecording(andSend, ::sent, ::failed)

    override fun cancelRecording() = composer.cancelRecording()

    // ── Bug reports ──────────────────────────────────────────────────────────

    /**
     * With the accessibility button on, a screenshot of the home screen once
     * the menu has gone; without it, how to turn it on (it's what makes
     * reporting reachable from any app), or a report without a screenshot.
     */
    override fun reportBug() {
        val service = app.jarvis.launcher.report.BugReportService.instance
        if (service != null) {
            lifecycleScope.launch {
                delay(450)
                service.capture("menu")
            }
            return
        }
        android.app.AlertDialog.Builder(this)
            .setTitle("Report a bug from anywhere")
            .setMessage(
                "Turn on \"Report a launcher bug\" in Accessibility: it adds a button to the navigation bar " +
                    "that screenshots any screen for a report. It reads nothing on screen.\n\n" +
                    "If the switch is greyed out: App info → ⋮ → Allow restricted settings, then try again.\n\n" +
                    "Meanwhile, any screenshot can be shared to Jarvis Launcher.",
            )
            .setPositiveButton("Open Accessibility") { _, _ -> startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)) }
            .setNeutralButton("App info") { _, _ ->
                startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:$packageName")))
            }
            .setNegativeButton("Write one now") { _, _ -> app.jarvis.launcher.report.ReportActivity.open(this, null, source = "menu") }
            .show()
    }

    // ── Pages ────────────────────────────────────────────────────────────────

    override fun addPage() {
        val at = ui.page
        model.editLayout { it.addPage(at) }
        ui.goToPage = at + 1
    }

    override fun deletePage() {
        val at = ui.page
        val icons = model.layout.pages.getOrNull(at)?.count { it != null } ?: 0
        fun go() {
            model.editLayout { it.deletePage(at) }
            ui.goToPage = (at - 1).coerceAtLeast(0)
        }
        if (icons == 0) return go()
        android.app.AlertDialog.Builder(this)
            .setMessage(if (icons == 1) "Delete this page? Its icon leaves the home screen; the app stays in the drawer." else "Delete this page? Its $icons icons leave the home screen; the apps stay in the drawer.")
            .setPositiveButton("Delete") { _, _ -> go() }
            .setNegativeButton("Cancel", null)
            .show()
    }

    override fun retryJarvis() {
        model.refreshJarvis(force = true) { ok -> if (ok) WebHost.reload() else toast("Still unreachable") }
    }

    // ── Icons ──────────────────────────────────────────────────────────────

    override fun open(entry: Entry) {
        when (entry) {
            is PhoneEntry -> {
                try {
                    model.phone.launch(entry.app, null)
                    Launches.record(this, entry.app)
                } catch (_: Exception) {
                    toast("Couldn't open ${entry.name}")
                }
                ui.drawerOpen = false
            }
            is JarvisEntry -> openJarvisApp(entry.app, null)
            is FolderEntry -> ui.openFolder = entry.key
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

    override fun recordLaunches(on: Boolean) {
        Launches.setOn(this, on)
        if (on) {
            toast("Recording the apps you open from here")
            return
        }
        toast("Stopped. What was recorded is deleted")
        model.api()?.let { api -> lifecycleScope.launch { Launches.upload(this@LauncherActivity, api) } }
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
