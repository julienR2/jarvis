package app.jarvis.launcher.core

import org.json.JSONArray
import org.json.JSONObject
import kotlin.math.abs
import kotlin.math.roundToInt

/**
 * What the bar is aimed at (docs/launcher.md, *The bar*): a chat, one of its
 * threads, or ＋ a new thread of it. No aim (null) is ✳, a new chat. The
 * sheet always shows the aim: open, or as the strip above the bar.
 */
data class Aim(
    /** The chat (top level). */
    val chat: String,
    /** The chat's title, its emoji first. */
    val title: String,
    /** The thread aimed at, if any. */
    val thread: String? = null,
    val threadTitle: String? = null,
    /** ＋: the next message starts a thread of [chat]. */
    val newThread: Boolean = false,
    /** The sheet was on the chat's app tab: it opens there again. */
    val onApp: Boolean = false,
) {
    val emoji: String? get() = Emoji.split(title).first
    val name: String get() = Emoji.split(title).second
    /** The conversation a message goes to (a thread is a conversation of its own). */
    val id: String get() = thread ?: chat
    val destination: Destination get() = if (newThread) Destination.NewThread(chat) else Destination.Chat(id)
    /** The sheet's tab for it ([Sheet.path]). */
    val tab: String get() = when {
        thread != null -> "thread:$thread"
        newThread -> "new"
        onApp -> "app"
        else -> "chat"
    }
}

/** A chat or a thread, as the bar lists them: the recent stack, every chat by topic. */
data class ChatRef(
    val id: String,
    /** Its chat: [id] itself, or the chat a thread hangs under. */
    val chat: String,
    /** The chat's title, emoji first. */
    val title: String,
    /** A thread's own title; null for a chat. */
    val threadTitle: String?,
    /** Its topic (a chat's section). */
    val section: String?,
    val updatedAt: Long,
    val unread: Boolean,
) {
    val isThread: Boolean get() = id != chat
    val emoji: String? get() = Emoji.split(title).first
    val name: String get() = Emoji.split(title).second
    fun aim(): Aim = Aim(chat = chat, title = title, thread = id.takeIf { isThread }, threadTitle = threadTitle)
}

data class Topic(val id: String, val name: String)

/** A topic's chats, for the list a held icon opens. [name] null: the chats in no topic. */
data class TopicGroup(val name: String?, val chats: List<ChatRef>)

/** How a press on the bar's icon moves. */
enum class IconMove { Stack, Right, Left }

/** The pure part of the bar's aim: where it sends, what it says, the lists, the icon's gestures. */
object Aiming {
    const val RECENT = 5
    const val THREADS_KEPT = 30

    fun placeholder(aim: Aim?): String = when {
        aim == null -> "New chat…"
        aim.thread != null -> aim.threadTitle?.takeIf { it.isNotBlank() }?.let { "Reply in 🧵 $it…" } ?: "Reply in the thread…"
        aim.name.isBlank() -> "Reply…"
        aim.newThread -> "Start a thread in ${aim.name}…"
        else -> "Tell ${aim.name}…"
    }

    /** The aim that follows what the sheet shows (its tab: the chat, a thread, ＋, the app). */
    fun fromSheet(info: SheetInfo): Aim = Aim(
        chat = info.chat,
        title = info.title,
        thread = info.thread,
        threadTitle = info.threadTitle,
        newThread = info.newThread,
        onApp = info.tab == "app",
    )

    /** A new thread made from ＋ (or a reply that made one): the aim moves onto it. */
    fun onThread(aim: Aim, thread: String): Aim = aim.copy(thread = thread, threadTitle = null, newThread = false, onApp = false)

    /**
     * Where the bar is aimed once a message sent [to] went to conversation
     * [id]: the new chat ✳ made, the thread ＋ started; a chat or thread stays.
     * (A new chat's title comes once the sheet shows it.)
     */
    fun afterSend(aim: Aim?, to: Destination, id: String): Aim? = when (to) {
        Destination.NewChat -> Aim(chat = id, title = "")
        is Destination.NewThread -> if (aim != null && aim.chat == to.parent) onThread(aim, id) else Aim(chat = to.parent, title = "", thread = id)
        is Destination.Chat -> aim
    }

