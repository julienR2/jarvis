package app.jarvis.launcher

import app.jarvis.launcher.core.Urls
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL

sealed interface ApiResult {
    data class Ok(val body: String) : ApiResult
    /** The login is missing or expired: the WebView will ask for it. */
    data object SignedOut : ApiResult
    /** The instance did not answer: offline, or Jarvis is down. */
    data class Unreachable(val reason: String) : ApiResult
    data class Failed(val status: Int) : ApiResult
}

/** The few calls the native side makes. Everything else is the web page's. */
class JarvisApi(private val instance: String, private val token: String?) {
    suspend fun get(path: String, auth: Boolean = true): ApiResult = withContext(Dispatchers.IO) {
        if (auth && token.isNullOrEmpty()) return@withContext ApiResult.SignedOut
        val conn = try {
            URL(Urls.api(instance, path)).openConnection() as HttpURLConnection
        } catch (e: IOException) {
            return@withContext ApiResult.Unreachable(e.message ?: "bad address")
        }
        try {
            conn.connectTimeout = 5000
            conn.readTimeout = 10000
            conn.setRequestProperty("Accept", "application/json")
            if (auth) conn.setRequestProperty("Authorization", "Bearer $token")
            val status = conn.responseCode
            when {
                status == 401 || status == 403 -> ApiResult.SignedOut
                status in 200..299 -> ApiResult.Ok(conn.inputStream.bufferedReader().use { it.readText() })
                // A proxy answering for a stopped Jarvis is "unreachable", not a failure of ours.
                status == 502 || status == 503 || status == 504 -> ApiResult.Unreachable("HTTP $status")
                else -> ApiResult.Failed(status)
            }
        } catch (e: IOException) {
            ApiResult.Unreachable(e.message ?: e.javaClass.simpleName)
        } finally {
            conn.disconnect()
        }
    }

    suspend fun conversations() = get("conversations")
    suspend fun appToken(id: String) = get("conversations/$id/app-token")
    suspend fun version() = get("launcher/version.json", auth = false)
}
