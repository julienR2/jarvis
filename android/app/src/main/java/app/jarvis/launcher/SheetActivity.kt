package app.jarvis.launcher

import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.webkit.WebChromeClient
import android.widget.FrameLayout
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.SystemBarStyle
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.runtime.LaunchedEffect
import androidx.core.view.WindowCompat
import app.jarvis.launcher.core.Sheet
import app.jarvis.launcher.core.SheetInfo
import app.jarvis.launcher.core.SheetState
import app.jarvis.launcher.ui.JarvisTheme
import app.jarvis.launcher.ui.SheetActions
import app.jarvis.launcher.ui.SheetScreen
import app.jarvis.launcher.ui.SheetUi
import app.jarvis.launcher.web.WebHost
import app.jarvis.launcher.web.WebPickers

/**
 * The sheet (docs/launcher.md, *The sheet*): one chat over whatever is
 * behind — Jarvis Launcher's home, or another launcher's — as a see-through
 * screen of its own, so the launcher's bar and a widget open the same thing.
 * It shows the warm WebView on the chat page's sheet mode (`?view=sheet`).
 *
 * Open it with [open]. What it shows, and so where the bar sends, is [shown].
 */
class SheetActivity : ComponentActivity(), WebHost.Host, SheetActions {
    private lateinit var store: Store
    private lateinit var pickers: WebPickers
    private val ui = SheetUi()
    private var container: FrameLayout? = null
    private var screenPx = 0f

    override val activity get() = this

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // See-through by its theme; said again, as the system may hold an older
        // install's idea of it (seen on the emulator right after an update).
        if (android.os.Build.VERSION.SDK_INT >= 30) setTranslucent(true)
        enableEdgeToEdge(SystemBarStyle.dark(Color.TRANSPARENT), SystemBarStyle.dark(Color.TRANSPARENT))
        store = Store(this)
        pickers = WebPickers(this)
        val instance = store.instance ?: run {
            Toast.makeText(this, "Set Jarvis's address in Jarvis Launcher first", Toast.LENGTH_SHORT).show()
            finish()
            return
        }
        WebHost.prepare(this, instance)
        screenPx = if (android.os.Build.VERSION.SDK_INT >= 30) windowManager.currentWindowMetrics.bounds.height().toFloat()
        else android.util.DisplayMetrics().also { @Suppress("DEPRECATION") windowManager.defaultDisplay.getRealMetrics(it) }.heightPixels.toFloat()

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (ui.closing) return
                Sheet.back(ui.state)?.let(::move) ?: close()
            }
        })

        setContent {
            JarvisTheme {
                val dark = isSystemInDarkTheme()
                LaunchedEffect(ui.state, ui.closing, dark) {
                    // Dark icons over the sheet's light surface; light ones over the dimmed screen or the wallpaper.
                    val c = WindowCompat.getInsetsController(window, window.decorView)
                    c.isAppearanceLightStatusBars = !dark && !ui.closing && ui.state == SheetState.Full
                    c.isAppearanceLightNavigationBars = !dark && !ui.closing && ui.state != SheetState.Strip
                }
                SheetScreen(ui, screenPx, this@SheetActivity)
            }
        }
        handleIntent(intent)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        handleIntent(intent)
    }

    private fun handleIntent(intent: Intent?) {
        val chat = intent?.getStringExtra(EXTRA_CHAT) ?: return
        ui.info = null
        WebHost.go(Sheet.path(chat, intent.getStringExtra(EXTRA_TAB)))
        move(SheetState.Half)
    }

    // ── States ───────────────────────────────────────────────────────────────

    override fun move(to: SheetState) {
        if (to != SheetState.Strip) {
            container?.let { WebHost.attach(it, this, shown = true) }
        }
        ui.go(to)
    }

    override fun settled(state: SheetState) {
        if (state != SheetState.Strip) {
            readShown()
            return
        }
        // Down to the strip: the page is put away (it stops drawing), the strip says what it held.
        WebHost.setShown(false)
        readShown()
        ui.stripShown = true
    }

    /**
     * A tap beside the strip: the sheet steps aside as it is, and the home
     * screen behind it is usable again. Android doesn't let a touch through a
     * see-through screen to another app's (or task's) window, so the strip
     * can't leave the rest of the screen live.
     */
    override fun aside() {
        moveTaskToBack(true)
    }

    override fun close() {
        if (ui.closing) return
        ui.closing = true
    }

    override fun closed() {
        WebHost.setShown(false)
        finish()
        @Suppress("DEPRECATION")
        overridePendingTransition(0, 0)
    }

    override fun container(c: FrameLayout) {
        container = c
        WebHost.attach(c, this, shown = ui.state != SheetState.Strip)
    }

    // ── What it shows ────────────────────────────────────────────────────────

    /**
     * What the page shows: the chat, the tab, where a message goes
     * ([SheetInfo.destination]), the last reply. Null before the page has
     * said (still loading, or signed out).
     */
    fun shown(done: (SheetInfo?) -> Unit) {
        WebHost.eval("JSON.stringify(window.jarvisSheet || null)") { raw -> done(Sheet.info(raw)) }
    }

    private fun readShown() = shown { info -> if (info != null || ui.info == null) ui.info = info }

    // ── Lifecycle ────────────────────────────────────────────────────────────

    override fun onResume() {
        super.onResume()
        // The home screen or full Jarvis may have had the WebView meanwhile.
        container?.let { WebHost.attach(it, this, shown = ui.state != SheetState.Strip && !ui.closing) }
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
        /** Opens the sheet on [chat], half height, on [tab]. From anywhere: a widget, the launcher, a notification. */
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
