package app.jarvis.launcher.core

import org.json.JSONArray
import org.json.JSONObject

/** How an item on the home screen is named in the stored layout. */
object ItemKey {
    fun phone(pkg: String, cls: String) = "p:$pkg/$cls"
    fun jarvis(id: String) = "j:$id"
    fun folder(n: Int) = "f:$n"
    fun isFolder(key: String) = key.startsWith("f:")
    fun isJarvis(key: String) = key.startsWith("j:")
    fun jarvisId(key: String): String? = if (isJarvis(key)) key.removePrefix("j:") else null
    fun phonePackage(key: String): String? = if (key.startsWith("p:")) key.removePrefix("p:").substringBefore('/') else null

    /** A shortcut an app pinned to the home screen (a site from the browser's "Add to Home screen"…). */
    fun shortcut(pkg: String, id: String) = "s:$pkg/$id"
    fun isShortcut(key: String) = key.startsWith("s:")

    /** The package and id of a [shortcut] key (the id may hold a slash; a package can't). */
    fun shortcutParts(key: String): Pair<String, String>? {
        if (!isShortcut(key)) return null
        val rest = key.removePrefix("s:")
        val slash = rest.indexOf('/')
        return if (slash <= 0 || slash == rest.lastIndex) null else rest.substring(0, slash) to rest.substring(slash + 1)
    }
}

/** A spot on the home screen. */
sealed interface Spot {
    data class Cell(val page: Int, val index: Int) : Spot
    data class Dock(val slot: Int) : Spot
}

/** A folder on the home screen: its name and what it holds, in order (two items at least). */
data class Folder(val name: String, val items: List<String>)

/**
 * Where things sit on the home screen, stored on the phone (principle 3):
 * pages of [CELLS] cells ([COLUMNS] × [ROWS]), each empty or holding an item,
 * and the dock's [DOCK] slots. An item is in one place at most: a cell, a
 * slot, or one of the [folders] (whose key, [ItemKey.folder], sits in a cell
 * or a slot like any item). A folder never holds another folder.
 */
