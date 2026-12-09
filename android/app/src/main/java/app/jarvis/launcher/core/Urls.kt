package app.jarvis.launcher.core

import java.net.URI
import java.net.URLEncoder

/**
 * The instance's address — what the owner types on first run — and what lives
 * under it. An instance may sit under a path (`https://host/jarvis`): the SPA,
 * the API and the APK are all below that base.
 */
object Urls {
    /** `jarvis.example.com/` → `https://jarvis.example.com`; null when it is not an address. */
    fun normalizeInstance(input: String): String? {
        var s = input.trim()
        if (s.isEmpty() || s.any { it.isWhitespace() }) return null
        if (!s.contains("://")) s = "https://$s"
        val uri = try { URI(s) } catch (_: Exception) { return null }
        val scheme = uri.scheme?.lowercase() ?: return null
        if (scheme != "http" && scheme != "https") return null
        val host = uri.host ?: return null
        if (host.isEmpty()) return null
        val port = if (uri.port == -1) "" else ":${uri.port}"
        val path = (uri.rawPath ?: "").trimEnd('/')
        return "$scheme://${host.lowercase()}$port$path"
    }

    private fun origin(uri: URI): String? {
        val scheme = uri.scheme?.lowercase() ?: return null
        val host = uri.host?.lowercase() ?: return null
        val port = when {
            uri.port != -1 -> uri.port
            scheme == "https" -> 443
            scheme == "http" -> 80
            else -> -1
        }
        return "$scheme://$host:$port"
    }

    fun sameOrigin(a: String, b: String): Boolean {
        val oa = try { origin(URI(a)) } catch (_: Exception) { null } ?: return false
        return oa == (try { origin(URI(b)) } catch (_: Exception) { null })
    }

    /** Is [url] a page of the instance (same origin, under its base path)? */
    fun isInside(url: String, instance: String): Boolean {
        val u = try { URI(url) } catch (_: Exception) { return false }
        val i = try { URI(instance) } catch (_: Exception) { return false }
        if (origin(u) == null || origin(u) != origin(i)) return false
        val base = (i.rawPath ?: "").trimEnd('/')
        val path = u.rawPath ?: ""
        return base.isEmpty() || path == base || path.startsWith("$base/")
    }

    /** The part of [url] after the instance's base: `/c/42?view=app`. Null when outside. */
    fun pathWithin(url: String, instance: String): String? {
        if (!isInside(url, instance)) return null
        val u = URI(url)
        val base = (URI(instance).rawPath ?: "").trimEnd('/')
        val path = (u.rawPath ?: "").removePrefix(base).ifEmpty { "/" }
        return path + (u.rawQuery?.let { "?$it" } ?: "")
    }

    /**
     * Whether a page of the instance is the single-page app, where the launcher
     * can switch route in place. `/api/…` (an app's page, a file) is not.
     */
    fun isAppShell(url: String, instance: String): Boolean {
        val p = pathWithin(url, instance) ?: return false
        return !(p == "/api" || p.startsWith("/api/") || p.startsWith("/api?"))
    }

    fun api(instance: String, path: String): String = "$instance/api/${path.removePrefix("/")}"

    /**
     * An app's link, as Jarvis's own "Copy app link" builds it: on the apps
     * origin when the instance has one (it is not under the base path then),
     * else under the instance.
     */
    fun appLink(instance: String, appsOrigin: String?, appPath: String, token: String): String {
        val slug = appPath.removePrefix("apps/").trim('/')
        val root = appsOrigin?.trimEnd('/')?.takeIf { it.isNotEmpty() } ?: instance
        return "$root/api/apps/$slug/index.html?token=${URLEncoder.encode(token, "UTF-8")}"
    }

    /** The route that opens a new chat's composer (TodayPage's `?compose=`). */
    fun composeRoute(mode: String, text: String? = null, nonce: Long = System.currentTimeMillis()): String {
        val q = StringBuilder("/?compose=$mode&at=$nonce")
        if (!text.isNullOrBlank()) q.append("&text=").append(URLEncoder.encode(text, "UTF-8").replace("+", "%20"))
        return q.toString()
    }
}
