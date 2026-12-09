package app.jarvis.launcher.core

import org.json.JSONArray
import org.json.JSONObject

/** How an item on the home screen is named in the stored layout. */
object ItemKey {
    fun phone(pkg: String, cls: String) = "p:$pkg/$cls"
    fun jarvis(id: String) = "j:$id"
    fun isJarvis(key: String) = key.startsWith("j:")
    fun jarvisId(key: String): String? = if (isJarvis(key)) key.removePrefix("j:") else null
    fun phonePackage(key: String): String? = if (key.startsWith("p:")) key.removePrefix("p:").substringBefore('/') else null
}

/**
 * Where things sit on the home screen, stored on the phone (principle 3):
 * the curated grid, in order, and the dock's five slots. Items are keys
 * ([ItemKey]); an item is in one place at most.
 */
data class HomeLayout(
    val grid: List<String> = emptyList(),
    val dock: List<String?> = List(DOCK) { null },
) {
    init {
        require(dock.size == DOCK)
    }

    operator fun contains(key: String) = key in grid || key in dock

    private fun without(key: String) = HomeLayout(grid - key, dock.map { if (it == key) null else it })

    /** Onto the grid at [at] (end when null); moved there if it was elsewhere. */
    fun addToGrid(key: String, at: Int? = null): HomeLayout {
        val base = without(key)
        val i = (at ?: base.grid.size).coerceIn(0, base.grid.size)
        return base.copy(grid = base.grid.toMutableList().apply { add(i, key) })
    }

    /**
     * Into dock slot [slot]. What was there swaps into the dragged item's old
     * place when it came from the dock, else goes to the end of the grid.
     */
    fun putInDock(key: String, slot: Int): HomeLayout {
        require(slot in 0 until DOCK)
        val from = dock.indexOf(key)
        val occupant = dock[slot]
        if (occupant == key) return this
        var base = without(key)
        val newDock = base.dock.toMutableList()
        newDock[slot] = key
        if (occupant != null) {
            if (from >= 0) newDock[from] = occupant
            else base = base.copy(grid = base.grid - occupant + occupant)
        }
        return base.copy(dock = newDock)
    }

    /** Into the first free dock slot; null when the dock is full. */
    fun putInDock(key: String): HomeLayout? {
        if (key in dock) return this
        val free = dock.indexOf(null)
        return if (free < 0) null else putInDock(key, free)
    }

    fun remove(key: String): HomeLayout = without(key)

    /** Drops what [keep] refuses (an uninstalled app, a deleted Jarvis app). */
    fun retain(keep: (String) -> Boolean): HomeLayout =
        HomeLayout(grid.filter(keep), dock.map { if (it != null && keep(it)) it else null })

    fun encode(): String = JSONObject().apply {
        put("v", 1)
        put("grid", JSONArray(grid))
        put("dock", JSONArray().apply { dock.forEach { put(it ?: JSONObject.NULL) } })
    }.toString()

    companion object {
        const val DOCK = 5

        fun decode(json: String?): HomeLayout? {
            if (json.isNullOrBlank()) return null
            return try {
                val o = JSONObject(json)
                val g = o.optJSONArray("grid") ?: JSONArray()
                val d = o.optJSONArray("dock") ?: JSONArray()
                val grid = (0 until g.length()).mapNotNull { g.optString(it).takeIf { s -> s.isNotEmpty() } }.distinct()
                val dock = (0 until DOCK).map { i -> if (i < d.length() && !d.isNull(i)) d.optString(i).takeIf { it.isNotEmpty() } else null }
                // One place per item, even if the stored file says otherwise.
                val seen = HashSet<String>()
                val cleanDock = dock.map { k -> if (k != null && seen.add(k)) k else null }
                HomeLayout(grid.filter { seen.add(it) }, cleanDock)
            } catch (_: Exception) {
                null
            }
        }
    }
}
