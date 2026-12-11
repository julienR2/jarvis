package app.jarvis.launcher.core

import org.json.JSONObject

/**
 * What the launcher costs the phone, a day at a time: CPU time and requests,
 * split between "in front" (an activity of ours started) and "in the
 * background" (screen off, another app in front). The background figures are
 * the battery ones: there the launcher should be close to silent.
 */
data class HealthDay(
    val day: String,
    val version: String = "",
    val foregroundMs: Long = 0,
    val foregroundCpuMs: Long = 0,
    val backgroundMs: Long = 0,
    val backgroundCpuMs: Long = 0,
    val requests: Int = 0,
) {
    fun add(foreground: Boolean, wallMs: Long, cpuMs: Long, requests: Int, version: String) = copy(
        version = version,
        foregroundMs = foregroundMs + if (foreground) wallMs else 0,
        foregroundCpuMs = foregroundCpuMs + if (foreground) cpuMs else 0,
        backgroundMs = backgroundMs + if (foreground) 0 else wallMs,
        backgroundCpuMs = backgroundCpuMs + if (foreground) 0 else cpuMs,
        requests = this.requests + requests,
    )

    /** CPU seconds per hour spent in the background; null below ten minutes of background (too little to say). */
    val backgroundCpuSecPerHour: Double?
        get() = if (backgroundMs < 10 * 60_000) null else backgroundCpuMs / 1000.0 / (backgroundMs / 3_600_000.0)

    val foregroundCpuSecPerHour: Double?
        get() = if (foregroundMs < 60_000) null else foregroundCpuMs / 1000.0 / (foregroundMs / 3_600_000.0)

    val requestsPerHour: Double?
        get() = (foregroundMs + backgroundMs).takeIf { it >= 10 * 60_000 }?.let { requests / (it / 3_600_000.0) }

    fun toJson(): JSONObject = JSONObject().apply {
        put("day", day); put("version", version)
        put("foregroundMs", foregroundMs); put("foregroundCpuMs", foregroundCpuMs)
        put("backgroundMs", backgroundMs); put("backgroundCpuMs", backgroundCpuMs)
        put("requests", requests)
        backgroundCpuSecPerHour?.let { put("backgroundCpuSecPerHour", Math.round(it * 100) / 100.0) }
        foregroundCpuSecPerHour?.let { put("foregroundCpuSecPerHour", Math.round(it * 100) / 100.0) }
        requestsPerHour?.let { put("requestsPerHour", Math.round(it * 10) / 10.0) }
    }

    companion object {
        fun fromJson(o: JSONObject) = HealthDay(
            day = o.optString("day"),
            version = o.optString("version"),
            foregroundMs = o.optLong("foregroundMs"),
            foregroundCpuMs = o.optLong("foregroundCpuMs"),
            backgroundMs = o.optLong("backgroundMs"),
            backgroundCpuMs = o.optLong("backgroundCpuMs"),
            requests = o.optInt("requests"),
        )

        /**
         * CPU used since the last sample. The counter is the process's own, so
         * after a restart (another pid) everything it shows is new.
         */
        fun cpuSince(lastPid: Int, lastCpuMs: Long, pid: Int, cpuMs: Long): Long =
            if (pid == lastPid && cpuMs >= lastCpuMs) cpuMs - lastCpuMs else cpuMs
    }
}
