package app.jarvis.launcher

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.LauncherApps
import android.graphics.Bitmap
import android.graphics.Rect
import android.net.Uri
import android.os.Process
import android.provider.MediaStore
import android.util.LruCache
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.core.graphics.drawable.toBitmap
import app.jarvis.launcher.core.ItemKey

data class PhoneApp(val key: String, val name: String, val component: ComponentName)

/** The phone's launchable apps, their icons, and what a launcher does with them. */
class PhoneApps(context: Context) {
    private val ctx = context.applicationContext
    private val launcher = ctx.getSystemService(LauncherApps::class.java)
    private val iconPx = (48 * ctx.resources.displayMetrics.density).toInt()
    private val icons = object : LruCache<String, ImageBitmap>(24 * 1024 * 1024) {
        override fun sizeOf(key: String, value: ImageBitmap) = value.width * value.height * 4
    }

    fun load(): List<PhoneApp> = launcher.getActivityList(null, Process.myUserHandle())
        // Not the home screen itself; its "Jarvis" entry is listed like any app.
        .filter { it.componentName.className != LauncherActivity::class.java.name }
        .map { PhoneApp(ItemKey.phone(it.componentName.packageName, it.componentName.className), it.label.toString(), it.componentName) }
        .sortedBy { it.name.lowercase() }

    /** Blocking: call off the main thread. */
    fun icon(app: PhoneApp): ImageBitmap? {
        icons.get(app.key)?.let { return it }
        val info = launcher.resolveActivity(Intent(Intent.ACTION_MAIN).setComponent(app.component), Process.myUserHandle())
            ?: return null
        val bmp = info.getBadgedIcon(0).toBitmap(iconPx, iconPx, Bitmap.Config.ARGB_8888).asImageBitmap()
        icons.put(app.key, bmp)
        return bmp
    }

    fun launch(app: PhoneApp, bounds: Rect?) {
        launcher.startMainActivity(app.component, Process.myUserHandle(), bounds, null)
    }

    fun appInfo(app: PhoneApp) {
        launcher.startAppDetailsActivity(app.component, Process.myUserHandle(), null, null)
    }

    fun uninstall(app: PhoneApp) {
        ctx.startActivity(
            Intent(Intent.ACTION_DELETE, Uri.parse("package:${app.component.packageName}"))
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
        )
    }

    /**
     * The dock on a first run: the phone's own dialer, messages, mail, browser
     * and camera, whichever of them it has. The owner changes it from there.
     */
    fun defaultDock(apps: List<PhoneApp>): List<String?> {
        val pm = ctx.packageManager
        val intents = listOf(
            Intent(Intent.ACTION_DIAL),
            Intent.makeMainSelectorActivity(Intent.ACTION_MAIN, Intent.CATEGORY_APP_MESSAGING),
            Intent.makeMainSelectorActivity(Intent.ACTION_MAIN, Intent.CATEGORY_APP_EMAIL),
            Intent.makeMainSelectorActivity(Intent.ACTION_MAIN, Intent.CATEGORY_APP_BROWSER),
            Intent(MediaStore.INTENT_ACTION_STILL_IMAGE_CAMERA),
        )
        val used = HashSet<String>()
        return intents.map { intent ->
            val pkg = pm.resolveActivity(intent, 0)?.activityInfo?.packageName
            // "android" is the chooser: no default set for that kind of app.
            apps.firstOrNull { it.component.packageName == pkg && pkg != "android" }?.key?.takeIf { used.add(it) }
        }
    }
}
