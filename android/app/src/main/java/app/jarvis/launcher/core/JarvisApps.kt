package app.jarvis.launcher.core

import org.json.JSONArray
import org.json.JSONObject

/** A Jarvis app: a chat with an app, as the launcher draws it. */
data class JarvisApp(
    val id: String,
    val name: String,
    val emoji: String?,
    /** Replies not yet read. */
    val unread: Int,
    /** The count the app set itself (jarvis.setBadge): state, like mail to deal with. */
    val appBadge: Int,
    /** `apps/<slug>` in the workspace. */
    val appPath: String,
    val updatedAt: Long,
) {
    val key: String get() = ItemKey.jarvis(id)
}

/**
 * The list comes from `GET /api/conversations`, the endpoint the sidebar
 * itself loads, called with the owner's login. A Jarvis app is a chat with
 * an app (`app_path`), at the top level (not a thread), not archived.
 */
object JarvisApps {
    private fun JSONObject.str(k: String): String? = if (!has(k) || isNull(k)) null else optString(k)
    private fun JSONObject.num(k: String): Long = if (!has(k) || isNull(k)) 0 else optLong(k)

    fun fromConversations(json: String): List<JarvisApp> {
        val arr = JSONArray(json)
        val out = ArrayList<JarvisApp>()
        for (i in 0 until arr.length()) {
            val c = arr.optJSONObject(i) ?: continue
            val appPath = c.str("app_path")?.takeIf { it.isNotBlank() } ?: continue
            if (c.str("parent_id") != null || c.num("archived_at") != 0L) continue
            val id = c.str("id") ?: continue
            val (emoji, name) = Emoji.split(c.str("title") ?: "")
            out += JarvisApp(
                id = id,
                name = name.ifEmpty { "App" },
                emoji = emoji,
                unread = c.num("unread_count").toInt().coerceAtLeast(0),
                appBadge = c.num("app_badge").toInt().coerceAtLeast(0),
                appPath = appPath,
                updatedAt = c.num("updated_at"),
            )
        }
        return out.sortedBy { it.name.lowercase() }
    }

    fun toCache(apps: List<JarvisApp>): String = JSONArray().apply {
        apps.forEach {
            put(JSONObject().apply {
                put("id", it.id); put("name", it.name); put("emoji", it.emoji ?: JSONObject.NULL)
                put("unread", it.unread); put("appBadge", it.appBadge); put("appPath", it.appPath)
                put("updatedAt", it.updatedAt)
            })
        }
    }.toString()

    fun fromCache(json: String?): List<JarvisApp> {
        if (json.isNullOrBlank()) return emptyList()
        return try {
            val arr = JSONArray(json)
            (0 until arr.length()).mapNotNull { i ->
                val o = arr.optJSONObject(i) ?: return@mapNotNull null
                JarvisApp(
                    id = o.str("id") ?: return@mapNotNull null,
                    name = o.str("name") ?: "",
                    emoji = o.str("emoji"),
                    unread = o.optInt("unread"),
                    appBadge = o.optInt("appBadge"),
                    appPath = o.str("appPath") ?: "",
                    updatedAt = o.optLong("updatedAt"),
                )
            }
        } catch (_: Exception) {
            emptyList()
        }
    }

    /** `{ "token": "…" }` from `/api/conversations/:id/app-token`. */
    fun parseAppToken(json: String): String? = try {
        JSONObject(json).str("token")?.takeIf { it.isNotEmpty() }
    } catch (_: Exception) {
        null
    }
}
