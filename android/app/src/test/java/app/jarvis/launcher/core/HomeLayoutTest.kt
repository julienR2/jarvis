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

    @Test fun `added items go to the end of the grid, once`() {
        val l = HomeLayout().addToGrid(mail).addToGrid(maps).addToGrid(mail)
        assertEquals(listOf(maps, mail), l.grid)
        assertTrue(mail in l)
    }

    @Test fun `added at a position, and moved within the grid`() {
        val l = HomeLayout().addToGrid(mail).addToGrid(maps).addToGrid(cam, at = 0)
        assertEquals(listOf(cam, mail, maps), l.grid)
        assertEquals(listOf(mail, maps, cam), l.addToGrid(cam, at = 99).grid)
    }

    @Test fun `the dock takes an item out of the grid, and a full dock says so`() {
        var l = HomeLayout().addToGrid(mail).putInDock(mail, 2)
        assertEquals(emptyList<String>(), l.grid)
        assertEquals(mail, l.dock[2])
        l = l.putInDock(maps)!!
        assertEquals(maps, l.dock[0])
        val full = (0 until HomeLayout.DOCK).fold(HomeLayout()) { acc, i -> acc.putInDock("p:x/$i", i) }
        assertNull(full.putInDock(cam))
    }

    @Test fun `dropping on an occupied slot swaps within the dock, or sends the occupant to the grid`() {
        val l = HomeLayout().putInDock(mail, 0).putInDock(maps, 1)
        val swapped = l.putInDock(mail, 1)
        assertEquals(listOf(maps, mail, null, null, null), swapped.dock)
        val fromGrid = l.addToGrid(cam).putInDock(cam, 0)
        assertEquals(cam, fromGrid.dock[0])
        assertEquals(listOf(mail), fromGrid.grid)
    }

    @Test fun `removed from wherever it is, and pruned`() {
        val l = HomeLayout().addToGrid(mail).addToGrid(maps).putInDock(cam, 4)
        assertFalse(mail in l.remove(mail))
        assertFalse(cam in l.remove(cam))
        val pruned = l.retain { it != maps && it != cam }
        assertEquals(listOf(mail), pruned.grid)
        assertEquals(List(HomeLayout.DOCK) { null }, pruned.dock)
    }

    @Test fun `stored and read back, duplicates and junk cleaned`() {
        val l = HomeLayout().addToGrid(mail).addToGrid(maps).putInDock(cam, 3)
        assertEquals(l, HomeLayout.decode(l.encode()))
        val messy = """{"grid":["a","b","a","c"],"dock":["c",null,"d"]}"""
        val d = HomeLayout.decode(messy)!!
        assertEquals(listOf("c", null, "d", null, null), d.dock)
        assertEquals(listOf("a", "b"), d.grid)
        assertNull(HomeLayout.decode("not json"))
        assertNull(HomeLayout.decode(null))
    }

    @Test fun `item keys`() {
        assertEquals("a1", ItemKey.jarvisId(mail))
        assertNull(ItemKey.jarvisId(maps))
        assertEquals("com.maps", ItemKey.phonePackage(maps))
    }
}
