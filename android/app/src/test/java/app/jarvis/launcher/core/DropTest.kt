package app.jarvis.launcher.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class DropTest {
    private val cells = mapOf(0 to Bounds(0f, 0f, 100f, 100f), 1 to Bounds(100f, 0f, 200f, 100f))
    private val dock = mapOf(0 to Bounds(0f, 900f, 100f, 1000f), 4 to Bounds(400f, 900f, 500f, 1000f))

    @Test fun `the spot under the finger, on the page shown`() {
        assertEquals(Spot.Cell(2, 1), Drop.target(150f, 50f, 2, cells, dock))
        assertEquals(Spot.Dock(4), Drop.target(450f, 950f, 2, cells, dock))
        assertNull(Drop.target(300f, 850f, 2, cells, dock))
    }

    @Test fun `a drop nowhere adds from the drawer, and leaves home as it was`() {
        val a = "p:a/A"; val c = "j:c"
        val l = HomeLayout().add(a)
        assertEquals(listOf(a, c), Drop.apply(l, c, null, 0, fromDrawer = true).gridItems)
        assertEquals(l, Drop.apply(l, a, null, 0, fromDrawer = false))
        assertEquals(Spot.Cell(0, 5), Drop.apply(l, a, Spot.Cell(0, 5), 0, fromDrawer = false).find(a))
    }
}
