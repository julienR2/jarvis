package app.jarvis.launcher.core

import org.json.JSONObject
import java.net.URLEncoder
import kotlin.math.abs

/**
 * Where the sheet stands (docs/launcher.md, *The sheet*). Ordered top to
 * bottom. [Down]: the launcher's card is closed (the bar stays aimed);
 * `SheetActivity` shows its one-line strip.
 */
enum class SheetState { Full, Half, Down }

/** What the sheet's page says it shows (`window.jarvisSheet`, frontend ChatView's `?view=sheet`). */
data class SheetInfo(
    val chat: String,
    val title: String,
    /** The tab shown: `chat`, `app`, `thread:<id>`, `thread:new`, a document's id. */
    val tab: String,
    val thread: String?,
    val threadTitle: String?,
    /** ＋ is shown: what the bar sends starts a new thread of [chat]. */
    val newThread: Boolean,
    /** Where a message goes: the thread shown, else the chat. */
    val target: String,
    /** The last reply there, on one line. */
    val last: String,
    val unread: Boolean,
) {
    val emoji: String? get() = Emoji.split(title).first
    val name: String get() = Emoji.split(title).second
    /** Where the bar sends while the sheet shows this. */
    val destination: Destination get() = if (newThread) Destination.NewThread(chat) else Destination.Chat(target)
}

/** The pure part of the sheet: its address, its snapping, back. */
object Sheet {
    /** A flick, in px per second, changes the state whatever the distance. */
    const val FLICK = 1500f

    /**
     * The chat page in the sheet's mode. [tab]: null or `chat` = the chat,
     * `app` = its app, `new` = ＋ a new thread, `thread:<id>` = that thread.
     */
    fun path(chat: String, tab: String? = null): String {
        val base = "/c/${enc(chat)}?view=sheet"
        return when {
            tab == null -> base
            tab == "chat" || tab == "app" -> "$base&tab=$tab"
            tab == "new" || tab == "thread:new" -> "$base&thread=new"
            tab.startsWith("thread:") -> "$base&thread=${enc(tab.removePrefix("thread:"))}"
            else -> base
        }
    }

    private fun enc(s: String) = URLEncoder.encode(s, "UTF-8")

    /**
     * The sheet's top, in px from the top of the screen, for [state]: full
     * just under [fullTop] (the status bar), half at mid-screen, down below
     * the screen (`SheetActivity`'s frame is put away, its strip shows instead).
     */
    fun top(state: SheetState, screen: Float, fullTop: Float): Float = when (state) {
        SheetState.Full -> fullTop
        SheetState.Half -> screen * 0.5f
        SheetState.Down -> screen
    }

    /**
     * Where the sheet goes when a drag that started in [from] lets go at [top]
     * moving at [velocity] (px/s, down is positive): a flick moves one state
     * on, past a quarter of the way to the next state it changes; it lands on
     * the nearest state that way, so a long drag can skip one.
     */
    fun settle(from: SheetState, top: Float, velocity: Float, screen: Float, fullTop: Float): SheetState =
        settleAmong(from, top, velocity, SheetState.entries.map { top(it, screen, fullTop) })

    /** [settle], for any resting tops, one per state, top to bottom (the launcher's panel: [panelTop]). */
    fun settleAmong(from: SheetState, top: Float, velocity: Float, tops: List<Float>): SheetState {
        val order = SheetState.entries
        val i = order.indexOf(from)
        val nearest = tops.indices.minBy { abs(tops[it] - top) }
        val down = i + 1 <= order.lastIndex
        val up = i - 1 >= 0
        return when {
            velocity > FLICK && down -> order[maxOf(nearest, i + 1)]
            velocity < -FLICK && up -> order[minOf(nearest, i - 1)]
            down && top > tops[i] + (tops[i + 1] - tops[i]) / 4 -> order[maxOf(nearest, i + 1)]
            up && top < tops[i] - (tops[i] - tops[i - 1]) / 4 -> order[minOf(nearest, i - 1)]
            else -> from
        }
    }

    /**
     * The launcher's panel (docs/launcher.md, *The sheet*): a card standing on
     * the home screen's bar, its bottom edge at [bottom] (just above the bar).
     * Its top for [state]: full just under [fullTop], half at mid-screen (at
     * least [minHalf] tall), down at [bottom] itself (no height: closed).
     */
    fun panelTop(state: SheetState, screen: Float, fullTop: Float, bottom: Float, minHalf: Float): Float = when (state) {
        SheetState.Full -> fullTop
        SheetState.Half -> minOf(screen * 0.5f, bottom - minHalf).coerceAtLeast(fullTop)
        SheetState.Down -> bottom
    }

    /** Back: full → half → down → gone (null: `SheetActivity`'s ✕; the launcher's card is closed by then). */
    fun back(state: SheetState): SheetState? = when (state) {
        SheetState.Full -> SheetState.Half
        SheetState.Half -> SheetState.Down
        SheetState.Down -> null
    }

    /** `SheetActivity`'s strip let go after a sideways drag of [dx] at [velocity]: swiped away (= ✕)? */
    fun swipedAway(dx: Float, velocity: Float, width: Float): Boolean =
        abs(dx) > width / 3 || (abs(velocity) > FLICK && abs(dx) > width / 12 && (velocity > 0) == (dx > 0))

    /** The page's `JSON.stringify(window.jarvisSheet)`, as evaluateJavascript hands it back (a JSON string of it). */
    fun info(raw: String?): SheetInfo? = try {
        if (raw == null || raw == "null") null
        else {
            val json = if (raw.startsWith("\"")) org.json.JSONArray("[$raw]").getString(0) else raw
            val o = JSONObject(json)
            val chat = o.optString("chat")
            if (chat.isEmpty()) null else SheetInfo(
                chat = chat,
                title = o.optString("title"),
                tab = o.optString("tab", "chat"),
                thread = o.optString("thread").takeIf { it.isNotEmpty() && !o.isNull("thread") },
                threadTitle = o.optString("threadTitle").takeIf { it.isNotEmpty() && !o.isNull("threadTitle") },
                newThread = o.optBoolean("newThread"),
                target = o.optString("target").ifEmpty { chat },
                last = o.optString("last"),
                unread = o.optBoolean("unread"),
            )
        }
    } catch (_: Exception) {
        null
    }
}
