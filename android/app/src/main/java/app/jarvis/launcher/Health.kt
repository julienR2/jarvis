package app.jarvis.launcher

import android.content.Context
import android.os.Process
import android.os.SystemClock
import app.jarvis.launcher.core.HealthDay
import org.json.JSONArray
import org.json.JSONObject
import java.time.LocalDate
import java.util.concurrent.atomic.AtomicInteger

/**
 * The launcher's own health log (docs/launcher.md, "Bug reports and health"):
 * sampled when it comes to the front and when it leaves, so it costs nothing
 * in between. Each finished day goes to the instance
 * (`POST /api/launcher/health`, one line in agent/data/launcher/health.jsonl),
 * and the last days go along with every bug report.
 */
object Health {
    /** Every request the native side makes (JarvisApi counts them). */
    val requests = AtomicInteger()

    private const val PREFS = "health"
    private const val KEEP_DAYS = 14

    private fun prefs(c: Context) = c.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    private fun days(c: Context): MutableList<HealthDay> = try {
        val a = JSONArray(prefs(c).getString("days", "[]"))
        MutableList(a.length()) { HealthDay.fromJson(a.getJSONObject(it)) }
    } catch (_: Exception) {
        mutableListOf()
    }

    private fun save(c: Context, days: List<HealthDay>) {
        prefs(c).edit().putString("days", JSONArray(days.takeLast(KEEP_DAYS).map { it.toJson() }).toString()).apply()
    }

    /**
     * A sample at a change of side: what was spent since the last one is
     * added to the side it was spent on ([wasForeground]), today.
     */
    @Synchronized
    fun sample(c: Context, nowForeground: Boolean) {
        val p = prefs(c)
        val now = SystemClock.elapsedRealtime()
        val cpu = Process.getElapsedCpuTime()
        val pid = Process.myPid()
        val lastAt = p.getLong("lastAt", -1)
        if (lastAt in 0..now) {
            val wasForeground = p.getBoolean("lastForeground", false)
            val cpuMs = HealthDay.cpuSince(p.getInt("lastPid", -1), p.getLong("lastCpu", 0), pid, cpu)
            val today = LocalDate.now().toString()
            val list = days(c)
            val i = list.indexOfFirst { it.day == today }
            val day = (if (i >= 0) list[i] else HealthDay(today))
                .add(wasForeground, now - lastAt, cpuMs, requests.getAndSet(0), BuildConfig.VERSION_NAME)
            if (i >= 0) list[i] = day else list.add(day)
            save(c, list)
        }
        p.edit().putLong("lastAt", now).putLong("lastCpu", cpu).putInt("lastPid", pid).putBoolean("lastForeground", nowForeground).apply()
    }

    fun today(c: Context): HealthDay? = days(c).lastOrNull { it.day == LocalDate.now().toString() }

    private var started = 0

    /** One of our activities started or stopped: the side changes only when the first starts or the last stops. */
    @Synchronized
    fun foreground(c: Context, isStarted: Boolean) {
        val before = started > 0
        started = (started + if (isStarted) 1 else -1).coerceAtLeast(0)
        val now = started > 0
        if (before != now) sample(c, now)
    }

    /** The last few days, for a bug report. */
    fun recent(c: Context, n: Int = 3): JSONArray = JSONArray(days(c).takeLast(n).map { it.toJson() })

    /** A short line for the wallpaper menu. */
    fun summary(c: Context): String? {
        val d = today(c) ?: return null
        val bg = d.backgroundCpuSecPerHour?.let { "background %.1f s/h".format(it) }
        val fg = d.foregroundCpuSecPerHour?.let { "in front %.0f s/h".format(it) }
        return listOfNotNull(bg, fg).joinToString(" · ").ifEmpty { null }?.let { "CPU $it" }
    }

    /** Finished days not sent yet go to the instance; kept for a retry when it doesn't answer. */
    suspend fun upload(c: Context, api: JarvisApi) {
        val p = prefs(c)
        val sent = p.getString("sentThrough", "") ?: ""
        val today = LocalDate.now().toString()
        for (d in days(c).filter { it.day < today && it.day > sent }.sortedBy { it.day }) {
            val body = d.toJson().apply {
                put("android", android.os.Build.VERSION.RELEASE)
                put("device", android.os.Build.MODEL)
            }
            if (api.postJson("launcher/health", body.toString()) !is ApiResult.Ok) return
            p.edit().putString("sentThrough", d.day).apply()
        }
    }

    /** What every bug report carries besides the comment. */
    fun reportMeta(c: Context, extra: Map<String, Any?> = emptyMap()): JSONObject = JSONObject().apply {
        put("versionName", BuildConfig.VERSION_NAME)
        put("versionCode", BuildConfig.VERSION_CODE)
        put("android", android.os.Build.VERSION.RELEASE)
        put("sdk", android.os.Build.VERSION.SDK_INT)
        put("device", "${android.os.Build.MANUFACTURER} ${android.os.Build.MODEL}")
        put("health", recent(c))
        extra.forEach { (k, v) -> put(k, v ?: JSONObject.NULL) }
    }
}
