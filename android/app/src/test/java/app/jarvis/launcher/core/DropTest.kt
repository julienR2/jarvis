package app.jarvis.launcher.core

import org.junit.Assert.assertEquals
import org.junit.Test

class DropTest {
    private val grid = mapOf(0 to Bounds(0f, 0f, 100f, 100f), 1 to Bounds(100f, 0f, 200f, 100f))
    private val dock = mapOf(0 to Bounds(0f, 900f, 100f, 1000f), 4 to Bounds(400f, 900f, 500f, 1000f))
    private val area = Bounds(0f, 0f, 400f, 800f)

    @Test fun `the spot under the finger`() {
        assertEquals(DropTarget.Grid(1), Drop.target(150f, 50f, grid, dock, area))
        assertEquals(DropTarget.Dock(4), Drop.target(450f, 950f, grid, dock, area))
        assertEquals(DropTarget.GridEnd, Drop.target(300f, 500f, grid, dock, area))
        assertEquals(DropTarget.Nowhere, Drop.target(300f, 850f, grid, dock, area))
    }

    @Test fun `dropping moves, docks, or adds from the drawer`() {
        val a = "p:a/A"; val b = "p:b/B"; val c = "j:c"
        val l = HomeLayout().addToGrid(a).addToGrid(b)
        assertEquals(listOf(b, a), Drop.apply(l, b, DropTarget.Grid(0), fromDrawer = false).grid)
        assertEquals(listOf(b), Drop.apply(l, a, DropTarget.Dock(2), fromDrawer = false).grid)
        assertEquals(listOf(a, b, c), Drop.apply(l, c, DropTarget.Nowhere, fromDrawer = true).grid)
        assertEquals(l, Drop.apply(l, a, DropTarget.Nowhere, fromDrawer = false))
        assertEquals(listOf(b, a), Drop.apply(l, a, DropTarget.GridEnd, fromDrawer = false).grid)
    }
}
