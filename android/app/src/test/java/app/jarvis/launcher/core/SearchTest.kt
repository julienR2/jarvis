package app.jarvis.launcher.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class SearchTest {
    private val names = listOf("Google Maps", "Mail", "Réveil", "Gmail", "Garage booking", "Camera")

    @Test fun `prefix first, then a word, then anywhere, then initials`() {
        assertEquals(listOf("Mail", "Gmail"), Search.filter("mail", names) { it })
        assertEquals(listOf("Garage booking", "Gmail", "Google Maps"), Search.filter("g", names) { it })
        assertEquals(listOf("Google Maps"), Search.filter("maps", names) { it })
        assertEquals(listOf("Gmail", "Google Maps"), Search.filter("gm", names) { it })
    }

    @Test fun `case and accents do not matter`() {
        assertEquals(listOf("Réveil"), Search.filter("REVEIL", names) { it })
        assertEquals(0, Search.score("rév", "Reveil"))
    }

    @Test fun `nothing matches, or nothing typed`() {
        assertEquals(emptyList<String>(), Search.filter("zzz", names) { it })
        assertNull(Search.score("zzz", "Mail"))
        assertEquals(names.sortedBy { Search.normalize(it) }, Search.filter("  ", names) { it })
    }

    @Test fun `ranked keeps the given order among equals, and needs a query`() {
        val recent = listOf("Trip to Lyon", "Taxes 2026", "Lyon hotel", "Notes")
        assertEquals(listOf("Lyon hotel", "Trip to Lyon"), Search.ranked("lyon", recent) { it })
        assertEquals(listOf("Trip to Lyon", "Taxes 2026", "Lyon hotel", "Notes"), Search.ranked("t", recent) { it })
        assertEquals(emptyList<String>(), Search.ranked(" ", recent) { it })
    }
}