data class HomeLayout(
    val pages: List<List<String?>> = listOf(emptyPage()),
    val dock: List<String?> = List(DOCK) { null },
    val folders: Map<String, Folder> = emptyMap(),
) {
    init {
        require(dock.size == DOCK)
        require(pages.isNotEmpty() && pages.all { it.size == CELLS })
    }

    /** On the home screen: in a cell, a slot or a folder. */
    operator fun contains(key: String) = find(key) != null || folderOf(key) != null

    /** The folder holding [key], if any. */
    fun folderOf(key: String): String? = folders.entries.firstOrNull { key in it.value.items }?.key

    fun find(key: String): Spot? {
        dock.indexOf(key).takeIf { it >= 0 }?.let { return Spot.Dock(it) }
        pages.forEachIndexed { p, cells -> cells.indexOf(key).takeIf { it >= 0 }?.let { return Spot.Cell(p, it) } }
        return null
    }

    fun at(spot: Spot): String? = when (spot) {
        is Spot.Dock -> dock.getOrNull(spot.slot)
        is Spot.Cell -> pages.getOrNull(spot.page)?.getOrNull(spot.index)
    }

    /** Every item on the pages (folders as one), page by page, in reading order. */
    val gridItems: List<String> get() = pages.flatten().filterNotNull()

    private fun set(spot: Spot, key: String?): HomeLayout = when (spot) {
        is Spot.Dock -> copy(dock = dock.toMutableList().also { it[spot.slot] = key })
        is Spot.Cell -> copy(pages = pages.mapIndexed { p, cells -> if (p == spot.page) cells.toMutableList().also { it[spot.index] = key } else cells })
    }

    /** Off the home screen. Out of a folder, the folder goes when one item is left (it takes the folder's place). A folder goes with what it holds. */
    fun remove(key: String): HomeLayout {
        folderOf(key)?.let { f -> return withFolder(f, folders.getValue(f).let { it.copy(items = it.items - key) }) }
        val spot = find(key) ?: return this
        return set(spot, null).copy(folders = folders - key)
    }

    /** [f] now holds [folder]'s items; with one or none left it gives way to that item. */
    private fun withFolder(f: String, folder: Folder): HomeLayout {
        if (folder.items.size >= 2) return copy(folders = folders + (f to folder))
        val rest = copy(folders = folders - f)
        val spot = find(f) ?: return rest
        return rest.set(spot, folder.items.firstOrNull())
    }

    /** Out of its folder, into the first free cell from page [page] on. */
    fun takeOut(key: String, page: Int = 0): HomeLayout =
        if (folderOf(key) == null) this else remove(key).add(key, page)

    /** The first empty cell, from page [from] on, then the pages before it. */
    fun firstFree(from: Int = 0): Spot.Cell? {
        val order = (from.coerceIn(0, pages.lastIndex) until pages.size) + (0 until from.coerceIn(0, pages.lastIndex))
        for (p in order) pages[p].indexOf(null).takeIf { it >= 0 }?.let { return Spot.Cell(p, it) }
        return null
    }

    /** Into the first free cell from page [page] on; a page is added at the end when all are full. */
    fun add(key: String, page: Int = 0): HomeLayout {
        if (key in this) return this
        val free = firstFree(page) ?: return copy(pages = pages + listOf(emptyPage())).add(key, pages.size)
        return set(free, key)
    }

    /**
     * [key] dropped on [target]. Whatever was there moves to where [key]
     * came from when it came from the home screen (a swap), else to the
     * first free cell.
     */
    fun place(key: String, target: Spot): HomeLayout {
        if (target is Spot.Cell && (target.page !in pages.indices || target.index !in 0 until CELLS)) return this
        if (target is Spot.Dock && target.slot !in 0 until DOCK) return this
        folderOf(key)?.let { f ->
            // Back on its own folder: nothing to do. Elsewhere: out of the folder, then placed like a new one.
            if (at(target) == f) return this
            return remove(key).place(key, target)
        }
        val from = find(key)
        if (from == target) return this
        val occupant = at(target)
        var next = (if (from != null) set(from, null) else this).set(target, key)
        if (occupant != null) {
            next = if (from != null) next.set(from, occupant) else next.add(occupant, (target as? Spot.Cell)?.page ?: 0)
        }
        return next
    }

    /** Can [key], held over [target], be grouped with what's there? */
    fun canGroup(key: String, target: Spot): Boolean {
        val there = at(target) ?: return false
        return there != key && !ItemKey.isFolder(key) && there != folderOf(key)
    }

    /**
     * [key] held over [target]: into the folder there, or into a new folder
     * with the item there, in its place. Anything else is a plain [place].
     */
    fun group(key: String, target: Spot): HomeLayout {
        if (!canGroup(key, target)) return place(key, target)
        // Out of where it was first: leaving a folder may change what's at a spot, but never at the target.
        val out = remove(key)
        val there = out.at(target) ?: return place(key, target)
        if (ItemKey.isFolder(there)) {
            val f = out.folders.getValue(there)
            return out.copy(folders = out.folders + (there to f.copy(items = f.items + key)))
        }
        val f = ItemKey.folder((folders.keys.mapNotNull { it.removePrefix("f:").toIntOrNull() }.maxOrNull() ?: 0) + 1)
        return out.set(target, f).copy(folders = out.folders + (f to Folder("", listOf(there, key))))
    }

    fun rename(folder: String, name: String): HomeLayout =
        folders[folder]?.let { copy(folders = folders + (folder to it.copy(name = name.trim()))) } ?: this

    /** The folder goes; its first item takes its place, the others the first free cells after it. */
    fun ungroup(folder: String): HomeLayout {
        val f = folders[folder] ?: return this
        val spot = find(folder)
        var next = copy(folders = folders - folder)
        if (spot == null) return next
        next = next.set(spot, f.items.first())
        val page = (spot as? Spot.Cell)?.page ?: 0
        return f.items.drop(1).fold(next) { l, k -> l.add(k, page) }
    }

    /** Into the first free dock slot; null when the dock is full. */
    fun putInDock(key: String): HomeLayout? {
        if (key in dock) return this
        val free = dock.indexOf(null)
        return if (free < 0) null else place(key, Spot.Dock(free))
    }

    /** An empty page right after [after]. */
    fun addPage(after: Int): HomeLayout =
        copy(pages = pages.toMutableList().apply { add((after + 1).coerceIn(0, size), emptyPage()) })

    /** Page [index] and what's on it are gone from the home screen (still in the drawer). The last page is emptied instead. */
    fun deletePage(index: Int): HomeLayout = when {
        index !in pages.indices -> this
        pages.size == 1 -> copy(pages = listOf(emptyPage()))
        else -> copy(pages = pages.filterIndexed { i, _ -> i != index })
    }

    /** Drops what [keep] refuses (an uninstalled app, a deleted Jarvis app), from folders too. */
    fun retain(keep: (String) -> Boolean): HomeLayout {
        fun ok(k: String?) = if (k != null && (if (ItemKey.isFolder(k)) k in folders else keep(k))) k else null
        val kept = HomeLayout(pages.map { cells -> cells.map(::ok) }, dock.map(::ok), folders)
        return folders.entries.fold(kept) { l, (f, folder) ->
            val items = folder.items.filter(keep)
            if (items == folder.items) l else l.withFolder(f, folder.copy(items = items))
        }
    }

    /**
     * After the phone's apps and pinned shortcuts were read: drops the apps
     * no longer installed ([apps] empty: not read yet, kept) and the shortcuts
     * no longer pinned or enabled ([shortcuts] null: unknown, e.g. not the
     * default home app, kept). Jarvis apps are another list's business.
     */
    fun retainPhone(apps: Set<String>, shortcuts: Set<String>?): HomeLayout = retain { k ->
        when {
            ItemKey.isJarvis(k) -> true
            ItemKey.isShortcut(k) -> shortcuts == null || k in shortcuts
            else -> apps.isEmpty() || k in apps
        }
    }

    fun encode(): String = JSONObject().apply {
        put("v", 3)
        put("cols", COLUMNS)
        put("pages", JSONArray().apply { pages.forEach { cells -> put(JSONArray().apply { cells.forEach { put(it ?: JSONObject.NULL) } }) } })
        put("dock", JSONArray().apply { dock.forEach { put(it ?: JSONObject.NULL) } })
        put("folders", JSONObject().apply {
            folders.forEach { (f, folder) -> put(f, JSONObject().put("name", folder.name).put("items", JSONArray(folder.items))) }
        })
    }.toString()

    companion object {
        const val DOCK = 5
        const val COLUMNS = 5
        const val ROWS = 5
        const val CELLS = COLUMNS * ROWS

        fun emptyPage(): List<String?> = List(CELLS) { null }

        private fun JSONArray.keyAt(i: Int): String? = if (i < length() && !isNull(i)) optString(i).takeIf { it.isNotEmpty() } else null

        fun decode(json: String?): HomeLayout? {
            if (json.isNullOrBlank()) return null
            return try {
                val o = JSONObject(json)
                val d = o.optJSONArray("dock") ?: JSONArray()
                // One place per item, even if the stored file says otherwise.
                val seen = HashSet<String>()
                fun once(k: String?) = if (k != null && seen.add(k)) k else null
                val dock = (0 until DOCK).map { once(d.keyAt(it)) }
                // Items that no longer fit where they were (fewer columns or rows), with their page.
                val spill = mutableListOf<Pair<Int, String>>()
                val pages: List<List<String?>> = if (o.has("pages")) {
                    val ps = o.getJSONArray("pages")
                    // Saved with another number of columns (v2 had 4): each item keeps its row and column;
                    // one on a row the grid no longer has (it had 6) goes to its page's first free cell.
                    val cols = o.optInt("cols", 4).coerceAtLeast(1)
                    (0 until ps.length()).map { p ->
                        val cells = ps.optJSONArray(p) ?: JSONArray()
                        val page = MutableList<String?>(CELLS) { null }
                        for (i in 0 until cells.length()) {
                            val k = once(cells.keyAt(i)) ?: continue
                            val r = i / cols
                            val c = i % cols
                            if (r < ROWS && c < COLUMNS) page[r * COLUMNS + c] = k else spill += p to k
                        }
                        page.toList()
                    }.ifEmpty { listOf(emptyPage()) }
                } else {
                    // v1: one list, in order. Laid out from the first cell, as many pages as it takes.
                    val g = o.optJSONArray("grid") ?: JSONArray()
                    val items = (0 until g.length()).mapNotNull { once(g.keyAt(it)) }
                    items.chunked(CELLS).map { it + List(CELLS - it.size) { null } }.ifEmpty { listOf(emptyPage()) }
                }
                // Folders: only those placed somewhere, each item once (after the cells and the dock).
                val fs = o.optJSONObject("folders") ?: JSONObject()
                val placed = (dock + pages.flatten()).filterNotNull().filter(ItemKey::isFolder).toSet()
                val folders = placed.associateWith { f ->
                    val fo = fs.optJSONObject(f)
                    val items = fo?.optJSONArray("items") ?: JSONArray()
                    Folder(fo?.optString("name").orEmpty(), (0 until items.length()).mapNotNull { once(items.keyAt(it)) }.filterNot(ItemKey::isFolder))
                }
                // A folder with fewer than two items gives way to the one left (or none), as when they leave it.
                val base = HomeLayout(pages, dock, folders.filterValues { it.items.size >= 2 })
                val tidy = folders.filterValues { it.items.size < 2 }.entries.fold(base) { l, (f, folder) ->
                    val spot = l.find(f) ?: return@fold l
                    l.set(spot, folder.items.firstOrNull())
                }
                spill.fold(tidy) { l, (p, k) -> l.add(k, p) }
            } catch (_: Exception) {
                null
            }
        }
    }
}
