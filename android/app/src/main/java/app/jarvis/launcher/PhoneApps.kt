package app.jarvis.launcher

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.LauncherApps
import android.content.pm.ShortcutInfo
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.PorterDuff
import android.graphics.PorterDuffXfermode
import android.graphics.Rect
import android.graphics.drawable.AdaptiveIconDrawable
import android.graphics.drawable.ColorDrawable
import android.net.Uri
import android.os.Process
import android.provider.MediaStore
import android.provider.Settings
import android.util.LruCache
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.core.graphics.drawable.toBitmap
import app.jarvis.launcher.core.ItemKey
import java.util.concurrent.ConcurrentHashMap

/** A launchable app, or a shortcut an app pinned to the home screen ([shortcutId] set). */
data class PhoneApp(val key: String, val name: String, val component: ComponentName, val shortcutId: String? = null)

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

    private val shortcuts = ConcurrentHashMap<String, ShortcutInfo>()

    /**
     * The shortcuts pinned to this home screen, still enabled. Null when
     * Android won't say: only the default home app may read them.
     */
    fun pinned(): List<PhoneApp>? {
        val list = try {
            if (!launcher.hasShortcutHostPermission()) return null
            launcher.getShortcuts(
                LauncherApps.ShortcutQuery().setQueryFlags(LauncherApps.ShortcutQuery.FLAG_MATCH_PINNED),
                Process.myUserHandle(),
            ) ?: return null
        } catch (_: Exception) {
            return null
        }
        val pm = ctx.packageManager
        return list.filter { it.isEnabled }.map { s ->
            val key = ItemKey.shortcut(s.`package`, s.id)
            shortcuts[key] = s
            // Its icon may have changed with it.
            icons.remove(key)
            val label = (s.shortLabel ?: s.longLabel)?.toString()?.takeIf { it.isNotBlank() }
                ?: runCatching { pm.getApplicationLabel(pm.getApplicationInfo(s.`package`, 0)).toString() }.getOrDefault(s.`package`)
            PhoneApp(key, label, s.activity ?: ComponentName(s.`package`, ""), s.id)
        }
    }

    /** Blocking: call off the main thread. */
    fun icon(app: PhoneApp): ImageBitmap? {
        icons.get(app.key)?.let { return it }
        if (app.shortcutId != null) return shortcutIcon(app)?.also { icons.put(app.key, it) }
        val info = launcher.resolveActivity(Intent(Intent.ACTION_MAIN).setComponent(app.component), Process.myUserHandle())
            ?: return null
        val bmp = info.getBadgedIcon(0).toBitmap(iconPx, iconPx, Bitmap.Config.ARGB_8888).asImageBitmap()
        icons.put(app.key, bmp)
        return bmp
    }

    /** The shortcut's own icon, with the icon of the app that made it small in a corner, as launchers draw them. */
    private fun shortcutIcon(app: PhoneApp): ImageBitmap? {
        val s = shortcuts[app.key] ?: return null
        val own = launcher.getShortcutIconDrawable(s, ctx.resources.displayMetrics.densityDpi) ?: return null
        val bmp = if (own is AdaptiveIconDrawable) own.toBitmap(iconPx, iconPx, Bitmap.Config.ARGB_8888).copy(Bitmap.Config.ARGB_8888, true)
        else shaped(own.toBitmap(iconPx, iconPx, Bitmap.Config.ARGB_8888))
        runCatching { ctx.packageManager.getApplicationIcon(s.`package`) }.getOrNull()?.let { badge ->
            val b = (iconPx * 0.4f).toInt()
            Canvas(bmp).drawBitmap(badge.toBitmap(b, b, Bitmap.Config.ARGB_8888), (iconPx - b).toFloat(), (iconPx - b).toFloat(), null)
        }
        return bmp.asImageBitmap()
    }

    /**
     * A plain (not adaptive) icon in the phone's icon shape, like the app icons
     * Android masks itself: one that fills its square is cut to the shape, one
     * with transparent edges is shrunk onto a white tile of that shape.
     */
    private fun shaped(raw: Bitmap): Bitmap {
        val mask = AdaptiveIconDrawable(ColorDrawable(Color.WHITE), null).apply { setBounds(0, 0, iconPx, iconPx) }.iconMask
        val out = Bitmap.createBitmap(iconPx, iconPx, Bitmap.Config.ARGB_8888)
        val c = Canvas(out)
        c.drawPath(mask, Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.WHITE })
        val e = iconPx - 2
        val fills = listOf(1 to 1, e to 1, 1 to e, e to e).all { (x, y) -> Color.alpha(raw.getPixel(x, y)) > 200 }
        val paint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG).apply { xfermode = PorterDuffXfermode(PorterDuff.Mode.SRC_ATOP) }
        val inset = if (fills) 0 else (iconPx * 0.16f).toInt()
        c.drawBitmap(raw, null, Rect(inset, inset, iconPx - inset, iconPx - inset), paint)
        return out
    }

    fun launch(app: PhoneApp, bounds: Rect?) {
        if (app.shortcutId != null) {
            launcher.startShortcut(app.component.packageName, app.shortcutId, bounds, null, Process.myUserHandle())
            return
        }
        launcher.startMainActivity(app.component, Process.myUserHandle(), bounds, null)
    }

    /** App info of the app, or of the app that made the shortcut. */
    fun appInfo(app: PhoneApp) {
        if (app.shortcutId != null) {
            ctx.startActivity(
                Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:${app.component.packageName}"))
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
            )
            return
        }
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