    /**
     * A Jarvis app opened (its tile, *Open app*, the drawer): the sheet on its
     * app tab. [view] `chat` = *Open its chat*, `thread` = *New thread…* (＋).
     */
    fun openApp(app: JarvisApp, view: String? = null): Aim {
        val title = listOfNotNull(app.emoji, app.name).joinToString(" ")
        return when (view) {
            "chat" -> Aim(chat = app.id, title = title)
            "thread" -> Aim(chat = app.id, title = title, newThread = true)
            else -> Aim(chat = app.id, title = title, onApp = true)
        }
    }

    /** A chat found by the drawer's search: the sheet on its chat tab. */
    fun openChat(chat: JarvisChat): Aim = Aim(chat = chat.id, title = listOfNotNull(chat.emoji, chat.name).joinToString(" "))

    /**
     * Chats and threads from `GET /api/conversations` (the list the sidebar
     * loads): chats at the top level, not archived; threads of those chats,
     * not archived, at most [THREADS_KEPT] of the most recent. Most recent first.
     */
    fun refs(json: String): List<ChatRef> {
        val arr = JSONArray(json)
        val rows = (0 until arr.length()).mapNotNull { arr.optJSONObject(it) }
        val chats = HashMap<String, JSONObject>()
        for (c in rows) {
            val id = c.str("id") ?: continue
            if (c.str("parent_id") == null && c.num("archived_at") == 0L) chats[id] = c
        }
        val out = ArrayList<ChatRef>()
        val threads = ArrayList<ChatRef>()
        for (c in rows) {
            val id = c.str("id") ?: continue
            val parent = c.str("parent_id")
            if (parent == null) {
                if (id !in chats) continue
                out += ChatRef(id, id, c.str("title") ?: "", null, c.str("section_id"), c.num("updated_at"), c.num("unread_count") > 0)
            } else {
                val p = chats[parent] ?: continue
                if (c.num("archived_at") != 0L) continue
                threads += ChatRef(id, parent, p.str("title") ?: "", c.str("title") ?: "", p.str("section_id"), c.num("updated_at"), c.num("unread_count") > 0)
            }
        }
        out += threads.sortedByDescending { it.updatedAt }.take(THREADS_KEPT)
        return out.sortedByDescending { it.updatedAt }
    }

    /** The stack: the [RECENT] most recent entries, chats and threads alike, most recent first. */
    fun recent(refs: List<ChatRef>): List<ChatRef> = refs.sortedByDescending { it.updatedAt }.take(RECENT)

    fun isAim(ref: ChatRef, aim: Aim?): Boolean = aim != null && ref.id == aim.id

    /** The icon's dot: a recent entry other than the aim has something unread. */
    fun news(refs: List<ChatRef>, aim: Aim?): Boolean = recent(refs).any { it.unread && !isAim(it, aim) }

    /** The aim's own unread state, as the list last said (the strip's dot). */
    fun unread(refs: List<ChatRef>, aim: Aim?): Boolean = aim != null && refs.any { it.id == aim.id && it.unread }

    /** `GET /api/sections`: the topics, in their own order. */
    fun topics(json: String): List<Topic> {
        val arr = JSONArray(json)
        return (0 until arr.length()).mapNotNull { i ->
            val o = arr.optJSONObject(i) ?: return@mapNotNull null
            Topic(o.str("id") ?: return@mapNotNull null, o.str("name") ?: "")
        }
    }

