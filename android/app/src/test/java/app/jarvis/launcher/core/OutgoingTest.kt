package app.jarvis.launcher.core

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Test

class OutgoingTest {
    @Test fun `a transcript goes after the typed text, on its own line`() {
        assertEquals("book the garage", Outgoing.withTranscript("", " book the garage "))
        assertEquals("note:\nbook the garage", Outgoing.withTranscript("note: ", "book the garage"))
        assertEquals("kept", Outgoing.withTranscript("kept", "  "))
    }

    @Test fun `the message body carries the upload answers as they came`() {
        val att = """{"id":"u1","filename":"a.jpg","originalName":"a.jpg","mimetype":"image/jpeg","size":3,"url":"/x","path":"/p"}"""
        val body = JSONObject(Outgoing.messageBody(" hi ", listOf(att)))
        assertEquals("hi", body.getString("content"))
        assertEquals("u1", body.getJSONArray("attachments").getJSONObject(0).getString("id"))
        assertFalse(JSONObject(Outgoing.messageBody("hi", emptyList())).has("attachments"))
    }

    @Test fun `answers`() {
        assertEquals("c1", Outgoing.id("""{"id":"c1","title":"New chat"}"""))
        assertNull(Outgoing.id("nope"))
        assertEquals("hello", Outgoing.transcript("""{"transcript":"hello"}"""))
        assertEquals(64000, Outgoing.received("""{"received":64000}"""))
        assertNull(Outgoing.received("""{"error":"x"}"""))
    }
}
