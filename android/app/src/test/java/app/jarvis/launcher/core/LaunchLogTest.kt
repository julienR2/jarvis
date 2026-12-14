package app.jarvis.launcher.core

import org.junit.Assert.assertEquals
import org.junit.Test

class LaunchLogTest {
    private fun l(pkg: String, at: String) = Launch(pkg, pkg.substringAfterLast('.'), at)

    @Test fun `the day is the phone's local one`() {
        assertEquals("2026-12-13", l("a.b", "2026-12-13T23:59:00+01:00").day)
    }

    @Test fun `finished days only, oldest first, each with its launches`() {
        val log = listOf(
            l("a.mail", "2026-12-13T08:00:00+01:00"),
            l("a.maps", "2026-12-12T09:00:00+01:00"),
            l("a.mail", "2026-12-14T07:00:00+01:00"),
            l("a.news", "2026-12-13T21:00:00+01:00"),
        )
        val days = LaunchLog.finishedDays(log, today = "2026-12-14")
        assertEquals(listOf("2026-12-12", "2026-12-13"), days.map { it.first })
        assertEquals(listOf("a.mail", "a.news"), days[1].second.map { it.pkg })
        assertEquals(listOf("2026-12-14"), LaunchLog.withoutDay(LaunchLog.withoutDay(log, "2026-12-12"), "2026-12-13").map { it.day })
    }

    @Test fun `the phone keeps a bounded number`() {
        var log = emptyList<Launch>()
        repeat(LaunchLog.MAX + 5) { log = LaunchLog.add(log, l("a.$it", "2026-12-13T08:00:00+01:00")) }
        assertEquals(LaunchLog.MAX, log.size)
        assertEquals("a.5", log.first().pkg)
    }

    @Test fun `round trip, and a broken store reads as empty`() {
        val log = listOf(l("a.mail", "2026-12-13T08:00:00+01:00"))
        assertEquals(log, LaunchLog.fromJson(LaunchLog.toJson(log)))
        assertEquals(emptyList<Launch>(), LaunchLog.fromJson("{not json"))
        val body = LaunchLog.dayJson("2026-12-13", log)
        assertEquals("a.mail", body.getJSONArray("launches").getJSONObject(0).getString("package"))
    }
}
