package app.jarvis.launcher

import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.view.MotionEvent
import android.webkit.WebChromeClient
import android.widget.FrameLayout
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.SystemBarStyle
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionInRoot
import androidx.compose.ui.unit.dp
import androidx.core.view.WindowCompat
import androidx.lifecycle.lifecycleScope
import app.jarvis.launcher.core.Aim
import app.jarvis.launcher.core.Aiming
import app.jarvis.launcher.core.Destination
import app.jarvis.launcher.core.Sheet
import app.jarvis.launcher.core.SheetInfo
import app.jarvis.launcher.core.SheetState
import app.jarvis.launcher.ui.Bar
import app.jarvis.launcher.ui.BarActions
import app.jarvis.launcher.ui.JarvisTheme
import app.jarvis.launcher.ui.Panel
import app.jarvis.launcher.ui.SheetActions
import app.jarvis.launcher.ui.SheetUi
import app.jarvis.launcher.web.WebHost
import app.jarvis.launcher.web.WebPickers
import kotlinx.coroutines.launch

/**
 * The sheet outside the launcher (docs/launcher.md, *Launcher or just an
 * app*): the launcher's card and its bar, over whatever is behind — another
 * launcher's home, opened by the home-screen widget ([BarWidget]). A
 * see-through screen of its own: the bar at the bottom, riding above the
 * keyboard; the card standing on it, on what the bar is aimed at. Everything
 * the launcher's bar and card do, they do here ([Aimed] is the same aim).
 *
 * The card closed, there is nothing left to show over another app's screen:
 * the screen goes. Before the card has been up (✳, a new chat), a tap beside
 * the bar does the same.
 */
class SheetActivity : ComponentActivity(), WebHost.Host, SheetActions, BarActions {
    private lateinit var store: Store
    private lateinit var composer: Composer
    private lateinit var pickers: WebPickers
    private val sheet = SheetUi()
    private var sheetContainer: FrameLayout? = null
    private var sheetShown by mutableStateOf(false)
    /** The card was opened (not just pulled by a swipe on the bar): closing it now ends the screen. */
    private var wasOpen = false
    private var barTop by mutableFloatStateOf(0f)
    private var focusBar by mutableIntStateOf(0)
    private var recentBar by mutableIntStateOf(0)
    /** The chat the card was asked for: until the page shows it, what it says is ignored (LauncherActivity's). */
    private var expected: String? = null

    override val activity get() = this

