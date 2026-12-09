package app.jarvis.launcher.core

/**
 * A chat's title starts with its emoji ("✉️ Mail"). The tile shows the emoji
 * big and the name without it. Done by code point rather than with
 * \p{Extended_Pictographic}, which the JVM's regex (unit tests) lacks.
 */
object Emoji {
    private fun isPictographic(cp: Int): Boolean = when (cp) {
        in 0x1F000..0x1FAFF, // most emoji, flags' regional indicators, skin tones
        in 0x2600..0x27BF, // misc symbols, dingbats (☀ ✅ ✉ ❤)
        in 0x2300..0x23FF, // ⌚ ⏰
        in 0x2B00..0x2BFF, // ⬆ ⭐
        in 0x2190..0x21FF, // arrows
        in 0x25A0..0x25FF, // geometric shapes (▶ ◀ ◻)
        in 0x2900..0x297F,
        0x00A9, 0x00AE, 0x203C, 0x2049, 0x2122, 0x2139, 0x24C2, 0x3030, 0x303D, 0x3297, 0x3299 -> true
        else -> false
    }

    /** What may continue an emoji: variation selector, ZWJ, keycap, tags. */
    private fun isJoining(cp: Int): Boolean =
        cp == 0xFE0F || cp == 0xFE0E || cp == 0x200D || cp == 0x20E3 || cp in 0xE0020..0xE007F

    /** (emoji or null, name). A title that is only an emoji keeps it as its name. */
    fun split(title: String): Pair<String?, String> {
        val s = title.trim()
        var i = 0
        var afterZwj = false
        while (i < s.length) {
            val cp = s.codePointAt(i)
            val ok = if (i == 0) isPictographic(cp) else isPictographic(cp) || isJoining(cp) || afterZwj
            if (!ok) break
            afterZwj = cp == 0x200D
            i += Character.charCount(cp)
        }
        if (i == 0) return null to s
        val emoji = s.substring(0, i)
        val name = s.substring(i).trim()
        return emoji to name.ifEmpty { s }
    }
}
