package app.jarvis.launcher

import android.annotation.SuppressLint
import android.content.Context
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.net.Uri
import android.provider.OpenableColumns
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import app.jarvis.launcher.core.Destination
import app.jarvis.launcher.core.Outgoing
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.ByteArrayOutputStream
import java.util.UUID

/** A file picked in the home bar, uploaded when the message is sent. */
data class Picked(val uri: Uri, val name: String, val mime: String)

/**
 * The home screen's bar: a new chat's composer, native, behaving like
 * Jarvis's own. Typing keeps a draft on the phone. The mic records here and
 * streams to Jarvis's dictation as it is spoken (the same endpoint the web
 * composer uses), then: ✕ cancels, ✎ puts the transcript in the field to
 * edit first, ➤ sends once transcribed. Send creates the chat, uploads the
 * files and posts the message, then hands the new chat's id to [onSent].
 */
class Composer(context: Context, private val scope: CoroutineScope, private val api: () -> JarvisApi?) {
    private val ctx = context.applicationContext
    private val store = Store(context)

    var text by mutableStateOf(store.draft ?: "")
        private set
    var files by mutableStateOf<List<Picked>>(emptyList())
        private set
    var sending by mutableStateOf(false)
        private set
    var recording by mutableStateOf(false)
        private set
    var transcribing by mutableStateOf(false)
        private set
    /** Seconds recorded so far. */
    var seconds by mutableStateOf(0)
        private set

    val canSend get() = !sending && !transcribing && (text.isNotBlank() || files.isNotEmpty())

    fun edit(value: String) {
        text = value
        store.draft = value.ifEmpty { null }
    }

    /** The draft as the phone keeps it: the home screen's bar and the sheet's are the same bar. */
    fun reloadDraft() {
        if (!sending && !recording && !transcribing) text = store.draft ?: ""
    }

    fun attach(uris: List<Uri>) {
        files = files + uris.map { uri ->
            var name = uri.lastPathSegment ?: "file"
            ctx.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { c ->
                if (c.moveToFirst() && !c.isNull(0)) name = c.getString(0)
            }
            Picked(uri, name, ctx.contentResolver.getType(uri) ?: "application/octet-stream")
        }
    }

    fun detach(file: Picked) {
        files = files - file
    }

    // ── sending ──────────────────────────────────────────────────────────────

    /** What a failed send says; the draft is kept. */
    sealed interface Failure {
        data object Unreachable : Failure
        data object SignedOut : Failure
        data object Failed : Failure
        /** The recording couldn't be turned into text. */
        data object Transcription : Failure
    }

    /**
     * Sends what is in the bar to [to] — a new chat (the bar's ✳), a chat or
     * thread, or a new thread of a chat (what the sheet shows, [SheetInfo.destination]) —
     * and hands the conversation it went to to [onSent].
     */
    fun send(onSent: (String) -> Unit, onFailed: (Failure) -> Unit, to: Destination = Destination.NewChat) {
        if (!canSend) return
        val api = api() ?: return onFailed(Failure.SignedOut)
        sending = true
        scope.launch {
            val out = deliver(api, text, files, to)
            sending = false
            out.fold(
                onSuccess = { id ->
                    edit("")
                    files = emptyList()
                    onSent(id)
                },
                onFailure = { onFailed((it as? SendError)?.why ?: Failure.Failed) },
            )
        }
    }

    private class SendError(val why: Failure) : Exception()

    private fun ApiResult.orThrow(): String = when (this) {
        is ApiResult.Ok -> body
        ApiResult.SignedOut -> throw SendError(Failure.SignedOut)
        is ApiResult.Unreachable -> throw SendError(Failure.Unreachable)
        is ApiResult.Failed -> throw SendError(Failure.Failed)
    }

    private suspend fun deliver(api: JarvisApi, text: String, files: List<Picked>, to: Destination): Result<String> = runCatching {
        // A new chat first, so its uploads are filed under it, as Jarvis does.
        val id = when (to) {
            Destination.NewChat -> Outgoing.id(api.postJson("conversations", "{}").orThrow()) ?: throw SendError(Failure.Failed)
            is Destination.Chat -> to.id
            is Destination.NewThread -> to.parent
        }
        val attachments = files.map { f ->
            api.upload(Upload(f.name, f.mime) { ctx.contentResolver.openInputStream(f.uri) ?: error("unreadable") }, id).orThrow()
        }
        val body = Outgoing.messageBody(text, attachments)
        when (to) {
            // A thread is made by its first message (POST …/threads answers with it).
            is Destination.NewThread -> Outgoing.id(api.postJson("conversations/$id/threads", body).orThrow()) ?: throw SendError(Failure.Failed)
            else -> {
                api.postJson("conversations/$id/messages", body).orThrow()
                id
            }
        }
    }

