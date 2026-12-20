package app.jarvis.launcher

import android.content.Context
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import app.jarvis.launcher.core.Aim
import app.jarvis.launcher.core.Aiming
import app.jarvis.launcher.core.ChatRef
import app.jarvis.launcher.core.Topic
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch

/**
 * The bar's aim and the lists it picks from (docs/launcher.md, *The bar*),
 * one for the whole app: the home screen's bar and the sheet's are the same
 * bar. Kept on the phone, so the aim survives leaving home and a restart; it
 * only changes when the owner changes it.
 */
object Aimed {
    private var store: Store? = null

    var aim by mutableStateOf<Aim?>(null)
        private set
    /** Chats and recent threads, most recent first (from the list the home screen loads anyway). */
    var refs by mutableStateOf<List<ChatRef>>(emptyList())
        private set
    var topics by mutableStateOf<List<Topic>>(emptyList())
        private set
    /** The last reply the sheet showed for the aim, for the strip. */
    var last by mutableStateOf("")
    /** The sheet changed what was read: the home screen asks for the list again when it shows. */
    var stale = false

    fun load(context: Context) {
        if (store != null) return
        val s = Store(context)
        store = s
        aim = Aiming.decode(s.aim)
        refs = Aiming.refsFromCache(s.refsCache)
        topics = Aiming.topicsFromCache(s.topicsCache)
    }

    /** Aims the bar at [to] (null: ✳, a new chat). */
    fun set(to: Aim?) {
        if (to == aim) return
        if (to?.id != aim?.id) last = ""
        aim = to
        store?.aim = Aiming.encode(to)
    }

    fun keep(list: List<ChatRef>) {
        refs = list
        store?.refsCache = Aiming.refsToCache(list)
    }

    /** Another instance: nothing of the last one applies. */
    fun reset() {
        set(null)
        refs = emptyList()
        topics = emptyList()
    }

    /** The topics, asked for when the list of every chat opens (shown from the cache meanwhile). */
    fun refreshTopics(api: JarvisApi?, scope: CoroutineScope) {
        api ?: return
        scope.launch {
            val r = api.sections() as? ApiResult.Ok ?: return@launch
            val t = try { Aiming.topics(r.body) } catch (_: Exception) { return@launch }
            topics = t
            store?.topicsCache = Aiming.topicsToCache(t)
        }
    }
}
