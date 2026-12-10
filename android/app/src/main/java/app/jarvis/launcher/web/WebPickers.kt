package app.jarvis.launcher.web

import android.Manifest
import android.app.Activity
import android.content.ClipData
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.provider.MediaStore
import android.webkit.WebChromeClient
import androidx.activity.ComponentActivity
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import java.io.File

/**
 * The native half of the page's microphone and file input, for an activity
 * that shows the WebView. Construct it in onCreate (it registers for results).
 */
class WebPickers(private val activity: ComponentActivity) {
    private var micDone: ((Boolean) -> Unit)? = null
    private var filesDone: ((Array<Uri>?) -> Unit)? = null
    private var cameraFile: File? = null
    private var cameraUri: Uri? = null

    private val micPermission = activity.registerForActivityResult(ActivityResultContracts.RequestPermission()) { ok ->
        micDone?.invoke(ok)
        micDone = null
    }

    private val chooser = activity.registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { res ->
        val done = filesDone
        filesDone = null
        if (res.resultCode != Activity.RESULT_OK) {
            done?.invoke(null)
            return@registerForActivityResult
        }
        val data = res.data
        val picked = buildList {
            data?.clipData?.let { clip -> for (i in 0 until clip.itemCount) clip.getItemAt(i).uri?.let(::add) }
            if (isEmpty()) data?.data?.let(::add)
        }
        val shot = cameraFile?.takeIf { it.length() > 0 }?.let { cameraUri }
        done?.invoke(picked.ifEmpty { listOfNotNull(shot) }.toTypedArray().takeIf { it.isNotEmpty() })
    }

    fun requestMic(done: (Boolean) -> Unit) {
        if (ContextCompat.checkSelfPermission(activity, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
            done(true)
            return
        }
        micDone?.invoke(false)
        micDone = done
        micPermission.launch(Manifest.permission.RECORD_AUDIO)
    }

    /** For the page's file input: files from anywhere, or a photo taken now. */
    fun pickFiles(params: WebChromeClient.FileChooserParams, done: (Array<Uri>?) -> Unit) =
        pick(
            params.mode == WebChromeClient.FileChooserParams.MODE_OPEN_MULTIPLE,
            params.acceptTypes.filter { it.isNotBlank() && it.contains('/') },
            done,
        )

    /** For the home bar's 📎: any files, several at once, or a photo taken now. */
    fun pickAny(done: (Array<Uri>?) -> Unit) = pick(true, emptyList(), done)

    private fun pick(multiple: Boolean, types: List<String>, done: (Array<Uri>?) -> Unit) {
        filesDone?.invoke(null)
        filesDone = done
        val content = Intent(Intent.ACTION_GET_CONTENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*")
        if (multiple) content.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
        if (types.isNotEmpty()) content.putExtra(Intent.EXTRA_MIME_TYPES, types.toTypedArray())

        val extra = ArrayList<Intent>()
        try {
            val dir = File(activity.cacheDir, "camera").apply { mkdirs() }
            dir.listFiles()?.forEach { if (System.currentTimeMillis() - it.lastModified() > 86_400_000) it.delete() }
            val file = File(dir, "photo-${System.currentTimeMillis()}.jpg")
            val uri = FileProvider.getUriForFile(activity, "${activity.packageName}.files", file)
            cameraFile = file
            cameraUri = uri
            extra += Intent(MediaStore.ACTION_IMAGE_CAPTURE)
                .putExtra(MediaStore.EXTRA_OUTPUT, uri)
                .addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION or Intent.FLAG_GRANT_READ_URI_PERMISSION)
                .also { it.clipData = ClipData.newRawUri("", uri) }
        } catch (_: Exception) {
            cameraFile = null
            cameraUri = null
        }
        val intent = Intent.createChooser(content, null).putExtra(Intent.EXTRA_INITIAL_INTENTS, extra.toTypedArray())
        try {
            chooser.launch(intent)
        } catch (_: Exception) {
            filesDone = null
            done(null)
        }
    }
}
