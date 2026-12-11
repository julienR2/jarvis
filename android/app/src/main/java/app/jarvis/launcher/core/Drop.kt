package app.jarvis.launcher.core

/** A rectangle on screen, in pixels (kept free of Compose so it can be unit-tested). */
data class Bounds(val left: Float, val top: Float, val right: Float, val bottom: Float) {
    fun contains(x: Float, y: Float) = x in left..right && y in top..bottom
}

/** Where an icon dragged on the home screen lands. */
object Drop {
    /** The spot under ([x], [y]): a dock slot, or a cell of the page shown. Null: nowhere. */
    fun target(x: Float, y: Float, page: Int, cells: Map<Int, Bounds>, dock: Map<Int, Bounds>): Spot? {
        dock.entries.firstOrNull { it.value.contains(x, y) }?.let { return Spot.Dock(it.key) }
        cells.entries.firstOrNull { it.value.contains(x, y) }?.let { return Spot.Cell(page, it.key) }
        return null
    }

    /**
     * The layout after dropping [key] on [target]. From the drawer, a drop
     * nowhere still adds it (to the page shown); from the home screen, a drop
     * nowhere leaves things as they were. [group]: it was held still over the
     * target long enough to make a folder with what's there (or join it).
     */
    fun apply(layout: HomeLayout, key: String, target: Spot?, page: Int, fromDrawer: Boolean, group: Boolean = false): HomeLayout = when {
        target != null && group -> layout.group(key, target)
        target != null -> layout.place(key, target)
        fromDrawer -> layout.add(key, page)
        else -> layout
    }
}
