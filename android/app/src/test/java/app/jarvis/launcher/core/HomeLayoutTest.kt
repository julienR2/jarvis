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

    @Test fun `held over another icon, two items make a folder in its place`() {
        val l = HomeLayout().place(mail, Spot.Cell(0, 3)).place(maps, Spot.Cell(0, 8))
        assertTrue(l.canGroup(maps, Spot.Cell(0, 3)))
        assertFalse(l.canGroup(maps, Spot.Cell(0, 9)))
        val g = l.group(maps, Spot.Cell(0, 3))
        val f = g.at(Spot.Cell(0, 3))!!
        assertTrue(ItemKey.isFolder(f))
        assertEquals(listOf(mail, maps), g.folders.getValue(f).items)
        assertNull(g.pages[0][8])
        assertTrue(mail in g && maps in g)
        assertEquals(listOf(f), g.gridItems)
        // A third one joins it; a folder can't go into anything.
        val three = g.place(cam, Spot.Dock(0)).group(cam, Spot.Cell(0, 3))
        assertEquals(listOf(mail, maps, cam), three.folders.getValue(f).items)
        assertEquals(List(HomeLayout.DOCK) { null }, three.dock)
        assertFalse(three.canGroup(f, Spot.Cell(0, 0)))
        // Folders in the dock too, each with its own key.
        val dock = three.place("p:x/1", Spot.Dock(1)).place("p:x/2", Spot.Cell(0, 0)).group("p:x/2", Spot.Dock(1))
        assertEquals(2, dock.folders.size)
        assertTrue(ItemKey.isFolder(dock.dock[1]!!))
    }

    @Test fun `out of a folder, dragged away, taken out or removed, the last one left takes its place`() {
        val g = HomeLayout().place(mail, Spot.Cell(0, 3)).place(maps, Spot.Cell(0, 4)).group(maps, Spot.Cell(0, 3)).group(cam, Spot.Cell(0, 3))
        val f = g.at(Spot.Cell(0, 3))!!
        // Dropped back on its own folder: nothing moves.
        assertEquals(g, g.place(cam, Spot.Cell(0, 3)))
        assertFalse(g.canGroup(cam, Spot.Cell(0, 3)))
        val moved = g.place(cam, Spot.Cell(0, 10))
        assertEquals(cam, moved.pages[0][10])
        assertEquals(listOf(mail, maps), moved.folders.getValue(f).items)
        val out = moved.takeOut(maps)
        assertEquals(mail, out.pages[0][3])
        assertEquals(Spot.Cell(0, 0), out.find(maps))
        assertTrue(out.folders.isEmpty())
        assertEquals(mail, g.remove(cam).remove(maps).pages[0][3])
        assertFalse(maps in g.remove(maps))
        // The whole folder off the home screen, with what it holds.
        val gone = g.remove(f)
        assertFalse(mail in gone || cam in gone)
        assertTrue(gone.folders.isEmpty())
    }

    @Test fun `folders are renamed, ungrouped, pruned, stored`() {
        val g = HomeLayout().place(mail, Spot.Cell(0, 6)).group(maps, Spot.Cell(0, 6)).group(cam, Spot.Cell(0, 6))
        val f = g.at(Spot.Cell(0, 6))!!
        assertEquals("Work", g.rename(f, " Work ").folders.getValue(f).name)
        val u = g.ungroup(f)
        assertEquals(mail, u.pages[0][6])
        assertEquals(Spot.Cell(0, 0), u.find(maps))
        assertEquals(Spot.Cell(0, 1), u.find(cam))
        assertTrue(u.folders.isEmpty())
        // An uninstalled app leaves its folder; the folder itself isn't an app the pruning knows.
        val pruned = g.retain { it != cam }
        assertEquals(listOf(mail, maps), pruned.folders.getValue(f).items)
        assertEquals(mail, g.retain { it == mail }.pages[0][6])
        val named = g.rename(f, "Work")
        assertEquals(named, HomeLayout.decode(named.encode()))
        // Stored with an item twice, or a folder of one: read back as one place per item.
        val odd = HomeLayout.decode("""{"v":3,"cols":5,"pages":[["f:1","a","f:2","f:9"]],"dock":[],"folders":{"f:1":{"name":"x","items":["a","b","c"]},"f:2":{"name":"","items":["b","d"]}}}""")!!
        assertEquals(listOf("b", "c"), odd.folders.getValue("f:1").items)
        assertEquals("d", odd.pages[0][2])
        assertNull(odd.pages[0][3])
        assertEquals(setOf("f:1"), odd.folders.keys)
    }

    @Test fun `item keys`() {
        assertEquals("a1", ItemKey.jarvisId(mail))
        assertNull(ItemKey.jarvisId(maps))
        assertEquals("com.maps", ItemKey.phonePackage(maps))
    }

    @Test fun `shortcut keys`() {
        val site = ItemKey.shortcut("com.browser", "site/a?b=1")
        assertTrue(ItemKey.isShortcut(site))
        assertFalse(ItemKey.isShortcut(maps))
        assertEquals("com.browser" to "site/a?b=1", ItemKey.shortcutParts(site))
        assertNull(ItemKey.shortcutParts(maps))
        assertNull(ItemKey.shortcutParts("s:com.browser/"))
        assertNull(ItemKey.phonePackage(site))
    }

    @Test fun `pinned shortcuts are dropped when no longer pinned, kept while unknown`() {
        val site = ItemKey.shortcut("com.browser", "s1")
        val gone = ItemKey.shortcut("com.browser", "s2")
        val l = HomeLayout().add(mail).add(maps).add(site).add(cam).group(gone, Spot.Cell(0, 3))
        // Not the default home app: the pinned list can't be read, nothing is dropped.
        assertEquals(l, l.retainPhone(setOf(maps, cam), null))
        // The apps not read yet: they stay.
        assertTrue(maps in l.retainPhone(emptySet(), setOf(site, gone)))
        val after = l.retainPhone(setOf(maps), setOf(site))
        assertEquals(listOf(mail, maps, site), after.gridItems)
        assertTrue(after.folders.isEmpty())
        val stored = HomeLayout.decode(after.encode())!!
        assertEquals(after, stored)
    }
}
