package app.jarvis.launcher.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class HomeLayoutTest {
    private val mail = ItemKey.jarvis("a1")
    private val maps = ItemKey.phone("com.maps", "com.maps.Main")
    private val cam = ItemKey.phone("com.cam", "com.cam.Main")
    private val cells = HomeLayout.CELLS

    @Test fun `added items take the first free cell, once`() {
        val l = HomeLayout().add(mail).add(maps).add(mail)
        assertEquals(Spot.Cell(0, 0), l.find(mail))
        assertEquals(Spot.Cell(0, 1), l.find(maps))
        assertEquals(listOf(mail, maps), l.gridItems)
    }

    @Test fun `an item stays where it is dropped, empty cells and all`() {
        val l = HomeLayout().place(mail, Spot.Cell(0, 17))
        assertEquals(mail, l.pages[0][17])
        assertEquals(listOf(mail), l.gridItems)
        val moved = l.place(mail, Spot.Cell(0, 3))
        assertNull(moved.pages[0][17])
        assertEquals(mail, moved.pages[0][3])
    }

    @Test fun `dropping on an occupied cell swaps, or moves the occupant to a free cell`() {
        val l = HomeLayout().place(mail, Spot.Cell(0, 5)).place(maps, Spot.Cell(0, 9))
        val swapped = l.place(mail, Spot.Cell(0, 9))
        assertEquals(mail, swapped.pages[0][9])
        assertEquals(maps, swapped.pages[0][5])
        val fromDrawer = l.place(cam, Spot.Cell(0, 9))
        assertEquals(cam, fromDrawer.pages[0][9])
        assertEquals(maps, fromDrawer.pages[0][0])
    }

    @Test fun `the dock takes an item out of the grid, and a full dock says so`() {
        var l = HomeLayout().add(mail).place(mail, Spot.Dock(2))
        assertEquals(emptyList<String>(), l.gridItems)
        assertEquals(mail, l.dock[2])
        l = l.putInDock(maps)!!
        assertEquals(maps, l.dock[0])
        val full = (0 until HomeLayout.DOCK).fold(HomeLayout()) { acc, i -> acc.place("p:x/$i", Spot.Dock(i)) }
        assertNull(full.putInDock(cam))
    }

    @Test fun `pages are added after the current one, and a full page spills onto a new one`() {
        val l = HomeLayout().addPage(0).place(cam, Spot.Cell(1, 0)).addPage(0)
        assertEquals(3, l.pages.size)
        assertEquals(cam, l.pages[2][0])
        val full = (0 until cells).fold(HomeLayout()) { acc, i -> acc.place("p:x/$i", Spot.Cell(0, i)) }
        val spilled = full.add(mail)
        assertEquals(2, spilled.pages.size)
        assertEquals(Spot.Cell(1, 0), spilled.find(mail))
    }

    @Test fun `deleting a page removes what is on it from home, and the last page is only emptied`() {
        val l = HomeLayout().add(mail).addPage(0).place(maps, Spot.Cell(1, 4))
        val d = l.deletePage(1)
        assertEquals(1, d.pages.size)
        assertFalse(maps in d)
        assertTrue(mail in d)
        val last = d.deletePage(0)
        assertEquals(1, last.pages.size)
        assertEquals(emptyList<String>(), last.gridItems)
    }

    @Test fun `removed from wherever it is, and pruned`() {
        val l = HomeLayout().add(mail).add(maps).place(cam, Spot.Dock(4))
        assertFalse(mail in l.remove(mail))
        assertFalse(cam in l.remove(cam))
        val pruned = l.retain { it != maps && it != cam }
        assertEquals(listOf(mail), pruned.gridItems)
        assertEquals(List(HomeLayout.DOCK) { null }, pruned.dock)
    }

    @Test fun `stored and read back, and the first layout format migrates`() {
        val l = HomeLayout().place(mail, Spot.Cell(0, 7)).addPage(0).place(maps, Spot.Cell(1, 2)).place(cam, Spot.Dock(3))
        assertEquals(l, HomeLayout.decode(l.encode()))
        val v1 = HomeLayout.decode("""{"v":1,"grid":["a","b","a","c"],"dock":["c",null,"d"]}""")!!
        assertEquals(listOf("c", null, "d", null, null), v1.dock)
        assertEquals(listOf("a", "b"), v1.gridItems)
        assertEquals(Spot.Cell(0, 1), v1.find("b"))
        // v2 was saved with 4 columns: each item keeps its row and column in the wider grid.
        val v2 = HomeLayout.decode("""{"v":2,"pages":[[null,"a",null,null,"b",null,null,"c"],["d"]],"dock":[]}""")!!
        assertEquals(Spot.Cell(0, 1), v2.find("a"))
        assertEquals(Spot.Cell(0, HomeLayout.COLUMNS), v2.find("b"))
        assertEquals(Spot.Cell(0, HomeLayout.COLUMNS + 3), v2.find("c"))
        assertEquals(Spot.Cell(1, 0), v2.find("d"))
        // Saved wider than the grid: what is off the edge goes to the first free cell of its page.
        val wide = HomeLayout.decode("""{"v":3,"cols":${HomeLayout.COLUMNS + 2},"pages":[[null,null,null,null,null,null,"e"]],"dock":[]}""")!!
        assertEquals(Spot.Cell(0, 0), wide.find("e"))
        // Saved taller than the grid (it had 6 rows): the extra row goes to its page's first free cells,
        // then to the next page with room when the page is full.
        val c = HomeLayout.COLUMNS
        val tall = HomeLayout.decode("""{"v":3,"cols":$c,"pages":[[null,"a",null,null,null,${List(c * (HomeLayout.ROWS - 1)) { "null" }.joinToString(",")},"f"]],"dock":[]}""")!!
        assertEquals(Spot.Cell(0, 1), tall.find("a"))
        assertEquals(Spot.Cell(0, 0), tall.find("f"))
        val full = List(c * (HomeLayout.ROWS + 1)) { "\"k$it\"" }.joinToString(",")
        val over = HomeLayout.decode("""{"v":3,"cols":$c,"pages":[[$full]],"dock":[]}""")!!
        assertEquals(Spot.Cell(0, cells - 1), over.find("k${cells - 1}"))
        assertEquals(Spot.Cell(1, 0), over.find("k$cells"))
        assertNull(HomeLayout.decode("not json"))
        assertNull(HomeLayout.decode(null))
    }

    @Test fun `item keys`() {
        assertEquals("a1", ItemKey.jarvisId(mail))
        assertNull(ItemKey.jarvisId(maps))
        assertEquals("com.maps", ItemKey.phonePackage(maps))
    }
}
