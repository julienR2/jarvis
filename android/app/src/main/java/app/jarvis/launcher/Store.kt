package app.jarvis.launcher

import android.content.Context
import app.jarvis.launcher.core.HomeLayout

/** What the launcher keeps on the phone: the instance, its login, the cached app list, the layout. */
class Store(context: Context) {
    private val p = context.applicationContext.getSharedPreferences("jarvis", Context.MODE_PRIVATE)

    /** The instance's address, normalized (core.Urls). Null until the first run asked for it. */
    var instance: String?
        get() = p.getString("instance", null)
        set(v) {
            val e = p.edit().putString("instance", v)
            // Another instance: another login, other apps.
            if (v != instance) e.remove("token").remove("apps").remove("chats").remove("appsOrigin").remove("aim").remove("refs").remove("topics").remove("lastReply")
            e.apply()
        }

    /**
     * The owner's session token, read from the page's localStorage once they
     * have logged in inside the WebView: the native side calls the same API
     * the sidebar does, with the same login.
     */
    var token: String?
        get() = p.getString("token", null)
        set(v) = p.edit().putString("token", v).apply()

    var appsCache: String?
        get() = p.getString("apps", null)
        set(v) = p.edit().putString("apps", v).apply()

    /** The other chats, for the drawer's search. */
    var chatsCache: String?
        get() = p.getString("chats", null)
        set(v) = p.edit().putString("chats", v).apply()

    /** What the bar is aimed at (core.Aiming.encode); none = ✳. */
    var aim: String?
        get() = p.getString("aim", null)
        set(v) = p.edit().putString("aim", v).apply()

    /** Chats and recent threads, for the bar's lists (core.Aiming.refsToCache). */
    var refsCache: String?
        get() = p.getString("refs", null)
        set(v) = p.edit().putString("refs", v).apply()

    /** The last reply seen where the bar is aimed, for the home-screen widget (`id\ntext`). */
    var lastReply: String?
        get() = p.getString("lastReply", null)
        set(v) = p.edit().putString("lastReply", v).apply()

    /** The topics, for the list a held icon opens. */
    var topicsCache: String?
        get() = p.getString("topics", null)
        set(v) = p.edit().putString("topics", v).apply()

    var appsOrigin: String?
        get() = p.getString("appsOrigin", null)
        set(v) = p.edit().putString("appsOrigin", v).apply()

    var layout: HomeLayout?
        get() = HomeLayout.decode(p.getString("layout", null))
        set(v) = p.edit().putString("layout", v?.encode()).apply()

    /**
     * Shortcuts accepted while the home screen wasn't showing (PinShortcutActivity),
     * put on it when it next shows.
     */
    fun addPinned(key: String) = p.edit().putString("pinned", (peekPinned() + key).joinToString("\n")).apply()

    fun takePinned(): List<String> = peekPinned().also { if (it.isNotEmpty()) p.edit().remove("pinned").apply() }

    fun peekPinned(): List<String> = p.getString("pinned", null)?.split('\n')?.filter { it.isNotEmpty() }.orEmpty()

    /** What was typed in the home bar and not sent yet. */
    var draft: String?
        get() = p.getString("draft", null)
        set(v) = p.edit().putString("draft", v).apply()

    var lastUpdateCheck: Long
        get() = p.getLong("lastUpdateCheck", 0)
        set(v) = p.edit().putLong("lastUpdateCheck", v).apply()
}
