package app.jarvis.launcher.core

import java.text.Normalizer
import java.util.Locale

/**
 * The drawer's one search, over phone apps and Jarvis apps alike. Case and
 * accents don't matter ("reveil" finds "Réveil"). Ranked: the name starts
 * with it, then a word does, then it is anywhere, then the initials
 * ("gm" → "Google Maps").
 */
object Search {
    private val marks = Regex("\\p{Mn}+")

    fun normalize(s: String): String =
        marks.replace(Normalizer.normalize(s, Normalizer.Form.NFD), "").lowercase(Locale.ROOT).trim()

    /** Lower is better; null = no match. */
    fun score(query: String, name: String): Int? {
        val q = normalize(query)
        if (q.isEmpty()) return 0
        val n = normalize(name)
        if (n.startsWith(q)) return 0
        val words = n.split(Regex("[^\\p{L}\\p{N}]+")).filter { it.isNotEmpty() }
        if (words.any { it.startsWith(q) }) return 1
        if (n.contains(q)) return 2
        if (q.length >= 2 && words.joinToString("") { it.take(1) }.startsWith(q)) return 3
        return null
    }

    fun <T> filter(query: String, items: List<T>, name: (T) -> String): List<T> {
        if (normalize(query).isEmpty()) return items.sortedBy { normalize(name(it)) }
        return items.mapNotNull { item -> score(query, name(item))?.let { it to item } }
            .sortedWith(compareBy({ it.first }, { normalize(name(it.second)) }))
            .map { it.second }
    }

    /**
     * Matches only, best first; equal ones keep the order they came in (chats:
     * the most recent first). Nothing typed matches nothing.
     */
    fun <T> ranked(query: String, items: List<T>, name: (T) -> String): List<T> {
        if (normalize(query).isEmpty()) return emptyList()
        return items.mapNotNull { item -> score(query, name(item))?.let { it to item } }
            .sortedBy { it.first }
            .map { it.second }
    }
}
