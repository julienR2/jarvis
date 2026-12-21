package app.jarvis.launcher.core

/** The last reply the app has seen in a conversation (a chat or a thread), on one line. */
data class LastReply(val id: String, val text: String)

/**
 * What the home-screen widget shows (docs/launcher.md, *Launcher or just an
 * app*): the bar's aim and the last reply there. [emoji] null and [initial]
 * null: Jarvis's mark (✳, a new chat).
 */
data class BarLine(
    val emoji: String?,
    val initial: String?,
    val title: String,
    /** The last reply there, else what the bar's field would say. */
    val sub: String,
    /** A recent entry other than the aim has news (the bar icon's dot). */
    val news: Boolean,
)

object BarLines {
    fun of(aim: Aim?, refs: List<ChatRef>, last: LastReply?): BarLine {
        val news = Aiming.news(refs, aim)
        if (aim == null) return BarLine(null, null, "Jarvis", Aiming.placeholder(null), news)
        val name = aim.name.ifBlank { "New chat" }
        val title = aim.threadTitle?.takeIf { it.isNotBlank() }?.let { "$name › $it" } ?: name
        val sub = last?.takeIf { it.id == aim.id && !aim.newThread }?.text?.takeIf { it.isNotBlank() }
            ?: Aiming.placeholder(aim)
        // As the bar's icon: the emoji, else the initial, else 💬 (not titled yet).
        val initial = if (aim.emoji == null) aim.name.take(1).uppercase().ifEmpty { "💬" } else null
        return BarLine(aim.emoji, initial, title, sub, news)
    }

    /**
     * A reply worth keeping for the widget: the page's last line, for the
     * conversation a message there goes to, without the reply's note markers.
     */
    fun reply(info: SheetInfo): LastReply? =
        info.last.replace(NOTE, "").trim().takeIf { it.isNotEmpty() }?.let { LastReply(info.target, it) }

    private val NOTE = Regex("""\[note:\d+\]\s*""")
}
