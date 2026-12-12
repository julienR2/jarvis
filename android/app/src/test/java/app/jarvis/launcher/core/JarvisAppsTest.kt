package app.jarvis.launcher.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class JarvisAppsTest {
    private val conversations = """
        [
          {"id":"a1","title":"✉️ Mail","app_path":"apps/mail","parent_id":null,"archived_at":null,"unread_count":2,"app_badge":5,"updated_at":10},
          {"id":"a2","title":"✅ To-do","app_path":"apps/todo","unread_count":0,"app_badge":null,"updated_at":20},
          {"id":"c1","title":"💬 Just a chat","app_path":null,"unread_count":3},
          {"id":"t1","title":"# thread with app","app_path":"apps/x","parent_id":"a1"},
          {"id":"z1","title":"🗑️ Old app","app_path":"apps/old","archived_at":1700000000},
          {"id":"b1","title":"Budget","app_path":"apps/budget","unread_count":-1}
        ]
    """.trimIndent()

    @Test fun `only top-level, live chats with an app, sorted by name`() {
        val apps = JarvisApps.fromConversations(conversations)
        assertEquals(listOf("Budget", "Mail", "To-do"), apps.map { it.name })
        val mail = apps.first { it.id == "a1" }
        assertEquals("✉️", mail.emoji)
        assertEquals(2, mail.unread)
        assertEquals(5, mail.appBadge)
        assertEquals("apps/mail", mail.appPath)
        val todo = apps.first { it.id == "a2" }
        assertEquals(0, todo.appBadge)
        val budget = apps.first { it.id == "b1" }
        assertNull(budget.emoji)
        assertEquals(0, budget.unread)
    }

    @Test fun `the cache round-trips, and a broken cache is empty`() {
        val apps = JarvisApps.fromConversations(conversations)
        assertEquals(apps, JarvisApps.fromCache(JarvisApps.toCache(apps)))
        assertEquals(emptyList<JarvisApp>(), JarvisApps.fromCache("{nope"))
        assertEquals(emptyList<JarvisApp>(), JarvisApps.fromCache(null))
    }

    @Test fun `the app token`() {
        assertEquals("abc", JarvisApps.parseAppToken("""{"token":"abc"}"""))
        assertNull(JarvisApps.parseAppToken("""{"error":"Not found"}"""))
        assertNull(JarvisApps.parseAppToken("<html>"))
    }

    @Test fun `chats are top-level, live, without an app, most recent first`() {
        val json = """
            [
              {"id":"a1","title":"✉️ Mail","app_path":"apps/mail","updated_at":50},
              {"id":"c1","title":"💬 Just a chat","app_path":null,"updated_at":10},
              {"id":"c2","title":"Plans","app_path":"","updated_at":30},
              {"id":"t1","title":"# a thread","parent_id":"c1","updated_at":40},
              {"id":"z1","title":"Old","archived_at":1700000000,"updated_at":60},
              {"id":"e1","title":"  ","updated_at":70}
            ]
        """.trimIndent()
        val chats = JarvisApps.chatsFromConversations(json)
        assertEquals(listOf("c2", "c1"), chats.map { it.id })
        assertEquals("💬", chats[1].emoji)
        assertEquals("Just a chat", chats[1].name)
        assertEquals(chats, JarvisApps.chatsFromCache(JarvisApps.chatsToCache(chats)))
        assertEquals(emptyList<JarvisChat>(), JarvisApps.chatsFromCache("[nope"))
    }
}
