package app.jarvis.launcher.ui

import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.input.pointer.pointerInput
import app.jarvis.launcher.Entry
import app.jarvis.launcher.JarvisEntry
import app.jarvis.launcher.core.Bounds
import app.jarvis.launcher.core.Drop
import app.jarvis.launcher.core.HomeLayout
import app.jarvis.launcher.core.JarvisApp
import app.jarvis.launcher.core.JarvisChat
import app.jarvis.launcher.core.Spot

enum class Where { Grid, Dock, Drawer, Folder }

fun Rect.toBounds() = Bounds(left, top, right, bottom)

/**
 * Whatever is drawn on top takes every touch in its bounds: being hit, it
 * keeps the touch from the home screen under it (Compose gives a touch to the
 * topmost sibling that is hit). Without it a tap on Jarvis, or on the
 * drawer's empty space, opened the app under the finger on the home screen.
 */
fun Modifier.takesTouches(): Modifier = pointerInput(Unit) {
    awaitEachGesture {
        awaitFirstDown(requireUnconsumed = false)
        do {
            val e = awaitPointerEvent()
        } while (e.changes.any { it.pressed })
    }
}

/** An icon being dragged: what, from where, and where the finger is (root coordinates). */
class DragState {
    var key by mutableStateOf<String?>(null)
        private set
    var from by mutableStateOf(Where.Grid)
        private set
    var pos by mutableStateOf(Offset.Zero)
    /** The cells of the page shown, by index. */
    val cells = mutableStateMapOf<Int, Bounds>()
    val dockCells = mutableStateMapOf<Int, Bounds>()
    /** Held still over another icon long enough: the drop makes a folder with it (or joins it). */
    var group by mutableStateOf(false)

    val active get() = key != null

    fun start(key: String, from: Where, at: Offset) {
        this.key = key
        this.from = from
        pos = at
        group = false
    }

    fun target(page: Int): Spot? = Drop.target(pos.x, pos.y, page, cells, dockCells)

    /** The layout after the drop, or null when nothing was being dragged. */
    fun end(layout: HomeLayout, page: Int): HomeLayout? {
        val k = key ?: return null
        val result = Drop.apply(layout, k, target(page), page, fromDrawer = from == Where.Drawer, group = group)
        key = null
        group = false
        return result
    }

    fun cancel() {
        key = null
        group = false
    }
}

/** The launcher screen's own state (what's open), apart from the model's data. */
class LauncherUi {
    var drawerOpen by mutableStateOf(false)
    var jarvisOpen by mutableStateOf(false)
    var setup by mutableStateOf(false)
    var homeMenu by mutableStateOf(false)
    /** The folder shown open over the home screen (its key). */
    var openFolder by mutableStateOf<String?>(null)
    /** The folder whose name is being edited. */
    var renaming by mutableStateOf<String?>(null)
    /** The page shown, kept in step with the pager. */
    var page by mutableIntStateOf(0)
    /** Set to a page to bring it into view (after "Add page"). */
    var goToPage by mutableStateOf<Int?>(null)
    /** Bumped to focus the bar's field (the drawer's "Ask Jarvis"). */
    var focusBar by mutableIntStateOf(0)
    /** Bumped to let go of the bar's field (home pressed). */
    var blurBar by mutableIntStateOf(0)
    /** The sheet is up (half or full) over the home screen; down, the strip shows instead. */
    var sheetShown by mutableStateOf(false)
    /** The bar's top, in px from the top of the screen: the sheet stands on it. */
    var barTop by mutableFloatStateOf(0f)
    val drag = DragState()
}

/** What the screen asks the activity to do. */
interface LauncherActions : BarActions {
    fun open(entry: Entry)
    /** The sheet on the app: [view] null or "app" = its app tab, "chat" = its chat, "thread" = ＋ a new thread. */
    fun openJarvisApp(app: JarvisApp, view: String?)
    /** A chat found by the drawer's search: the sheet on it. */
    fun openChat(chat: JarvisChat)
    fun copyAppLink(app: JarvisApp)
    fun appInfo(entry: Entry)
    fun uninstall(entry: Entry)
    /** The full Jarvis, on Today. */
    override fun openJarvis()
    /** Puts [text] in the bar and focuses it. */
    fun ask(text: String)
    /** The strip tapped: the sheet on what the bar is aimed at. */
    fun openSheet()
    fun expandShade()
    fun closeJarvis()
    fun retryJarvis()
    fun changeAddress()
    fun pickWallpaper()
    fun homeSettings()
    fun checkForUpdate()
    /** The wallpaper menu's switch: off stops recording app launches and deletes them (Launches). */
    fun recordLaunches(on: Boolean)
    fun installUpdate()
    /** The bug reporter, from the wallpaper menu (it is also the system's accessibility button). */
    fun reportBug()
    fun addPage()
    fun deletePage()
    fun toast(text: String)
}

fun Entry.jarvisApp(): JarvisApp? = (this as? JarvisEntry)?.app
