package app.jarvis.launcher

import android.annotation.SuppressLint
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Intent
import android.content.pm.LauncherApps
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.view.MotionEvent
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
import app.jarvis.launcher.core.Aim
import app.jarvis.launcher.core.Aiming
import app.jarvis.launcher.core.Destination
import app.jarvis.launcher.core.Sheet
import app.jarvis.launcher.core.SheetInfo
import app.jarvis.launcher.core.SheetState
import app.jarvis.launcher.ui.DragLayer
import app.jarvis.launcher.ui.Drawer
import app.jarvis.launcher.ui.FolderView
import app.jarvis.launcher.ui.RenameFolder
import app.jarvis.launcher.ui.HomeScreen
import app.jarvis.launcher.ui.JarvisOverlay
import app.jarvis.launcher.ui.JarvisTheme
import app.jarvis.launcher.ui.LauncherActions
import app.jarvis.launcher.ui.LauncherUi
import app.jarvis.launcher.ui.Panel
import app.jarvis.launcher.ui.SheetActions
import app.jarvis.launcher.ui.SheetUi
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
class LauncherActivity : ComponentActivity(), WebHost.Host, LauncherActions, SheetActions {
    private lateinit var model: HomeModel
    private lateinit var composer: Composer
    private lateinit var pickers: WebPickers
    private val ui = LauncherUi()
    private var container: FrameLayout? = null
    /** The sheet over the home screen, under the bar (docs/launcher.md, *The sheet*). */
    private val sheet = SheetUi()
    private var sheetContainer: FrameLayout? = null
    /**
     * The chat the sheet was asked for: until the page shows it, what the page
     * says is ignored (it may still be the last chat's). Once it has, null:
     * a chat the page goes to by itself (its list of chats) is taken too.
     */
    private var expected: String? = null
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
                LaunchedEffect(ui.jarvisOpen, dark, ui.sheetShown, sheet.state) {
                    val c = WindowCompat.getInsetsController(window, window.decorView)
                    c.isAppearanceLightStatusBars = !dark && (ui.jarvisOpen || (ui.sheetShown && sheet.state == SheetState.Full))
                    c.isAppearanceLightNavigationBars = ui.jarvisOpen && !dark
                }
                Box(Modifier.fillMaxSize()) {
                    HomeScreen(model, composer, ui, this@LauncherActivity) {
                        if (ui.sheetShown) Panel(sheet, ui.barTop, this@LauncherActivity)
                    }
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
        if (ui.sheetShown) sheetContainer?.let { WebHost.attach(it, this, shown = !sheet.closing) }
        else container?.let { WebHost.attach(it, this, shown = ui.jarvisOpen) }
        model.placePinned(ui.page)
        // The sheet's bar may have changed the draft meanwhile: it is the same bar.
        composer.reloadDraft()
        // Each time the home screen is shown: the apps, their names and counts
        // (at once after the sheet, where things were read and sent).
        model.refreshJarvis(force = Aimed.stale)
        Aimed.stale = false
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
            // The card closes; the bar stays aimed.
            if (ui.sheetShown && !sheet.closing) move(SheetState.Down)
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
            ui.sheetShown && !ui.jarvisOpen -> if (!sheet.closing) Sheet.back(sheet.state)?.let(::move) ?: close()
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
        // Full Jarvis over the sheet: the card closes.
        ui.sheetShown = false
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

    /** Today, a fresh start — nothing to go back to, so back closes it. */
    override fun openJarvis() = showJarvis("/")

    override val opensJarvis get() = true

    /**
     * A Jarvis app, however it is opened (its tile, *Open app*, the drawer, its
     * search): the sheet on its app tab, at half; drag up for full screen. The
     * bar is aimed at its chat. *Open its chat* and *New thread…* open the same
     * sheet on the chat tab and on ＋ (docs/launcher.md, *The sheet*).
     */
    override fun openJarvisApp(app: app.jarvis.launcher.core.JarvisApp, view: String?) = openOn(Aiming.openApp(app, view))

    /** A chat found by the drawer's search: the sheet on it, the bar aimed at it. */
    override fun openChat(chat: app.jarvis.launcher.core.JarvisChat) = openOn(Aiming.openChat(chat))

    private fun openOn(aim: Aim) {
        ui.drawerOpen = false
        ui.openFolder = null
        if (ui.jarvisOpen) closeJarvis()
        Aimed.set(aim)
        openSheet()
    }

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

    /**
     * Sent: the bar is aimed where it went — the new chat (✳), the thread ＋
     * started — and the sheet shows it, opening if it was down
     * (docs/launcher.md, *The bar*). A reply shows in the open sheet's page by itself.
     */
    private fun sent(to: Destination, id: String) {
        val wasUp = ui.sheetShown
        Aimed.set(Aiming.afterSend(Aimed.aim, to, id))
        ui.blurBar++
        model.refreshJarvis(force = true)
        val aim = Aimed.aim ?: return
        if (!wasUp) openSheet() else if (to is Destination.NewThread) show(aim.chat, aim.tab)
    }

    /** Where a message goes: what the sheet shows (read now: its tab may have changed), else the aim, else ✳. */
    private fun destination(done: (Destination) -> Unit) {
        if (!ui.sheetShown) return done(Aimed.aim?.destination ?: Destination.NewChat)
        shown { info ->
            follow(info)
            done(info?.takeIf { expected == null }?.destination ?: Aimed.aim?.destination ?: Destination.NewChat)
        }
    }

    override fun send() {
        if (model.instance == null) { ui.setup = true; return }
        if (!composer.canSend) return
        destination { to -> composer.send({ sent(to, it) }, ::failed, to) }
    }

    /** Picked with the bar's icon: the sheet, if up, shows it; ✳ while it is up = ✕. */
    override fun aim(at: Aim?) {
        if (!ui.sheetShown) return Aimed.set(at)
        if (at == null) return close()
        Aimed.set(at)
        show(at.chat, at.tab)
    }

    override fun topicsWanted() = Aimed.refreshTopics(model.api(), lifecycleScope)

    // ── The sheet ────────────────────────────────────────────────────────────

    /** A message sent, an app or a chat opened: the sheet comes up on what the bar is aimed at, at half. */
    override fun openSheet() {
        val aim = Aimed.aim ?: return
        val base = model.instance ?: run { ui.setup = true; return }
        WebHost.prepare(this, base)
        show(aim.chat, aim.tab)
        if (ui.sheetShown) return move(SheetState.Half)
        sheet.go(SheetState.Half)
        ui.sheetShown = true
    }

    /** The page on [chat], at [tab]; the sheet stays as it stands. */
    private fun show(chat: String, tab: String?) {
        sheet.info = null
        expected = chat
        WebHost.go(Sheet.path(chat, tab))
    }

    override fun move(to: SheetState) {
        if (to != SheetState.Down) sheetContainer?.let { WebHost.attach(it, this, shown = true) }
        sheet.go(to)
    }

    override fun settled(state: SheetState) {
        if (state != SheetState.Down) return readShown()
        // Closed: the bar stays aimed at what it showed last.
        shown(::follow)
        down()
    }

    /** The launcher's card is never aside: it is open or closed. */
    override fun aside() = Unit

    /**
     * A swipe on the bar (docs/launcher.md, *The sheet*): the card follows it.
     * Closed, only up opens it — on the aim, or with ✳ on what it last
     * showed, or nothing when it has shown nothing yet.
     */
    override fun cardStart(up: Boolean): Boolean {
        if (ui.jarvisOpen || model.instance == null) return false
        if (ui.sheetShown) {
            if (sheet.closing) return false
            sheet.held = true
            return true
        }
        if (!up) return false
        val aim = Aimed.aim ?: Aimed.lastShown ?: return false
        WebHost.prepare(this, model.instance ?: return false)
        Aimed.set(aim)
        show(aim.chat, aim.tab)
        sheet.pending = 0f
        sheet.held = true
        sheet.go(SheetState.Down)
        ui.sheetShown = true
        return true
    }

    override fun cardDrag(dy: Float) {
        if (!sheet.held) return
        sheet.drag?.drag(dy) ?: run { sheet.pending += dy }
    }

    override fun cardRelease(velocity: Float) {
        if (!sheet.held) return
        val drag = sheet.drag
        // Let go before the card was even drawn: a flick up opens it at half.
        if (drag != null) drag.release(velocity) else move(if (sheet.pending < 0 || velocity < 0) SheetState.Half else SheetState.Down)
        sheet.held = false
    }

    override fun close() {
        if (!sheet.closing) sheet.closing = true
    }

    /** ✳ picked while it is up: the card closes and the bar goes back to ✳. */
    override fun closed() {
        Aimed.set(null)
        down()
    }

    private fun down() {
        ui.sheetShown = false
        WebHost.setShown(false)
        model.refreshJarvis(force = true)
    }

    override fun container(c: FrameLayout) {
        sheetContainer = c
        WebHost.attach(c, this, shown = true)
    }

    /** What the page shows ([SheetInfo.destination]); null before it has said. */
    private fun shown(done: (SheetInfo?) -> Unit) =
        WebHost.eval("JSON.stringify(window.jarvisSheet || null)") { raw -> done(Sheet.info(raw)) }

    private fun readShown() = shown(::follow)

    /** What the sheet shows is what the bar is aimed at: the chat, the thread whose tab is shown, ＋, the app. */
    private fun follow(info: SheetInfo?) {
        if (info == null) return
        if (expected != null && info.chat != expected) return
        expected = null
        sheet.info = info
        val aim = Aiming.fromSheet(info)
        Aimed.set(aim)
        Aimed.lastShown = aim
    }

    /** A touch let go on the sheet: the page may show another tab — the aim follows. Once per touch. */
    private val reread = Runnable { if (ui.sheetShown && !sheet.closing) readShown() }

    override fun dispatchTouchEvent(ev: MotionEvent): Boolean {
        if (ui.sheetShown && ev.actionMasked == MotionEvent.ACTION_UP) {
            window.decorView.removeCallbacks(reread)
            window.decorView.postDelayed(reread, 400)
        }
        return super.dispatchTouchEvent(ev)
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

    override fun stopRecording(andSend: Boolean) = destination { to -> composer.finishRecording(andSend, { sent(to, it) }, ::failed, to) }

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
