package app.jarvis.launcher.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class AimTest {
    private val list = """[
      {"id":"c1","title":"🚗 Car","parent_id":null,"archived_at":null,"section_id":"s1","updated_at":100,"unread_count":0},
      {"id":"t1","title":"Garage quote","parent_id":"c1","archived_at":null,"updated_at":300,"unread_count":2},
      {"id":"c2","title":"✅ Todo","app_path":"apps/todo","parent_id":null,"archived_at":null,"section_id":null,"updated_at":250,"unread_count":0},
      {"id":"c3","title":"Old","parent_id":null,"archived_at":5,"updated_at":900,"unread_count":1},
      {"id":"t3","title":"Under an archived chat","parent_id":"c3","archived_at":null,"updated_at":800,"unread_count":1},
      {"id":"t4","title":"Archived thread","parent_id":"c1","archived_at":7,"updated_at":700,"unread_count":0},
      {"id":"c4","title":"🏛️ House","parent_id":null,"archived_at":null,"section_id":"s2","updated_at":200,"unread_count":1},
      {"id":"c5","title":"Plain","parent_id":null,"archived_at":null,"section_id":"gone","updated_at":50,"unread_count":0},
      {"id":"c6","title":"🌍 Trip","parent_id":null,"archived_at":null,"section_id":"s1","updated_at":40,"unread_count":0}
    ]"""
    private val refs = Aiming.refs(list)

    @Test fun `chats and threads, archived ones out, most recent first`() {
        assertEquals(listOf("t1", "c2", "c4", "c1", "c5", "c6"), refs.map { it.id })
        val t = refs.first()
        assertTrue(t.isThread)
        assertEquals("c1", t.chat)
        assertEquals("🚗", t.emoji)
        assertEquals("Car", t.name)
        assertEquals("Garage quote", t.threadTitle)
        assertEquals("s1", t.section)
        assertTrue(t.unread)
    }

    @Test fun `the stack is the five most recent, chats and threads alike`() {
        assertEquals(listOf("t1", "c2", "c4", "c1", "c5"), Aiming.recent(refs).map { it.id })
    }

    @Test fun `the icon's dot, news in a recent entry other than the aim`() {
        assertTrue(Aiming.news(refs, null))
        val onThread = refs.first().aim()
        // t1 is the aim; c4 still has news.
        assertTrue(Aiming.news(refs, onThread))
        val quiet = refs.map { if (it.id == "c4") it.copy(unread = false) else it }
        assertFalse(Aiming.news(quiet, onThread))
        assertTrue(Aiming.news(quiet, null))
        assertTrue(Aiming.unread(quiet, onThread))
    }

    @Test fun `what the bar says, by aim`() {
        assertEquals("New chat…", Aiming.placeholder(null))
        val car = Aim(chat = "c1", title = "🚗 Car")
        assertEquals("Tell Car…", Aiming.placeholder(car))
        assertEquals("Reply in 🧵 Garage quote…", Aiming.placeholder(car.copy(thread = "t1", threadTitle = "Garage quote")))
        assertEquals("Reply in the thread…", Aiming.placeholder(car.copy(thread = "t1")))
        assertEquals("Start a thread in Car…", Aiming.placeholder(car.copy(newThread = true)))
        // A chat just made, not titled yet.
        assertEquals("Reply…", Aiming.placeholder(Aim(chat = "n1", title = "")))
    }

    @Test fun `where it sends, and the sheet's tab for it`() {
        val car = Aim(chat = "c1", title = "🚗 Car")
        assertEquals(Destination.Chat("c1"), car.destination)
        assertEquals("chat", car.tab)
        assertEquals(Destination.Chat("t1"), car.copy(thread = "t1").destination)
        assertEquals("thread:t1", car.copy(thread = "t1").tab)
        assertEquals(Destination.NewThread("c1"), car.copy(newThread = true).destination)
        assertEquals("new", car.copy(newThread = true).tab)
        assertEquals("app", car.copy(onApp = true).tab)
    }

    @Test fun `after sending, the bar is aimed where it went`() {
        assertEquals(Aim(chat = "n1", title = ""), Aiming.afterSend(null, Destination.NewChat, "n1"))
        val plus = Aim(chat = "c1", title = "🚗 Car", newThread = true)
        assertEquals(Aim(chat = "c1", title = "🚗 Car", thread = "t9"), Aiming.afterSend(plus, Destination.NewThread("c1"), "t9"))
        val car = Aim(chat = "c1", title = "🚗 Car")
        assertEquals(car, Aiming.afterSend(car, Destination.Chat("c1"), "c1"))
    }

    @Test fun `the aim follows the sheet's tab`() {
        fun info(tab: String, thread: String? = null, newThread: Boolean = false) =
            SheetInfo("c1", "🚗 Car", tab, thread, thread?.let { "Garage" }, newThread, thread ?: "c1", "", false)
        assertEquals(Aim("c1", "🚗 Car"), Aiming.fromSheet(info("chat")))
        assertEquals(Aim("c1", "🚗 Car", onApp = true), Aiming.fromSheet(info("app")))
        assertEquals(Aim("c1", "🚗 Car", thread = "t1", threadTitle = "Garage"), Aiming.fromSheet(info("thread:t1", "t1")))
        assertEquals(Aim("c1", "🚗 Car", newThread = true), Aiming.fromSheet(info("thread:new", newThread = true)))
    }

    @Test fun `every chat by topic, as the sidebar files them`() {
        val topics = Aiming.topics("""[{"id":"s1","name":"Life"},{"id":"s2","name":"Home"},{"id":"s3","name":"Empty"}]""")
        val groups = Aiming.byTopic(refs, topics)
        assertEquals(listOf("Life", "Home", null), groups.map { it.name })
        assertEquals(listOf("c1", "c6"), groups[0].chats.map { it.id })
        assertEquals(listOf("c4"), groups[1].chats.map { it.id })
        // No topic, or one that is gone.
        assertEquals(listOf("c2", "c5"), groups[2].chats.map { it.id })
    }

    @Test fun `searching every chat`() {
        val found = Aiming.byTopic(refs, emptyList(), "tri")
        assertEquals(listOf("c6"), found.single().chats.map { it.id })
        assertTrue(Aiming.byTopic(refs, emptyList(), "zzz").isEmpty())
    }

    @Test fun `the icon's gestures`() {
        assertNull(Aiming.move(5f, -5f, 10f))
        assertEquals(IconMove.Stack, Aiming.move(3f, -20f, 10f))
        assertEquals(IconMove.Stack, Aiming.move(-3f, 20f, 10f))
        assertEquals(IconMove.Right, Aiming.move(20f, 4f, 10f))
        assertEquals(IconMove.Left, Aiming.move(-20f, 4f, 10f))
        // Up the stack as the finger goes up, one entry per step, within it.
        assertEquals(2, Aiming.pick(2, 0f, 40f, 5))
        assertEquals(3, Aiming.pick(2, -40f, 40f, 5))
        assertEquals(4, Aiming.pick(2, -400f, 40f, 5))
        assertEquals(0, Aiming.pick(2, 400f, 40f, 5))
        assertEquals(-1, Aiming.pick(0, 0f, 40f, 0))
    }

    @Test fun `kept on the phone`() {
        val aim = Aim("c1", "🚗 Car", thread = "t1", threadTitle = "Garage", onApp = false)
        assertEquals(aim, Aiming.decode(Aiming.encode(aim)))
        assertNull(Aiming.decode(Aiming.encode(null)))
        assertNull(Aiming.decode("not json"))
        assertEquals(refs, Aiming.refsFromCache(Aiming.refsToCache(refs)))
        val topics = listOf(Topic("s1", "Life"))
        assertEquals(topics, Aiming.topicsFromCache(Aiming.topicsToCache(topics)))
    }

    @Test fun `a Jarvis app opens on its app tab, its chat or ＋, aimed at its chat`() {
        val app = JarvisApp("a1", "Todo", "✅", 0, 0, "apps/todo", 0)
        val open = Aiming.openApp(app)
        assertEquals(Aim(chat = "a1", title = "✅ Todo", onApp = true), open)
        assertEquals("app", open.tab)
        assertEquals("Todo", open.name)
        assertEquals("chat", Aiming.openApp(app, "chat").tab)
        assertEquals("new", Aiming.openApp(app, "thread").tab)
        assertEquals(Destination.NewThread("a1"), Aiming.openApp(app, "thread").destination)
        assertEquals("Todo", Aiming.openApp(app.copy(emoji = null)).title)
        val chat = Aiming.openChat(JarvisChat("c1", "Car", "🚗", 0))
        assertEquals("🚗 Car", chat.title)
        assertEquals("chat", chat.tab)
    }
}
