package app.jarvis.launcher.core

import org.junit.Assert.assertEquals
import org.junit.Test

class EmojiTest {
    @Test fun `a leading emoji is split from the name`() {
        assertEquals("✉️" to "Mail", Emoji.split("✉️ Mail"))
        assertEquals("✅" to "To-do", Emoji.split("✅ To-do"))
        assertEquals("🏛️" to "House sale", Emoji.split("🏛️ House sale"))
        assertEquals("📣" to "Gallery sync", Emoji.split("📣Gallery sync"))
    }

    @Test fun `joined emoji, flags and skin tones stay whole`() {
        assertEquals("👨‍👩‍👧" to "Family", Emoji.split("👨‍👩‍👧 Family"))
        assertEquals("🇫🇷" to "Trip", Emoji.split("🇫🇷 Trip"))
        assertEquals("👍🏽" to "Votes", Emoji.split("👍🏽 Votes"))
    }

    @Test fun `no emoji, or only an emoji`() {
        assertEquals(null to "Plain title", Emoji.split("Plain title"))
        assertEquals(null to "2024 taxes", Emoji.split("2024 taxes"))
        assertEquals("🎵" to "🎵", Emoji.split("🎵"))
    }
}