    // ── dictation ────────────────────────────────────────────────────────────

    private var recorder: AudioRecord? = null
    private var pcm = ByteArrayOutputStream()
    private var dictationId: String? = null
    private var received = 0
    private var captureJob: Job? = null
    private var streamJob: Job? = null

    /** Recording needs RECORD_AUDIO; the caller has asked for it. */
    @SuppressLint("MissingPermission")
    fun startRecording(): Boolean {
        if (recording || transcribing) return false
        val min = AudioRecord.getMinBufferSize(RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
        val rec = try {
            AudioRecord(MediaRecorder.AudioSource.VOICE_RECOGNITION, RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, maxOf(min, RATE))
        } catch (_: Exception) {
            return false
        }
        if (rec.state != AudioRecord.STATE_INITIALIZED) {
            rec.release()
            return false
        }
        recorder = rec
        pcm = ByteArrayOutputStream()
        received = 0
        dictationId = UUID.randomUUID().toString()
        seconds = 0
        recording = true
        rec.startRecording()
        captureJob = scope.launch(Dispatchers.IO) {
            val buf = ByteArray(RATE / 5 * 2)
            while (isActive) {
                val n = rec.read(buf, 0, buf.size)
                if (n <= 0) break
                synchronized(pcm) { pcm.write(buf, 0, n) }
                val s = synchronized(pcm) { pcm.size() } / (RATE * 2)
                if (s != seconds) withContext(Dispatchers.Main) { seconds = s }
            }
        }
        // Sent as it is spoken, a second at a time, so finishing waits on the last second only.
        streamJob = scope.launch {
            while (isActive) {
                delay(1000)
                push()
            }
        }
        return true
    }

    /** What the service doesn't hold yet, from where it says it stands. Best effort: finishing retries. */
    private suspend fun push() {
        val id = dictationId ?: return
        val api = api() ?: return
        val all = synchronized(pcm) { pcm.toByteArray() }
        if (all.size <= received) return
        when (val r = api.appendDictation(id, received, all.copyOfRange(received, all.size))) {
            is ApiResult.Ok -> Outgoing.received(r.body)?.let { received = it }
            is ApiResult.Failed -> Outgoing.received(r.body)?.let { received = it }
            else -> Unit
        }
    }

    private suspend fun stopCapture(): ByteArray {
        streamJob?.cancel()
        recorder?.let {
            try { it.stop() } catch (_: Exception) {}
        }
        captureJob?.join()
        recorder?.release()
        recorder = null
        recording = false
        return synchronized(pcm) { pcm.toByteArray() }
    }

    fun cancelRecording() {
        val id = dictationId
        scope.launch {
            stopCapture()
            dictationId = null
            if (id != null) api()?.dropDictation(id)
        }
    }

    /** Stops, waits for the transcript, and puts it in the field ([andSend]: then sends). */
    fun finishRecording(andSend: Boolean, onSent: (String) -> Unit, onFailed: (Failure) -> Unit, to: Destination = Destination.NewChat) {
        scope.launch {
            val all = stopCapture()
            val id = dictationId ?: return@launch
            dictationId = null
            if (all.isEmpty()) return@launch
            transcribing = true
            val transcript = transcribe(id, all)
            transcribing = false
            when (transcript) {
                null -> onFailed(Failure.Transcription)
                else -> {
                    edit(Outgoing.withTranscript(text, transcript))
                    if (andSend) send(onSent, onFailed, to)
                }
            }
        }
    }

    /** Finishing, after sending whatever the service says it lacks (a dropped connection mid-dictation). */
    private suspend fun transcribe(id: String, all: ByteArray): String? {
        val api = api() ?: return null
        repeat(6) { attempt ->
            if (received < all.size) {
                when (val r = api.appendDictation(id, received, all.copyOfRange(received, all.size))) {
                    is ApiResult.Ok -> Outgoing.received(r.body)?.let { received = it }
                    is ApiResult.Failed -> Outgoing.received(r.body)?.let { received = it }
                    else -> { delay(1000L * (attempt + 1)); return@repeat }
                }
            }
            when (val r = api.finishDictation(id, all.size)) {
                is ApiResult.Ok -> return Outgoing.transcript(r.body) ?: ""
                is ApiResult.Failed -> if (r.status == 409) Outgoing.received(r.body)?.let { received = it } else return null
                is ApiResult.Unreachable -> delay(1000L * (attempt + 1))
                ApiResult.SignedOut -> return null
            }
        }
        return null
    }

    companion object {
        const val RATE = 16000
    }
}
