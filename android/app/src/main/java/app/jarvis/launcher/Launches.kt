package app.jarvis.launcher

import android.content.Context
import app.jarvis.launcher.core.Launch
import app.jarvis.launcher.core.LaunchLog
import java.time.LocalDate
import java.time.OffsetDateTime
import java.time.temporal.ChronoUnit

/**
 * The apps the launcher opens, and when (docs/launcher.md, "App launches"),
 * so that Jarvis can answer questions about the owner's habits. Written down
 * at the tap, sent a finished day at a time when the home screen shows (like
 * [Health]): nothing runs in between. On by default; the wallpaper menu turns
 * it off, which also deletes what the phone and the instance hold.
 */
object Launches {
    private const val PREFS = "launches"

    private fun prefs(c: Context) = c.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    fun isOn(c: Context): Boolean = prefs(c).getBoolean("on", true)

    @Synchronized
    fun record(c: Context, app: PhoneApp) {
        if (!isOn(c)) return
        val p = prefs(c)
        val at = OffsetDateTime.now().truncatedTo(ChronoUnit.SECONDS).toString()
        val log = LaunchLog.add(LaunchLog.fromJson(p.getString("log", null)), Launch(app.component.packageName, app.name, at))
        p.edit().putString("log", LaunchLog.toJson(log)).apply()
    }

    /** Off: nothing more is written down, and what was is deleted here and, at the next [upload], on the instance. */
    @Synchronized
    fun setOn(c: Context, on: Boolean) {
        val e = prefs(c).edit().putBoolean("on", on)
        if (!on) e.remove("log").putBoolean("wipe", true)
        e.apply()
    }

    /** Finished days go to the instance; one it doesn't accept stays for the next time. */
    suspend fun upload(c: Context, api: JarvisApi) {
        val p = prefs(c)
        if (p.getBoolean("wipe", false)) {
            if (api.delete("launcher/launches") !is ApiResult.Ok) return
            p.edit().remove("wipe").apply()
        }
        if (!isOn(c)) return
        val today = LocalDate.now().toString()
        for ((day, launches) in LaunchLog.finishedDays(LaunchLog.fromJson(p.getString("log", null)), today)) {
            if (!isOn(c)) return
            if (api.postJson("launcher/launches", LaunchLog.dayJson(day, launches).toString()) !is ApiResult.Ok) return
            synchronized(this) {
                p.edit().putString("log", LaunchLog.toJson(LaunchLog.withoutDay(LaunchLog.fromJson(p.getString("log", null)), day))).apply()
            }
        }
    }
}
