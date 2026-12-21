package app.jarvis.launcher

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.BitmapShader
import android.graphics.Canvas
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.Shader
import android.view.View
import android.widget.RemoteViews
import app.jarvis.launcher.core.BarLines

/**
 * The bar as a home-screen widget, for another launcher (docs/launcher.md,
 * *Launcher or just an app*; the `bar-widget` test): what the bar is aimed at
 * and the last reply seen there. Tap the text = the sheet on the aim, the
 * keyboard up; the icon = the recent list; ✳ = a new chat. Widgets can't
 * swipe. Redrawn when the app learns something ([Aimed]); it never polls.
 */
class BarWidget : AppWidgetProvider() {
    override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) = render(context, manager, ids)

    companion object {
        fun update(context: Context) {
            val manager = AppWidgetManager.getInstance(context) ?: return
            val ids = manager.getAppWidgetIds(ComponentName(context, BarWidget::class.java))
            if (ids.isNotEmpty()) render(context, manager, ids)
        }

        private fun render(context: Context, manager: AppWidgetManager, ids: IntArray) {
            Aimed.load(context)
            val line = BarLines.of(Aimed.aim, Aimed.refs, Aimed.lastReply)
            val v = RemoteViews(context.packageName, R.layout.widget_bar)
            val mark = line.emoji == null && line.initial == null
            v.setViewVisibility(R.id.mark, if (mark) View.VISIBLE else View.GONE)
            if (mark) v.setImageViewBitmap(R.id.mark, mark(context))
            v.setViewVisibility(R.id.emoji, if (mark) View.GONE else View.VISIBLE)
            v.setTextViewText(R.id.emoji, line.emoji ?: line.initial ?: "")
            v.setViewVisibility(R.id.dot, if (line.news) View.VISIBLE else View.GONE)
            v.setTextViewText(R.id.title, line.title)
            v.setTextViewText(R.id.sub, line.sub)
            v.setOnClickPendingIntent(R.id.text, pending(context, SheetActivity.DO_TYPE))
            v.setOnClickPendingIntent(R.id.icon, pending(context, SheetActivity.DO_PICK))
            v.setOnClickPendingIntent(R.id.new_chat, pending(context, SheetActivity.DO_NEW))
            manager.updateAppWidget(ids, v)
        }

        private var markBitmap: Bitmap? = null

        /** Jarvis's mark, round like the bar's icon (a widget can't clip a view). */
        private fun mark(context: Context): Bitmap = markBitmap ?: run {
            val size = (34 * context.resources.displayMetrics.density).toInt().coerceAtLeast(1)
            val art = BitmapFactory.decodeResource(context.resources, R.drawable.jarvis_art)
            val out = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888)
            val shader = BitmapShader(art, Shader.TileMode.CLAMP, Shader.TileMode.CLAMP)
            shader.setLocalMatrix(Matrix().apply { setScale(size.toFloat() / art.width, size.toFloat() / art.height) })
            Canvas(out).drawCircle(size / 2f, size / 2f, size / 2f, Paint(Paint.ANTI_ALIAS_FLAG).apply { this.shader = shader })
            art.recycle()
            out.also { markBitmap = it }
        }

        private fun pending(context: Context, what: String): PendingIntent = PendingIntent.getActivity(
            context,
            what.hashCode(),
            SheetActivity.intent(context, what),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
    }
}