    private fun api() = store.instance?.let { JarvisApi(it, store.token) }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // See-through by its theme; said again, as the system may hold an older
        // install's idea of it (seen on the emulator right after an update).
        if (android.os.Build.VERSION.SDK_INT >= 30) setTranslucent(true)
        enableEdgeToEdge(SystemBarStyle.dark(Color.TRANSPARENT), SystemBarStyle.dark(Color.TRANSPARENT))
        store = Store(this)
        Aimed.load(this)
        pickers = WebPickers(this)
        composer = Composer(this, lifecycleScope) { api() }
        val instance = store.instance ?: run {
            Toast.makeText(this, "Set Jarvis's address in Jarvis Launcher first", Toast.LENGTH_SHORT).show()
            finish()
            return
        }
        WebHost.prepare(this, instance)

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (sheetShown) {
                    if (!sheet.closing) Sheet.back(sheet.state)?.let(::move) ?: leave()
                } else {
                    leave()
                }
            }
        })

        setContent {
            JarvisTheme {
                val dark = isSystemInDarkTheme()
                LaunchedEffect(sheetShown, sheet.state, dark) {
                    val c = WindowCompat.getInsetsController(window, window.decorView)
                    c.isAppearanceLightStatusBars = !dark && sheetShown && sheet.state == SheetState.Full
                    c.isAppearanceLightNavigationBars = false
                }
                Box(Modifier.fillMaxSize()) {
                    // Another app's screen behind: a tap on it (the card closed) ends this one.
                    if (!sheetShown) {
                        Box(Modifier.fillMaxSize().pointerInput(Unit) { detectTapGestures { leave() } })
                    }
                    if (sheetShown && barTop > 0f) Panel(sheet, barTop, this@SheetActivity)
                    Box(
                        Modifier
                            .align(Alignment.BottomCenter)
                            .windowInsetsPadding(WindowInsets.navigationBars.union(WindowInsets.ime))
                            .padding(bottom = 12.dp)
                            .onGloballyPositioned { barTop = it.positionInRoot().y },
                    ) {
                        Bar(composer, this@SheetActivity, focus = focusBar, recent = recentBar)
                    }
                }
            }
        }
        handleIntent(intent)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        handleIntent(intent)
    }

    private fun handleIntent(intent: Intent?) {
        intent ?: return
        // The bar's lists, fresh: this screen is opened from elsewhere, the home screen didn't load them.
        refreshRefs()
        intent.getStringExtra(EXTRA_CHAT)?.let { chat ->
            openCard(chat, intent.getStringExtra(EXTRA_TAB))
            return
        }
        when (intent.getStringExtra(EXTRA_DO)) {
            DO_NEW -> newChat()
            DO_PICK -> recentBar++
            DO_TYPE -> {
                val aim = Aimed.aim ?: return newChat()
                openCard(aim.chat, aim.tab)
                focusBar++
            }
        }
    }

    /** ✳: the bar on a new chat, the keyboard up, no card. */
    private fun newChat() {
        Aimed.set(null)
        if (sheetShown && !sheet.closing) close()
        focusBar++
    }

    private fun refreshRefs() {
        val api = api() ?: return
        lifecycleScope.launch {
            val r = api.conversations() as? ApiResult.Ok ?: return@launch
            try { Aiming.refs(r.body) } catch (_: Exception) { null }?.let(Aimed::keep)
        }
    }

    /** The screen goes; the launcher's home asks for the list again when it next shows. */
    private fun leave() {
        if (isFinishing) return
        Aimed.stale = true
        WebHost.setShown(false)
        finish()
        @Suppress("DEPRECATION")
        overridePendingTransition(0, 0)
    }

    // ── The card ─────────────────────────────────────────────────────────────

    /** The card on [chat] at [tab], at half. */
    private fun openCard(chat: String, tab: String?) {
        show(chat, tab)
        if (sheetShown) return move(SheetState.Half)
        wasOpen = true
        sheet.go(SheetState.Half)
        sheetShown = true
    }

    private fun show(chat: String, tab: String?) {
        sheet.info = null
        expected = chat
        WebHost.go(Sheet.path(chat, tab))
    }

    override fun move(to: SheetState) {
        if (to != SheetState.Down) {
            // Not on settling: the keyboard going down moves the card too, and cuts that short.
            wasOpen = true
            sheetContainer?.let { WebHost.attach(it, this, shown = true) }
        }
        sheet.go(to)
    }

    override fun settled(state: SheetState) {
        if (state != SheetState.Down) return readShown()
        shown(::follow)
        if (wasOpen) return leave()
        // A swipe up on the bar let go before the card opened: just the bar again.
        sheetShown = false
        WebHost.setShown(false)
    }

    override fun close() {
        if (!sheet.closing) sheet.closing = true
    }

    /** ✳ picked while it was up: the card is gone, the bar on a new chat stays. */
    override fun closed() {
        Aimed.set(null)
        sheetShown = false
        wasOpen = false
        WebHost.setShown(false)
        focusBar++
    }

    override fun container(c: FrameLayout) {
        sheetContainer = c
        WebHost.attach(c, this, shown = true)
    }

    private fun shown(done: (SheetInfo?) -> Unit) =
        WebHost.eval("JSON.stringify(window.jarvisSheet || null)") { raw -> done(Sheet.info(raw)) }

    private fun readShown() = shown(::follow)

    /** The bar is aimed at what the card shows. */
    private fun follow(info: SheetInfo?) {
        if (info == null) return
        if (expected != null && info.chat != expected) return
        expected = null
        sheet.info = info
        Aimed.saw(info)
        val aim = Aiming.fromSheet(info)
        Aimed.set(aim)
        Aimed.lastShown = aim
    }

    private val reread = Runnable { if (sheetShown && !sheet.closing) readShown() }

    override fun dispatchTouchEvent(ev: MotionEvent): Boolean {
        if (sheetShown && ev.actionMasked == MotionEvent.ACTION_UP) {
            window.decorView.removeCallbacks(reread)
            window.decorView.postDelayed(reread, 400)
        }
        return super.dispatchTouchEvent(ev)
    }

    // ── The bar ──────────────────────────────────────────────────────────────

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

    /** Sent: the bar is aimed where it went, and the card shows it (as on the launcher's home). */
    private fun sent(to: Destination, id: String) {
        Aimed.set(Aiming.afterSend(Aimed.aim, to, id))
        refreshRefs()
        val aim = Aimed.aim ?: return
        if (!sheetShown) openCard(aim.chat, aim.tab) else if (to is Destination.NewThread) show(aim.chat, aim.tab)
    }

    private fun destination(done: (Destination) -> Unit) {
        if (!sheetShown) return done(Aimed.aim?.destination ?: Destination.NewChat)
        shown { info ->
            follow(info)
            done(info?.takeIf { expected == null }?.destination ?: Aimed.aim?.destination ?: Destination.NewChat)
        }
    }

    override fun send() {
        if (!composer.canSend) return
        destination { to -> composer.send({ sent(to, it) }, ::failed, to) }
    }

    /** Picked with the bar's icon: the card shows it (opening if closed); ✳ = a new chat. */
    override fun aim(at: Aim?) {
        if (at == null) return newChat()
        Aimed.set(at)
        openCard(at.chat, at.tab)
    }

    override fun topicsWanted() = Aimed.refreshTopics(api(), lifecycleScope)

    override val opensJarvis get() = true

    override fun openJarvis() {
        startActivity(Intent(this, JarvisActivity::class.java))
        leave()
    }

    override fun attach() {
        pickers.pickAny { uris -> if (uris != null) composer.attach(uris.toList()) }
    }

    override fun record() {
        pickers.requestMic { granted ->
            if (!granted) toast("Jarvis Launcher needs the microphone to dictate")
            else if (!composer.startRecording()) toast("Couldn't start the microphone")
        }
    }

    override fun stopRecording(andSend: Boolean) = destination { to -> composer.finishRecording(andSend, { sent(to, it) }, ::failed, to) }

    override fun cancelRecording() = composer.cancelRecording()

    /** A swipe on the bar moves the card; closed, up opens it on the aim (or what it last showed). */
    override fun cardStart(up: Boolean): Boolean {
        if (sheetShown) {
            if (sheet.closing) return false
            sheet.held = true
            return true
        }
        if (!up) return false
        val aim = Aimed.aim ?: Aimed.lastShown ?: return false
        Aimed.set(aim)
        show(aim.chat, aim.tab)
        sheet.pending = 0f
        sheet.held = true
        sheet.go(SheetState.Down)
        sheetShown = true
        return true
    }

    override fun cardDrag(dy: Float) {
        if (!sheet.held) return
        sheet.drag?.drag(dy) ?: run { sheet.pending += dy }
    }

    override fun cardRelease(velocity: Float) {
        if (!sheet.held) return
        val drag = sheet.drag
        if (drag != null) drag.release(velocity) else move(if (sheet.pending < 0 || velocity < 0) SheetState.Half else SheetState.Down)
        sheet.held = false
    }

    private fun toast(text: String) = Toast.makeText(this, text, Toast.LENGTH_SHORT).show()

    // ── Lifecycle ────────────────────────────────────────────────────────────

    override fun onResume() {
        super.onResume()
        // The home screen or full Jarvis may have had the WebView meanwhile.
        if (sheetShown) sheetContainer?.let { WebHost.attach(it, this, shown = !sheet.closing) }
        composer.reloadDraft()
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
        if (composer.recording) composer.finishRecording(andSend = false, onSent = {}, onFailed = {})
    }

    override fun onPause() {
        super.onPause()
        WebHost.flush()
    }

    override fun onDestroy() {
        WebHost.release(this)
        super.onDestroy()
    }

    override fun requestMic(done: (Boolean) -> Unit) = pickers.requestMic(done)
    override fun pickFiles(params: WebChromeClient.FileChooserParams, done: (Array<Uri>?) -> Unit) = pickers.pickFiles(params, done)
    override fun openExternal(uri: Uri) = openOutside(this, uri)
    override fun onToken(token: String?) {
        if (token != store.token) store.token = token
    }

    companion object {
        const val EXTRA_CHAT = "chat"
        /** null or `chat` · `app` · `new` (＋ a new thread) · `thread:<id>` (Sheet.path). */
        const val EXTRA_TAB = "tab"
        /** From the widget: [DO_TYPE], [DO_PICK] or [DO_NEW]. */
        const val EXTRA_DO = "do"
        /** The card on the aim, the keyboard up (✳: [DO_NEW]). */
        const val DO_TYPE = "type"
        /** The bar's recent list. */
        const val DO_PICK = "pick"
        /** ✳: a new chat, the keyboard up. */
        const val DO_NEW = "new"

        /** The widget's intents: one action each, so their PendingIntents stay apart. */
        fun intent(context: Context, what: String): Intent = Intent(context, SheetActivity::class.java)
            .setAction("${context.packageName}.sheet.$what")
            .putExtra(EXTRA_DO, what)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)

        /** Opens the card on [chat], half height, on [tab]. */
        fun open(context: Context, chat: String, tab: String? = null) {
            val i = Intent(context, SheetActivity::class.java)
                .putExtra(EXTRA_CHAT, chat)
                .putExtra(EXTRA_TAB, tab)
            if (context !is android.app.Activity) i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            context.startActivity(i)
            (context as? android.app.Activity)?.let {
                @Suppress("DEPRECATION")
                it.overridePendingTransition(0, 0)
            }
        }
    }
}
