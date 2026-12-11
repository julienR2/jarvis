package app.jarvis.launcher.core

import org.json.JSONObject

/** `GET /api/launcher/version.json`: the APK the instance serves. */
data class ServedVersion(
    val versionCode: Int,
    val versionName: String,
    val sha256: String?,
    val apkUrl: String,
    /** The instance's apps origin (VITE_APPS_ORIGIN), for app links; null = the instance itself. */
    val appsOrigin: String?,
) {
    fun isNewerThan(installed: Int) = versionCode > installed

    companion object {
        fun parse(json: String, instance: String): ServedVersion? = try {
            val o = JSONObject(json)
            val code = o.optInt("versionCode", -1)
            if (code <= 0) null else ServedVersion(
                versionCode = code,
                versionName = o.optString("versionName", code.toString()),
                sha256 = if (o.isNull("sha256")) null else o.optString("sha256").takeIf { it.length == 64 },
                apkUrl = Urls.api(instance, "launcher/" + o.optString("apk", "jarvis-launcher.apk")),
                appsOrigin = if (o.isNull("apps_origin")) null else o.optString("apps_origin").takeIf { it.isNotBlank() },
            )
        } catch (_: Exception) {
            null
        }

        /**
         * Each time the home screen shows, at most every half hour, and at each
         * start (the caller passes force): an update the launcher's scheduled
         * agent deployed shows up within the hour. One small GET.
         */
        const val CHECK_EVERY_MS = 30L * 60 * 1000

        fun due(lastCheck: Long, now: Long) = now - lastCheck >= CHECK_EVERY_MS || now < lastCheck
    }
}
