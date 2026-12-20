package app.jarvis.launcher

import android.content.Context
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.graphics.ImageBitmap
import app.jarvis.launcher.core.Aiming
import app.jarvis.launcher.core.Checksum
import app.jarvis.launcher.core.HomeLayout
import app.jarvis.launcher.core.ItemKey
import app.jarvis.launcher.core.JarvisApp
import app.jarvis.launcher.core.JarvisApps
import app.jarvis.launcher.core.JarvisChat
import app.jarvis.launcher.core.ServedVersion
import app.jarvis.launcher.core.Urls
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File
import java.net.HttpURLConnection
import java.net.URL

/** Something on the home screen, the dock or in the drawer. */
sealed interface Entry {
    val key: String
    val name: String
}

data class PhoneEntry(val app: PhoneApp) : Entry {
    override val key get() = app.key
    override val name get() = app.name
}

data class JarvisEntry(val app: JarvisApp) : Entry {
    override val key get() = app.key
    override val name get() = app.name
}

/** A folder on the home screen, with what it holds that is still there. */
data class FolderEntry(override val key: String, val title: String, val items: List<Entry>) : Entry {
    override val name get() = title.ifBlank { "Folder" }
}

/**
 * The home screen's state. Jarvis owns the content (which apps, their names,
 * emoji and counts), the phone owns the layout (docs/launcher.md, principle 3).
 * Everything here works from the cache when Jarvis doesn't answer.
 */
class HomeModel(context: Context, private val scope: CoroutineScope) {
    private val store = Store(context).also { Aimed.load(context) }
    val phone = PhoneApps(context)

    var instance by mutableStateOf(store.instance)
        private set
    var jarvisApps by mutableStateOf(JarvisApps.fromCache(store.appsCache))
        private set
    /** The chats without an app, most recent first: the drawer's search finds them. */
    var jarvisChats by mutableStateOf(JarvisApps.chatsFromCache(store.chatsCache))
        private set
    var phoneApps by mutableStateOf<List<PhoneApp>>(emptyList())
        private set
    /** The shortcuts apps pinned to the home screen (a site from the browser…). */
    var shortcuts by mutableStateOf<List<PhoneApp>>(emptyList())
        private set
    var layout by mutableStateOf(store.layout ?: HomeLayout())
        private set
    /** null until the first answer (or failure) since the launcher started. */
    var reachable by mutableStateOf<Boolean?>(null)
        private set
    /** Jarvis answered, but not to this phone's login: it has to sign in, in the WebView. */
    var signedOut by mutableStateOf(store.token == null)
        private set
    var update by mutableStateOf<ServedVersion?>(null)
        private set
    /** While an update downloads: what the banner says instead of "Update available". */
    var updateProgress by mutableStateOf<String?>(null)
        private set

    private var jarvisJob: Job? = null

    fun api() = instance?.let { JarvisApi(it, store.token) }

    fun useInstance(url: String) {
        if (url != store.instance) {
            store.instance = url
            jarvisApps = emptyList()
            jarvisChats = emptyList()
            Aimed.reset()
            // Another instance's apps have no meaning here.
            editLayout { l -> l.retain { !ItemKey.isJarvis(it) } }
        }
        instance = url
        signedOut = store.token == null
        reachable = null
    }

    /** The WebView's page has a (new) login, or lost it. */
    fun onToken(token: String?) {
        if (token == store.token) return
        store.token = token
        signedOut = token == null
        if (token != null) refreshJarvis(force = true)
    }

    fun entry(key: String): Entry? = when {
        ItemKey.isFolder(key) -> layout.folders[key]?.let { f -> FolderEntry(key, f.name, f.items.mapNotNull(::entry)) }
        ItemKey.isJarvis(key) -> jarvisApps.firstOrNull { it.key == key }?.let(::JarvisEntry)
        ItemKey.isShortcut(key) -> shortcuts.firstOrNull { it.key == key }?.let(::PhoneEntry)
        else -> phoneApps.firstOrNull { it.key == key }?.let(::PhoneEntry)
    }

    fun icon(app: PhoneApp): ImageBitmap? = phone.icon(app)

    fun editLayout(change: (HomeLayout) -> HomeLayout) {
        val next = change(layout)
        if (next != layout) {
            layout = next
            store.layout = next
        }
    }

    private var lastRefresh = 0L

