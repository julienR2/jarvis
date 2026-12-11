package app.jarvis.launcher.report

import android.accessibilityservice.AccessibilityButtonController
import android.accessibilityservice.AccessibilityService
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.os.Build
import android.provider.Settings
import android.view.Display
import android.view.accessibility.AccessibilityEvent
import java.io.File
import java.util.concurrent.Executors

/**
 * The bug reporter's way in from anywhere: the system's accessibility button
 * (in the navigation bar, or floating with gesture navigation). A tap takes a
 * screenshot of what is on screen — whatever app — and opens [ReportActivity]
 * on it. It reads no window content and listens to no app's events.
 */
class BugReportService : AccessibilityService() {
    private val callback = object : AccessibilityButtonController.AccessibilityButtonCallback() {
        override fun onClicked(controller: AccessibilityButtonController) = capture("button")
    }

    override fun onServiceConnected() {
        instance = this
        accessibilityButtonController.registerAccessibilityButtonCallback(callback)
    }

    override fun onUnbind(intent: Intent?): Boolean {
        accessibilityButtonController.unregisterAccessibilityButtonCallback(callback)
        instance = null
        return super.onUnbind(intent)
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {}
    override fun onInterrupt() {}

    /** The screen as it is now, then the report page on it. */
    fun capture(source: String) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) {
            ReportActivity.open(this, null, source)
            return
        }
        takeScreenshot(
            Display.DEFAULT_DISPLAY,
            Executors.newSingleThreadExecutor(),
            object : TakeScreenshotCallback {
                override fun onSuccess(shot: ScreenshotResult) {
                    val file = try {
                        val hw = Bitmap.wrapHardwareBuffer(shot.hardwareBuffer, shot.colorSpace)
                        val bmp = hw?.copy(Bitmap.Config.ARGB_8888, false)
                        shot.hardwareBuffer.close()
                        bmp?.let { saveShot(this@BugReportService, it) }
                    } catch (_: Exception) {
                        null
                    }
                    ReportActivity.open(this@BugReportService, file, source)
                }

                override fun onFailure(errorCode: Int) = ReportActivity.open(this@BugReportService, null, source)
            },
        )
    }

    companion object {
        @Volatile
        var instance: BugReportService? = null
            private set

        fun enabled(c: Context): Boolean {
            val list = Settings.Secure.getString(c.contentResolver, Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES) ?: return false
            return list.split(':').any { it.startsWith(c.packageName + "/") && it.endsWith("BugReportService") }
        }

        /** Screenshots wait in the cache until sent; a day later they go. */
        fun saveShot(c: Context, bmp: Bitmap): File {
            val dir = File(c.cacheDir, "reports").apply { mkdirs() }
            dir.listFiles()?.forEach { if (System.currentTimeMillis() - it.lastModified() > 86_400_000) it.delete() }
            return File(dir, "shot-${System.currentTimeMillis()}.png").also { f -> f.outputStream().use { bmp.compress(Bitmap.CompressFormat.PNG, 100, it) } }
        }
    }
}
