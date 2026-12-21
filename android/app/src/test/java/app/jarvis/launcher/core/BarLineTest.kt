package app.jarvis.launcher.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class BarLineTest {
    private val chat = Aim(chat = "c1", title = "🐟 Fishing")
    private fun ref(id: String, unread: Boolean, at: Long, chat: String = id) = ChatRef(id, chat, "🐟 Fishing", null, null, at, unread)

    @Test fun `no aim is Jarvis's mark and a new chat`() {
        val l = BarLines.of(null, emptyList(), null)
        assertNull(l.emoji)
        assertNull(l.initial)
        assertEquals("New chat…", l.sub)
        assertFalse(l.news)
    }

    @Test fun `a chat shows its emoji, its name and the last reply seen there`() {
        val l = BarLines.of(chat, emptyList(), LastReply("c1", "Tomorrow at six."))
        assertEquals("🐟", l.emoji)
        assertEquals("Fishing", l.title)
        assertEquals("Tomorrow at six.", l.sub)
    }

    @Test fun `a reply from elsewhere is not shown, the placeholder is`() {
        assertEquals("Tell Fishing…", BarLines.of(chat, emptyList(), LastReply("c2", "Other")).sub)
        assertEquals("Start a thread in Fishing…", BarLines.of(chat.copy(newThread = true), emptyList(), LastReply("c1", "x")).sub)
    }

    @Test fun `a thread is named after its chat and itself`() {
        val t = chat.copy(thread = "t1", threadTitle = "Gear")
        val l = BarLines.of(t, emptyList(), LastReply("t1", "Bring the net"))
        assertEquals("Fishing › Gear", l.title)
        assertEquals("Bring the net", l.sub)
    }

    @Test fun `a chat without emoji gets its initial`() {
        val l = BarLines.of(Aim(chat = "c1", title = "budget"), emptyList(), null)
        assertNull(l.emoji)
        assertEquals("B", l.initial)
        assertEquals("💬", BarLines.of(Aim(chat = "c1", title = ""), emptyList(), null).initial)
    }

    @Test fun `news is unread elsewhere than the aim`() {
        assertFalse(BarLines.of(chat, listOf(ref("c1", true, 2)), null).news)
        assertTrue(BarLines.of(chat, listOf(ref("c1", false, 2), ref("c2", true, 1)), null).news)
    }

    @Test fun `the page's last line is kept for where it sends`() {
        val info = SheetInfo("c1", "🐟 Fishing", "thread:t1", "t1", "Gear", false, "t1", "  Bring the net ", false)
        assertEquals(LastReply("t1", "Bring the net"), BarLines.reply(info))
        assertNull(BarLines.reply(info.copy(last = " ")))
        assertEquals(LastReply("t1", "Warm. Waiting for you: beach?"), BarLines.reply(info.copy(last = "[note:1] Warm. [note:2] Waiting for you: beach?")))
    }
}
