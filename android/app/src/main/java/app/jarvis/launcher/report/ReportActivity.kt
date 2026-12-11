package app.jarvis.launcher.report

import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Paint
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.util.Base64
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.dp
import androidx.lifecycle.lifecycleScope
import app.jarvis.launcher.ApiResult
import app.jarvis.launcher.Health
import app.jarvis.launcher.JarvisApi
import app.jarvis.launcher.Store
import app.jarvis.launcher.core.Fit
import app.jarvis.launcher.ui.JarvisTheme
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.File

private val MARK = Color(0xFFE53935)

/**
 * A bug report for the launcher: the screenshot, marks drawn on it with a
 * finger (circle it, point at it), one comment, Send. It lands in
 * agent/data/launcher/reports on the instance, where the launcher's
 * scheduled agent picks it up (android/AGENT.md).
 */
class ReportActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        val shot = intent.getStringExtra(EXTRA_FILE)?.let { BitmapFactory.decodeFile(it) }
            ?: sharedImage(intent)?.let { uri -> contentResolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it) } }
        val source = if (intent.action == Intent.ACTION_SEND) "share" else intent.getStringExtra(EXTRA_SOURCE) ?: "button"
        setContent { JarvisTheme { ReportScreen(shot, onCancel = ::finish, onSend = { comment, marked -> send(comment, marked, source) }) } }
    }

    @Suppress("DEPRECATION")
    private fun sharedImage(i: Intent): Uri? =
        if (Build.VERSION.SDK_INT >= 33) i.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java) else i.getParcelableExtra(Intent.EXTRA_STREAM)

    private fun send(comment: String, marked: Bitmap?, source: String) {
        lifecycleScope.launch {
            val body = withContext(Dispatchers.Default) { ReportQueue.body(this@ReportActivity, comment, marked, source) }
            val ok = ReportQueue.send(this@ReportActivity, body)
            if (!ok) ReportQueue.keep(this@ReportActivity, body)
            Toast.makeText(
                this@ReportActivity,
                if (ok) "Report sent" else "Jarvis is unreachable — the report will go when it's back",
                Toast.LENGTH_SHORT,
            ).show()
            finish()
        }
    }

    companion object {
        private const val EXTRA_FILE = "file"
        private const val EXTRA_SOURCE = "source"

        fun open(c: Context, shot: File?, source: String = "button") {
            c.startActivity(
                Intent(c, ReportActivity::class.java)
                    .putExtra(EXTRA_FILE, shot?.absolutePath)
                    .putExtra(EXTRA_SOURCE, source)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK),
            )
        }
    }
}

/** Reports that couldn't be sent wait in the app's files, and go the next time the home screen shows. */
object ReportQueue {
    private fun dir(c: Context) = File(c.filesDir, "reports-pending").apply { mkdirs() }

    fun body(c: Context, comment: String, marked: Bitmap?, source: String): String {
        val png = marked?.let { b -> ByteArrayOutputStream().also { b.compress(Bitmap.CompressFormat.PNG, 100, it) }.toByteArray() }
        return JSONObject().apply {
            put("comment", comment.trim())
            put("image", png?.let { Base64.encodeToString(it, Base64.NO_WRAP) } ?: JSONObject.NULL)
            put("meta", Health.reportMeta(c, mapOf("source" to source, "takenAt" to java.time.Instant.now().toString())))
        }.toString()
    }

    suspend fun send(c: Context, body: String): Boolean {
        val store = Store(c)
        val api = JarvisApi(store.instance ?: return false, store.token)
        return api.postJson("launcher/reports", body, timeoutMs = 60_000) is ApiResult.Ok
    }

    fun keep(c: Context, body: String) {
        File(dir(c), "report-${System.currentTimeMillis()}.json").writeText(body)
    }

    /** Whatever waits, oldest first; stops at the first that still doesn't go. */
    suspend fun flush(c: Context) {
        val files = withContext(Dispatchers.IO) { dir(c).listFiles()?.sortedBy { it.name }.orEmpty() }
        for (f in files) {
            if (!send(c, withContext(Dispatchers.IO) { f.readText() })) return
            withContext(Dispatchers.IO) { f.delete() }
        }
    }
}

/** Strokes in the screenshot's own pixels. */
private typealias Mark = List<Offset>

