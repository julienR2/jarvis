package app.jarvis.launcher.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ServedVersionTest {
    @Test fun `parsed from the instance's version file`() {
        val v = ServedVersion.parse(
            """{"versionCode":412,"versionName":"1.0.412","sha256":"${"a".repeat(64)}","apk":"jarvis-launcher.apk","apps_origin":"https://apps.example"}""",
            "https://j.example/base",
        )!!
        assertEquals(412, v.versionCode)
        assertEquals("https://j.example/base/api/launcher/jarvis-launcher.apk", v.apkUrl)
        assertEquals("https://apps.example", v.appsOrigin)
        assertTrue(v.isNewerThan(411))
        assertFalse(v.isNewerThan(412))
    }

    @Test fun `no apps origin, no checksum, or nothing built`() {
        val v = ServedVersion.parse("""{"versionCode":3,"versionName":"x","sha256":null,"apps_origin":null}""", "https://j.example")!!
        assertNull(v.appsOrigin)
        assertNull(v.sha256)
        assertNull(ServedVersion.parse("""{"error":"No launcher has been built"}""", "https://j.example"))
        assertNull(ServedVersion.parse("garbage", "https://j.example"))
    }

    @Test fun `checked once a day`() {
        val day = ServedVersion.CHECK_EVERY_MS
        assertTrue(ServedVersion.due(0, day))
        assertFalse(ServedVersion.due(day, day + 1000))
        assertTrue(ServedVersion.due(day * 2, day)) // the clock went back
    }
}
