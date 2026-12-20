package app.jarvis.launcher

import app.jarvis.launcher.core.Urls
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.IOException
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URL
import java.util.UUID

sealed interface ApiResult {
    data class Ok(val body: String) : ApiResult
    /** The login is missing or expired: the WebView will ask for it. */
    data object SignedOut : ApiResult
    /** The instance did not answer: offline, or Jarvis is down. */
    data class Unreachable(val reason: String) : ApiResult
    data class Failed(val status: Int, val body: String = "") : ApiResult
}

/** A file to upload: its name, type, and how to read it. */
class Upload(val name: String, val mime: String, val open: () -> InputStream)

/**
 * The few calls the native side makes, with the owner's login — the same
 * endpoints the web page calls. Everything else is the page's.
 */
class JarvisApi(private val instance: String, private val token: String?) {
    private suspend fun call(
        method: String,
        path: String,
        auth: Boolean = true,
        contentType: String? = null,
        timeoutMs: Int = 10_000,
        /** Known ahead: sent with a Content-Length rather than chunked. */
        length: Int? = null,
        write: ((java.io.OutputStream) -> Unit)? = null,
    ): ApiResult = withContext(Dispatchers.IO) {
        if (auth && token.isNullOrEmpty()) return@withContext ApiResult.SignedOut
        Health.requests.incrementAndGet()
        val conn = try {
            URL(Urls.api(instance, path)).openConnection() as HttpURLConnection
        } catch (e: IOException) {
            return@withContext ApiResult.Unreachable(e.message ?: "bad address")
        }
        try {
            conn.requestMethod = method
            conn.connectTimeout = 5000
            conn.readTimeout = timeoutMs
            conn.setRequestProperty("Accept", "application/json")
            if (auth) conn.setRequestProperty("Authorization", "Bearer $token")
            if (write != null) {
                conn.doOutput = true
                contentType?.let { conn.setRequestProperty("Content-Type", it) }
                if (length != null) conn.setFixedLengthStreamingMode(length) else conn.setChunkedStreamingMode(64 * 1024)
                conn.outputStream.use(write)
            }
            val status = conn.responseCode
            val body = (if (status < 400) conn.inputStream else conn.errorStream)?.bufferedReader()?.use { it.readText() } ?: ""
            when {
                status == 401 -> ApiResult.SignedOut
                status in 200..299 -> ApiResult.Ok(body)
                // A proxy answering for a stopped Jarvis is "unreachable", not a failure of ours.
                status == 502 || status == 503 || status == 504 -> ApiResult.Unreachable("HTTP $status")
                else -> ApiResult.Failed(status, body)
            }
        } catch (e: IOException) {
            ApiResult.Unreachable(e.message ?: e.javaClass.simpleName)
        } finally {
            conn.disconnect()
        }
    }

    suspend fun get(path: String, auth: Boolean = true) = call("GET", path, auth)

    /**
     * With a body of its own, like [finishDictation]: a bare DELETE is refused
     * (415). Of a known length: a proxy may drop a chunked DELETE's body.
     */
    suspend fun delete(path: String) = call("DELETE", path, contentType = "application/json", length = 2) { it.write("{}".toByteArray()) }

    suspend fun postJson(path: String, json: String, timeoutMs: Int = 15_000) =
        call("POST", path, contentType = "application/json", timeoutMs = timeoutMs) { it.write(json.toByteArray()) }

    suspend fun conversations() = get("conversations")
    suspend fun sections() = get("sections")
    suspend fun appToken(id: String) = get("conversations/$id/app-token")
    suspend fun version() = get("launcher/version.json", auth = false)

    /** `POST /api/uploads`, a multipart form with one `file`, filed under the chat. */
    suspend fun upload(file: Upload, conversationId: String): ApiResult {
        val boundary = "jarvis-" + UUID.randomUUID().toString()
        val safeName = file.name.replace("\"", "'").replace("\r", " ").replace("\n", " ")
        return call("POST", "uploads?conversationId=$conversationId", contentType = "multipart/form-data; boundary=$boundary", timeoutMs = 120_000) { out ->
            out.write("--$boundary\r\nContent-Disposition: form-data; name=\"file\"; filename=\"$safeName\"\r\nContent-Type: ${file.mime}\r\n\r\n".toByteArray())
            file.open().use { it.copyTo(out, 64 * 1024) }
            out.write("\r\n--$boundary--\r\n".toByteArray())
        }
    }

    /** Dictation, streamed while spoken: PCM16 at 16 kHz from byte [offset] on (backend/src/routes/dictation.ts). */
    suspend fun appendDictation(id: String, offset: Int, pcm: ByteArray) =
        call("PUT", "dictation/$id?offset=$offset", contentType = "application/octet-stream") { it.write(pcm) }

    // A body of its own: Java's client would otherwise label a bare POST as a
    // form, which the backend refuses (415).
    suspend fun finishDictation(id: String, length: Int) =
        call("POST", "dictation/$id/finish?length=$length", contentType = "application/json", timeoutMs = 120_000) { it.write("{}".toByteArray()) }

    suspend fun dropDictation(id: String) = delete("dictation/$id")
}
