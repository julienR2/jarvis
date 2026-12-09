package app.jarvis.launcher.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class UrlsTest {
    @Test fun `an address is normalized to scheme, host and base path`() {
        assertEquals("https://jarvis.example.com", Urls.normalizeInstance(" jarvis.example.com/ "))
        assertEquals("https://jarvis.example.com", Urls.normalizeInstance("https://Jarvis.Example.com"))
        assertEquals("http://10.0.0.2:5173", Urls.normalizeInstance("http://10.0.0.2:5173/"))
        assertEquals("https://host.example/jarvis", Urls.normalizeInstance("https://host.example/jarvis/?x=1#y"))
    }

    @Test fun `what is not an address is refused`() {
        assertNull(Urls.normalizeInstance(""))
        assertNull(Urls.normalizeInstance("not an address"))
        assertNull(Urls.normalizeInstance("ftp://host.example"))
        assertNull(Urls.normalizeInstance("https://"))
    }

    @Test fun `inside means same origin and under the base path`() {
        val i = "https://host.example/jarvis"
        assertTrue(Urls.isInside("https://host.example/jarvis", i))
        assertTrue(Urls.isInside("https://host.example/jarvis/c/1", i))
        assertTrue(Urls.isInside("https://host.example:443/jarvis/c/1", i))
        assertFalse(Urls.isInside("https://host.example/jarvisx/c/1", i))
        assertFalse(Urls.isInside("https://other.example/jarvis/c/1", i))
        assertFalse(Urls.isInside("http://host.example/jarvis/c/1", i))
        assertTrue(Urls.isInside("https://j.example/anything", "https://j.example"))
    }

    @Test fun `same origin, whatever the path`() {
        assertTrue(Urls.sameOrigin("https://host.example/", "https://host.example/jarvis"))
        assertTrue(Urls.sameOrigin("https://host.example:443", "https://host.example"))
        assertFalse(Urls.sameOrigin("https://apps.example/", "https://host.example"))
        assertFalse(Urls.sameOrigin("garbage", "https://host.example"))
    }

    @Test fun `the path within the instance, and whether it is the app shell`() {
        val i = "https://host.example/jarvis"
        assertEquals("/c/1?view=app", Urls.pathWithin("https://host.example/jarvis/c/1?view=app", i))
        assertEquals("/", Urls.pathWithin("https://host.example/jarvis", i))
        assertNull(Urls.pathWithin("https://elsewhere.example/c/1", i))
        assertTrue(Urls.isAppShell("https://host.example/jarvis/c/1", i))
        assertFalse(Urls.isAppShell("https://host.example/jarvis/api/apps/mail/index.html", i))
    }

    @Test fun `an app link uses the apps origin when there is one`() {
        assertEquals(
            "https://apps.example/api/apps/mail/index.html?token=a%2Bb",
            Urls.appLink("https://j.example/base", "https://apps.example/", "apps/mail", "a+b"),
        )
        assertEquals(
            "https://j.example/base/api/apps/mail/index.html?token=t",
            Urls.appLink("https://j.example/base", null, "apps/mail", "t"),
        )
    }

    @Test fun `the compose route carries the mode, a nonce and the text`() {
        assertEquals("/?compose=voice&at=7", Urls.composeRoute("voice", nonce = 7))
        assertEquals("/?compose=text&at=7&text=book%20the%20garage%20%26%20more", Urls.composeRoute("text", "book the garage & more", 7))
    }
}
