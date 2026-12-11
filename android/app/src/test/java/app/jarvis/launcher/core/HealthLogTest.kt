package app.jarvis.launcher.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class HealthLogTest {
    private val hour = 3_600_000L

    @Test fun `time and cpu go to the side they were spent on`() {
        val d = HealthDay("2026-12-11")
            .add(foreground = true, wallMs = hour / 2, cpuMs = 30_000, requests = 4, version = "1.0.1")
            .add(foreground = false, wallMs = 2 * hour, cpuMs = 4_000, requests = 2, version = "1.0.1")
        assertEquals(60.0, d.foregroundCpuSecPerHour!!, 0.001)
        assertEquals(2.0, d.backgroundCpuSecPerHour!!, 0.001)
        assertEquals(6 / 2.5, d.requestsPerHour!!, 0.001)
    }

    @Test fun `too little time says nothing`() {
        val d = HealthDay("x").add(false, 60_000, 100, 0, "v")
        assertNull(d.backgroundCpuSecPerHour)
        assertNull(d.requestsPerHour)
    }

    @Test fun `cpu since the last sample, across a restart`() {
        assertEquals(500, HealthDay.cpuSince(10, 1_000, 10, 1_500))
        assertEquals(300, HealthDay.cpuSince(10, 1_000, 11, 300))
    }

    @Test fun `round trip`() {
        val d = HealthDay("2026-12-11", "1.0.2", 1, 2, 3, 4, 5)
        assertEquals(d, HealthDay.fromJson(d.toJson()))
    }
}