@Composable
private fun ReportScreen(shot: Bitmap?, onCancel: () -> Unit, onSend: (String, Bitmap?) -> Unit) {
    val strokes = remember { mutableStateListOf<Mark>() }
    var current by remember { mutableStateOf<List<Offset>>(emptyList()) }
    var comment by remember { mutableStateOf("") }
    var sending by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    val markWidthDp = 5.dp
    Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
        Column(Modifier.fillMaxSize().safeDrawingPadding().imePadding()) {
            Row(Modifier.fillMaxWidth().padding(horizontal = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                TextButton(onClick = onCancel, enabled = !sending) { Text("Cancel") }
                Text("Report a bug", style = MaterialTheme.typography.titleMedium, modifier = Modifier.weight(1f))
                if (shot != null) {
                    TextButton(onClick = { if (strokes.isNotEmpty()) strokes.removeAt(strokes.lastIndex) }, enabled = strokes.isNotEmpty() && !sending) { Text("Undo") }
                    TextButton(onClick = { strokes.clear() }, enabled = strokes.isNotEmpty() && !sending) { Text("Clear") }
                }
            }
            if (shot != null) {
                BoxWithConstraints(Modifier.weight(1f).fillMaxWidth().padding(horizontal = 12.dp).background(Color.Black.copy(alpha = 0.06f))) {
                    val density = LocalDensity.current
                    val fit = with(density) { Fit(maxWidth.toPx(), maxHeight.toPx(), shot.width.toFloat(), shot.height.toFloat()) }
                    val strokePx = with(density) { markWidthDp.toPx() }
                    Image(shot.asImageBitmap(), contentDescription = "Screenshot", contentScale = ContentScale.Fit, modifier = Modifier.fillMaxSize())
                    Canvas(
                        Modifier.fillMaxSize().pointerInput(fit) {
                            detectDragGestures(
                                onDragStart = { p -> if (!sending) current = listOf(fit.toImage(p.x, p.y).let { Offset(it.first, it.second) }) },
                                onDrag = { change, _ ->
                                    if (!sending) current = current + fit.toImage(change.position.x, change.position.y).let { Offset(it.first, it.second) }
                                },
                                onDragEnd = {
                                    if (current.size > 1) strokes.add(current)
                                    current = emptyList()
                                },
                            )
                        },
                    ) {
                        (strokes + listOf(current)).forEach { s ->
                            if (s.size < 2) return@forEach
                            val path = Path()
                            s.forEachIndexed { i, p ->
                                val (x, y) = fit.toBox(p.x, p.y)
                                if (i == 0) path.moveTo(x, y) else path.lineTo(x, y)
                            }
                            drawPath(path, MARK, style = Stroke(width = strokePx, cap = StrokeCap.Round, join = StrokeJoin.Round))
                        }
                    }
                }
                Text(
                    "Draw on the screenshot to circle or point at what's wrong.",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onBackground.copy(alpha = 0.6f),
                    modifier = Modifier.padding(horizontal = 16.dp, vertical = 6.dp),
                )
            } else {
                Text(
                    "No screenshot this time — describe what happened.",
                    style = MaterialTheme.typography.bodyMedium,
                    modifier = Modifier.padding(16.dp).weight(1f),
                )
            }
            Row(Modifier.fillMaxWidth().padding(12.dp), verticalAlignment = Alignment.Bottom, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedTextField(
                    value = comment,
                    onValueChange = { comment = it },
                    placeholder = { Text("What's wrong, or what should it do?") },
                    maxLines = 5,
                    enabled = !sending,
                    modifier = Modifier.weight(1f),
                )
                Button(
                    onClick = {
                        sending = true
                        scope.launch {
                            val marked = shot?.let { withContext(Dispatchers.Default) { burnIn(it, strokes.toList(), widthPx = shot.width * 0.008f) } }
                            onSend(comment, marked)
                        }
                    },
                    enabled = !sending && (comment.isNotBlank() || strokes.isNotEmpty()),
                ) {
                    if (sending) CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp, color = Color.White) else Text("Send")
                }
            }
            Spacer(Modifier.size(4.dp))
        }
    }
}

/** The marks drawn onto a copy of the screenshot, at its full size. */
private fun burnIn(shot: Bitmap, strokes: List<Mark>, widthPx: Float): Bitmap {
    val out = shot.copy(Bitmap.Config.ARGB_8888, true)
    val canvas = android.graphics.Canvas(out)
    val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = android.graphics.Color.rgb(0xE5, 0x39, 0x35)
        style = Paint.Style.STROKE
        strokeWidth = widthPx.coerceAtLeast(6f)
        strokeCap = Paint.Cap.ROUND
        strokeJoin = Paint.Join.ROUND
    }
    strokes.forEach { s ->
        val p = android.graphics.Path()
        s.forEachIndexed { i, o -> if (i == 0) p.moveTo(o.x, o.y) else p.lineTo(o.x, o.y) }
        canvas.drawPath(p, paint)
    }
    return out
}
