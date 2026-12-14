package app.jarvis.launcher.core

import org.json.JSONArray
import org.json.JSONObject

/**
 * An app the launcher opened (docs/launcher.md, "App launches"). [at] is the
 * phone's local time with its offset, so its first ten characters are the day
 * it happened, as the owner lived it.
 */
data class Launch(val pkg: String, val label: String, val at: String) {
    val day: String get() = at.take(10)

    fun toJson(): JSONObject = JSONObject().put("package", pkg).put("label", label).put("at", at)

    companion object {
        fun fromJson(o: JSONObject) = Launch(o.optString("package"), o.optString("label"), o.optString("at"))
    }
}

/**
 * The launches not sent yet. A finished day goes to the instance in one
 * request and leaves the phone once it is accepted; today's stay until
 * tomorrow.
 */
object LaunchLog {
    /** Kept on the phone at most, should the instance stay out of reach for weeks. */
    const val MAX = 3000

    fun add(log: List<Launch>, launch: Launch): List<Launch> = (log + launch).takeLast(MAX)

    /** The finished days still on the phone, oldest first, each with its launches. */
    fun finishedDays(log: List<Launch>, today: String): List<Pair<String, List<Launch>>> =
        log.filter { it.day < today }.groupBy { it.day }.toSortedMap().toList()

    fun withoutDay(log: List<Launch>, day: String): List<Launch> = log.filter { it.day != day }

    /** The body of `POST /api/launcher/launches`. */
    fun dayJson(day: String, launches: List<Launch>): JSONObject =
        JSONObject().put("day", day).put("launches", JSONArray(launches.map { it.toJson() }))

    fun toJson(log: List<Launch>): String = JSONArray(log.map { it.toJson() }).toString()

    fun fromJson(s: String?): List<Launch> = try {
        val a = JSONArray(s ?: "[]")
        List(a.length()) { Launch.fromJson(a.getJSONObject(it)) }.filter { it.pkg.isNotEmpty() && it.day.length == 10 }
    } catch (_: Exception) {
        emptyList()
    }
}