    /**
     * Each time the home screen is shown, at most every [REFRESH_EVERY_MS]
     * unless [force]d (after Jarvis was open, a message sent, a retry): coming
     * back home many times a minute shouldn't each cost a request.
     */
    fun refreshJarvis(force: Boolean = false, done: (Boolean) -> Unit = {}) {
        val api = api() ?: return done(false)
        val now = android.os.SystemClock.elapsedRealtime()
        if (!force && lastRefresh != 0L && now - lastRefresh < REFRESH_EVERY_MS) return done(reachable != false)
        lastRefresh = now
        jarvisJob?.cancel()
        jarvisJob = scope.launch {
            when (val r = api.conversations()) {
                is ApiResult.Ok -> {
                    val apps = try { JarvisApps.fromConversations(r.body) } catch (_: Exception) { null }
                    reachable = true
                    if (apps != null) {
                        signedOut = false
                        jarvisApps = apps
                        store.appsCache = JarvisApps.toCache(apps)
                        try { JarvisApps.chatsFromConversations(r.body) } catch (_: Exception) { null }?.let {
                            jarvisChats = it
                            store.chatsCache = JarvisApps.chatsToCache(it)
                        }
                        // The bar's lists come from the same answer: the recent stack, every chat by topic.
                        try { Aiming.refs(r.body) } catch (_: Exception) { null }?.let(Aimed::keep)
                        val ids = apps.map { it.key }.toSet()
                        editLayout { l -> l.retain { !ItemKey.isJarvis(it) || it in ids } }
                    }
                    done(true)
                }
                ApiResult.SignedOut -> {
                    // No token yet counts as signed out without asking the server anything.
                    signedOut = true
                    if (store.token != null) reachable = true
                    done(true)
                }
                is ApiResult.Unreachable -> {
                    reachable = false
                    done(false)
                }
                is ApiResult.Failed -> {
                    reachable = true
                    done(true)
                }
            }
        }
    }

    fun refreshPhone() {
        scope.launch {
            val (apps, pinned) = withContext(Dispatchers.Default) { phone.load() to phone.pinned() }
            phoneApps = apps
            if (pinned != null) shortcuts = pinned
            if (store.layout == null) {
                // First run: the phone's own dialer, messages, mail, browser and camera in the dock.
                val dock = withContext(Dispatchers.Default) { phone.defaultDock(apps) }
                layout = HomeLayout(dock = dock)
                store.layout = layout
            } else {
                val keys = apps.map { it.key }.toSet()
                // Not yet accepted ones are about to be added: kept.
                val pinnedKeys = pinned?.map { it.key }?.toSet()?.plus(store.peekPinned())
                editLayout { l -> l.retainPhone(keys, pinnedKeys) }
            }
        }
    }

    /** Shortcuts pinned while the home screen was away: into the first free cells from [page] on. */
    fun placePinned(page: Int) {
        val keys = store.takePinned()
        if (keys.isEmpty()) return
        editLayout { l -> keys.fold(l) { acc, k -> acc.add(k, page) } }
        refreshPhone()
    }

    /** The served version, compared with this APK's. [force]: at start; otherwise once a day. */
    fun checkUpdate(force: Boolean) {
        val api = api() ?: return
        val now = System.currentTimeMillis()
        if (!force && !ServedVersion.due(store.lastUpdateCheck, now)) return
        scope.launch {
            val r = api.version()
            if (r !is ApiResult.Ok) return@launch
            store.lastUpdateCheck = now
            val v = ServedVersion.parse(r.body, instance ?: return@launch) ?: return@launch
            store.appsOrigin = v.appsOrigin
            update = v.takeIf { it.isNewerThan(BuildConfig.VERSION_CODE) }
        }
    }

    /**
     * The served APK, downloaded into the cache and checked against the
     * version file's checksum. Null when it didn't come, or isn't the file
     * the instance described.
     */
    suspend fun downloadUpdate(v: ServedVersion, dir: File): File? = withContext(Dispatchers.IO) {
        dir.mkdirs()
        dir.listFiles()?.forEach { it.delete() }
        val file = File(dir, "jarvis-launcher-${v.versionCode}.apk")
        try {
            val c = URL(v.apkUrl).openConnection() as HttpURLConnection
            c.connectTimeout = 10_000
            c.readTimeout = 30_000
            try {
                if (c.responseCode != 200) return@withContext null
                val total = c.contentLengthLong
                var done = 0L
                var shown = -1
                c.inputStream.use { input ->
                    file.outputStream().use { out ->
                        val buf = ByteArray(64 * 1024)
                        while (true) {
                            val n = input.read(buf)
                            if (n < 0) break
                            out.write(buf, 0, n)
                            done += n
                            val pct = if (total > 0) (done * 100 / total).toInt() else -1
                            if (pct != shown) {
                                shown = pct
                                withContext(Dispatchers.Main) {
                                    updateProgress = if (pct >= 0) "Downloading the update… $pct%" else "Downloading the update…"
                                }
                            }
                        }
                    }
                }
            } finally {
                c.disconnect()
            }
            val sum = file.inputStream().use { Checksum.sha256Hex(it) }
            if (!Checksum.matches(v.sha256, sum)) {
                file.delete()
                return@withContext null
            }
            file
        } catch (_: Exception) {
            file.delete()
            null
        } finally {
            withContext(Dispatchers.Main) { updateProgress = null }
        }
    }

    /** "Copy app link": the link Jarvis's own menu copies, minted with the owner's login. */
    suspend fun appLink(app: JarvisApp): String? {
        val api = api() ?: return null
        val base = instance ?: return null
        if (store.appsOrigin == null) {
            (api.version() as? ApiResult.Ok)?.let { ServedVersion.parse(it.body, base)?.let { v -> store.appsOrigin = v.appsOrigin } }
        }
        val r = api.appToken(app.id) as? ApiResult.Ok ?: return null
        val token = JarvisApps.parseAppToken(r.body) ?: return null
        return Urls.appLink(base, store.appsOrigin, app.appPath, token)
    }

    companion object {
        const val REFRESH_EVERY_MS = 30_000L
    }
}