    /**
     * Every chat by topic, as the sidebar files them: the topics in their
     * order, then the chats in none; the most recent first in each. With a
     * [query], only the chats it finds (Search), in one group.
     */
    fun byTopic(refs: List<ChatRef>, topics: List<Topic>, query: String = ""): List<TopicGroup> {
        val chats = refs.filter { !it.isThread }.sortedByDescending { it.updatedAt }
        if (Search.normalize(query).isNotEmpty()) {
            val found = Search.ranked(query, chats) { it.name }
            return if (found.isEmpty()) emptyList() else listOf(TopicGroup(null, found))
        }
        val known = topics.map { it.id }.toSet()
        val groups = topics.map { t -> TopicGroup(t.name, chats.filter { it.section == t.id }) }
        val rest = TopicGroup(null, chats.filter { it.section == null || it.section !in known })
        return (groups + rest).filter { it.chats.isNotEmpty() }
    }

    // ── The icon's gestures ──────────────────────────────────────────────────

    /** A press that moved past [slop]: up/down = the stack, sideways = right or left. Null: not yet. */
    fun move(dx: Float, dy: Float, slop: Float): IconMove? = when {
        abs(dx) <= slop && abs(dy) <= slop -> null
        abs(dy) >= abs(dx) -> IconMove.Stack
        dx > 0 -> IconMove.Right
        else -> IconMove.Left
    }

    /**
     * The stack's highlighted entry while the finger is [dy] from where the
     * stack rose (up is negative), one entry per [step]: it starts on [from]
     * and goes up the stack (older entries) as the finger goes up.
     */
    fun pick(from: Int, dy: Float, step: Float, size: Int): Int =
        if (size <= 0) -1 else (from + (-dy / step).roundToInt()).coerceIn(0, size - 1)

    // ── Kept on the phone ────────────────────────────────────────────────────

    fun encode(aim: Aim?): String? = aim?.let {
        JSONObject().apply {
            put("chat", it.chat); put("title", it.title)
            put("thread", it.thread ?: JSONObject.NULL); put("threadTitle", it.threadTitle ?: JSONObject.NULL)
            put("newThread", it.newThread); put("onApp", it.onApp)
        }.toString()
    }

    fun decode(json: String?): Aim? = try {
        if (json.isNullOrBlank()) null else JSONObject(json).let { o ->
            Aim(
                chat = o.str("chat") ?: return null,
                title = o.str("title") ?: "",
                thread = o.str("thread"),
                threadTitle = o.str("threadTitle"),
                newThread = o.optBoolean("newThread"),
                onApp = o.optBoolean("onApp"),
            )
        }
    } catch (_: Exception) {
        null
    }

    fun refsToCache(refs: List<ChatRef>): String = JSONArray().apply {
        refs.forEach {
            put(JSONObject().apply {
                put("id", it.id); put("chat", it.chat); put("title", it.title)
                put("threadTitle", it.threadTitle ?: JSONObject.NULL); put("section", it.section ?: JSONObject.NULL)
                put("updatedAt", it.updatedAt); put("unread", it.unread)
            })
        }
    }.toString()

    fun refsFromCache(json: String?): List<ChatRef> = try {
        if (json.isNullOrBlank()) emptyList() else JSONArray(json).let { arr ->
            (0 until arr.length()).mapNotNull { i ->
                val o = arr.optJSONObject(i) ?: return@mapNotNull null
                val id = o.str("id") ?: return@mapNotNull null
                ChatRef(id, o.str("chat") ?: id, o.str("title") ?: "", o.str("threadTitle"), o.str("section"), o.optLong("updatedAt"), o.optBoolean("unread"))
            }
        }
    } catch (_: Exception) {
        emptyList()
    }

    fun topicsToCache(topics: List<Topic>): String =
        JSONArray().apply { topics.forEach { put(JSONObject().put("id", it.id).put("name", it.name)) } }.toString()

    fun topicsFromCache(json: String?): List<Topic> = try {
        if (json.isNullOrBlank()) emptyList() else topics(json)
    } catch (_: Exception) {
        emptyList()
    }

    private fun JSONObject.str(k: String): String? = if (!has(k) || isNull(k)) null else optString(k)
    private fun JSONObject.num(k: String): Long = if (!has(k) || isNull(k)) 0 else optLong(k)
}
