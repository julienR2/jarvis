package app.jarvis.launcher

import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.webkit.WebChromeClient
import android.widget.FrameLayout
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.viewinterop.AndroidView
import app.jarvis.launcher.ui.JarvisTheme
import app.jarvis.launcher.ui.SetupScreen
import app.jarvis.launcher.ui.Unreachable
import app.jarvis.launcher.web.WebHost
import app.jarvis.launcher.web.WebPickers

/**
 * "Jarvis": the full Jarvis in the warm WebView, as an app of its own — an
 * icon to place anywhere, and the target for the power-button double-press.
 * Back goes back in the page's history, then leaves.
 */
class JarvisActivity : ComponentActivity(), WebHost.Host {
    private lateinit var store: Store
    private lateinit var pickers: WebPickers
    private var container: FrameLayout? = null
    private var instance by mutableStateOf<String?>(null)

    override val activity get() = this

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        store = Store(this)
        pickers = WebPickers(this)
        instance = store.instance
        instance?.let { WebHost.prepare(this, it) }

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (instance != null && WebHost.canGoBack()) WebHost.goBack() else finish()
            }
        })

        setContent {
            JarvisTheme {
                val url = instance
                if (url == null) {
                    SetupScreen(initial = null, onDone = {
                        store.instance = it
                        WebHost.prepare(this, it)
                        instance = it
                    })
                } else {
                    Box(Modifier.fillMaxSize().background(MaterialTheme.colorScheme.background).safeDrawingPadding()) {
                        AndroidView(
                            factory = { ctx -> FrameLayout(ctx).also { container = it; WebHost.attach(it, this@JarvisActivity) } },
                            modifier = Modifier.fillMaxSize(),
                        )
                        WebHost.loadError?.let { Unreachable(it, onRetry = { WebHost.reload() }) }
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

    /** `EXTRA_PATH`: open that route (the launcher's bar and tiles use it when it isn't the home). */
    private fun handleIntent(intent: Intent?) {
        val path = intent?.getStringExtra(EXTRA_PATH) ?: return
        if (instance != null) WebHost.go(path)
    }

    override fun onResume() {
        super.onResume()
        // The home screen may have had it meanwhile.
        container?.let { WebHost.attach(it, this) }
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
    override fun pickFiles(params: WebChromeClient.FileChooserParams, done: (Array<android.net.Uri>?) -> Unit) = pickers.pickFiles(params, done)
    override fun openExternal(uri: Uri) = openOutside(this, uri)
    override fun onToken(token: String?) {
        if (token != store.token) store.token = token
    }

    companion object {
        const val EXTRA_PATH = "path"
    }
}

/** A link that isn't Jarvis's: the browser, or whatever app handles it. */
fun openOutside(activity: android.app.Activity, uri: Uri) {
    val intent = if (uri.scheme == "intent") {
        try { Intent.parseUri(uri.toString(), Intent.URI_INTENT_SCHEME).apply { selector = null; component = null } } catch (_: Exception) { return }
    } else {
        Intent(Intent.ACTION_VIEW, uri)
    }
    intent.addCategory(Intent.CATEGORY_BROWSABLE)
    try {
        activity.startActivity(intent)
    } catch (_: ActivityNotFoundException) {
        Toast.makeText(activity, "No app can open this link", Toast.LENGTH_SHORT).show()
    }
}
