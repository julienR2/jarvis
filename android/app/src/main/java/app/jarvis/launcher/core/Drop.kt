package app.jarvis.launcher.core

/** A rectangle on screen, in pixels (kept free of Compose so it can be unit-tested). */
data class Bounds(val left: Float, val top: Float, val right: Float, val bottom: Float) {
    fun contains(x: Float, y: Float) = x in left..right && y in top..bottom
}

sealed interface DropTarget {
    data class Dock(val slot: Int) : DropTarget
    /** On the grid item at [index]: take its place. */
    data class Grid(val index: Int) : DropTarget
    /** On the grid's free space: after the last item. */
    data object GridEnd : DropTarget
    data object Nowhere : DropTarget
}

/** Where an icon dragged on the home screen lands. */
object Drop {
    fun target(x: Float, y: Float, grid: Map<Int, Bounds>, dock: Map<Int, Bounds>, gridArea: Bounds?): DropTarget {
        dock.entries.firstOrNull { it.value.contains(x, y) }?.let { return DropTarget.Dock(it.key) }
        grid.entries.firstOrNull { it.value.contains(x, y) }?.let { return DropTarget.Grid(it.key) }
        if (gridArea?.contains(x, y) == true) return DropTarget.GridEnd
        return DropTarget.Nowhere
    }

    /**
     * The layout after dropping [key] on [target]. From the drawer, a drop
     * anywhere adds it (to the end of the grid when not on a spot); from the
     * home screen, a drop nowhere leaves things as they were.
     */
    fun apply(layout: HomeLayout, key: String, target: DropTarget, fromDrawer: Boolean): HomeLayout = when (target) {
        is DropTarget.Dock -> layout.putInDock(key, target.slot)
        is DropTarget.Grid -> layout.addToGrid(key, target.index)
        DropTarget.GridEnd -> layout.addToGrid(key)
        DropTarget.Nowhere -> if (fromDrawer && key !in layout) layout.addToGrid(key) else layout
    }
}
