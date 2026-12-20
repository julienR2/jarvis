package app.jarvis.launcher.core

import org.json.JSONArray
import org.json.JSONObject

/** Where the bar sends. */
sealed interface Destination {
    /** ✳: a new chat, created first. */
    data object NewChat : Destination
    /** A chat or a thread (a thread is a conversation of its own). */
    data class Chat(val id: String) : Destination
    /** ＋ in the sheet: a new thread of [parent], made by this first message. */
    data class NewThread(val parent: String) : Destination
}

/** The pure part of the home bar's sending: what goes in the requests, and what comes back. */
object Outgoing {
    /** A transcript lands after what is typed, on its own line, as in Jarvis's composer. */
    fun withTranscript(text: String, transcript: String): String {
        val t = transcript.trim()
        val base = text.trimEnd()
        return when {
            t.isEmpty() -> text
            base.isEmpty() -> t
            else -> "$base\n$t"
        }
    }

    /** `{ content, attachments }` for `POST /api/conversations/:id/messages`; attachments are the upload answers, as is. */
    fun messageBody(text: String, attachments: List<String>): String = JSONObject().apply {
        put("content", text.trim())
        if (attachments.isNotEmpty()) put("attachments", JSONArray(attachments.map { JSONObject(it) }))
    }.toString()

    fun id(json: String): String? = try { JSONObject(json).optString("id").takeIf { it.isNotEmpty() } } catch (_: Exception) { null }

    fun transcript(json: String): String? = try {
        JSONObject(json).takeIf { it.has("transcript") }?.optString("transcript")
    } catch (_: Exception) {
        null
    }

    /** What the speech service holds of a dictation (`{ received }`), where to resume from. */
    fun received(json: String): Int? = try {
        JSONObject(json).takeIf { it.has("received") }?.optInt("received")
    } catch (_: Exception) {
        null
    }
}
