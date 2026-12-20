package app.jarvis.launcher.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SheetTest {
    private val screen = 2000f
    private val fullTop = 100f
    private fun settle(from: SheetState, top: Float, v: Float = 0f) = Sheet.settle(from, top, v, screen, fullTop)

    @Test fun `the page's address, on a tab`() {
        assertEquals("/c/42?view=sheet", Sheet.path("42"))
        assertEquals("/c/42?view=sheet&tab=app", Sheet.path("42", "app"))
        assertEquals("/c/42?view=sheet&tab=chat", Sheet.path("42", "chat"))
        assertEquals("/c/42?view=sheet&thread=new", Sheet.path("42", "new"))
        assertEquals("/c/42?view=sheet&thread=t7", Sheet.path("42", "thread:t7"))
        assertEquals("/c/a%2Fb?view=sheet", Sheet.path("a/b"))
    }

    @Test fun `a short drag stays, past a quarter it changes`() {
        val half = Sheet.top(SheetState.Half, screen, fullTop) // 1000
        assertEquals(SheetState.Half, settle(SheetState.Half, half + 200))
        assertEquals(SheetState.Down, settle(SheetState.Half, half + 300))
        assertEquals(SheetState.Half, settle(SheetState.Half, half - 200))
        assertEquals(SheetState.Full, settle(SheetState.Half, half - 300))
        assertEquals(SheetState.Full, settle(SheetState.Full, fullTop + 200))
        assertEquals(SheetState.Half, settle(SheetState.Full, fullTop + 300))
    }

    @Test fun `a flick moves one state, a long drag can skip one`() {
        assertEquals(SheetState.Full, settle(SheetState.Half, 990f, v = -3000f))
        assertEquals(SheetState.Down, settle(SheetState.Half, 1010f, v = 3000f))
        assertEquals(SheetState.Half, settle(SheetState.Full, 150f, v = 3000f))
        assertEquals(SheetState.Down, settle(SheetState.Full, 1800f))
        // Nothing above full, nothing below down.
        assertEquals(SheetState.Full, settle(SheetState.Full, 90f, v = -3000f))
    }

    @Test fun `back steps down, then goes`() {
        assertEquals(SheetState.Half, Sheet.back(SheetState.Full))
        assertEquals(SheetState.Down, Sheet.back(SheetState.Half))
        assertNull(Sheet.back(SheetState.Down))
    }

    @Test fun `the strip is swiped away by a third of the width or a flick`() {
        assertTrue(Sheet.swipedAway(400f, 0f, 1080f))
        assertTrue(Sheet.swipedAway(-400f, 0f, 1080f))
        assertFalse(Sheet.swipedAway(200f, 0f, 1080f))
        assertTrue(Sheet.swipedAway(120f, 2500f, 1080f))
        assertFalse(Sheet.swipedAway(120f, -2500f, 1080f))
    }

    @Test fun `what the page says it shows`() {
        val raw = "\"{\\\"chat\\\":\\\"c1\\\",\\\"title\\\":\\\"🏛️ Succession\\\",\\\"tab\\\":\\\"thread:t1\\\",\\\"thread\\\":\\\"t1\\\",\\\"threadTitle\\\":\\\"Notary\\\",\\\"newThread\\\":false,\\\"target\\\":\\\"t1\\\",\\\"last\\\":\\\"Sent.\\\",\\\"unread\\\":true}\""
        val info = Sheet.info(raw)!!
        assertEquals("c1", info.chat)
        assertEquals("🏛️", info.emoji)
        assertEquals("Succession", info.name)
        assertEquals("t1", info.target)
        assertEquals("Notary", info.threadTitle)
        assertTrue(info.unread)
        val chat = Sheet.info("""{"chat":"c1","title":"Plain","tab":"chat","thread":null,"threadTitle":null,"target":"c1","last":"","unread":false}""")!!
        assertNull(chat.thread)
        assertNull(chat.threadTitle)
        assertNull(chat.emoji)
        assertNull(Sheet.info("null"))
        assertNull(Sheet.info(null))
        assertNull(Sheet.info("not json"))
    }

    @Test fun `the panel stands on the bar`() {
        // Screen 2000, bar's top at 1700: the card ends at 1680.
        fun t(s: SheetState) = Sheet.panelTop(s, screen, fullTop, bottom = 1680f, minHalf = 300f)
        assertEquals(fullTop, t(SheetState.Full))
        assertEquals(1000f, t(SheetState.Half))
        // Closed: no height, on the bar.
        assertEquals(1680f, t(SheetState.Down))
        // A bar high up (the keyboard): half keeps some room.
        assertEquals(900f, Sheet.panelTop(SheetState.Half, screen, fullTop, 1200f, 300f))
        val tops = SheetState.entries.map(::t)
        // Dragged down from half: closed.
        assertEquals(SheetState.Down, Sheet.settleAmong(SheetState.Half, 1200f, 0f, tops))
        assertEquals(SheetState.Half, Sheet.settleAmong(SheetState.Half, 1100f, 0f, tops))
        assertEquals(SheetState.Full, Sheet.settleAmong(SheetState.Half, 990f, -3000f, tops))
        // Swiped up from the bar while closed: half, or full with a long drag or past half.
        assertEquals(SheetState.Half, Sheet.settleAmong(SheetState.Down, 1400f, 0f, tops))
        assertEquals(SheetState.Down, Sheet.settleAmong(SheetState.Down, 1600f, 0f, tops))
        assertEquals(SheetState.Half, Sheet.settleAmong(SheetState.Down, 1600f, -3000f, tops))
        assertEquals(SheetState.Full, Sheet.settleAmong(SheetState.Down, 300f, 0f, tops))
    }
}
