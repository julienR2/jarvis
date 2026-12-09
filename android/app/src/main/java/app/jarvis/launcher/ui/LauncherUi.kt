package app.jarvis.launcher.ui

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import app.jarvis.launcher.Entry
import app.jarvis.launcher.JarvisEntry
import app.jarvis.launcher.core.Bounds
import app.jarvis.launcher.core.Drop
import app.jarvis.launcher.core.DropTarget
import app.jarvis.launcher.core.JarvisApp
import app.jarvis.launcher.core.HomeLayout

enum class Where { Grid, Dock, Drawer }

enum class OverlayMode { Hidden, Sheet, Full }

fun Rect.toBounds() = Bounds(left, top, right, bottom)

/** An icon being dragged: what, from where, and where the finger is (root coordinates). */
class DragState {
    var key by mutableStateOf<String?>(null)
        private set
    var from by mutableStateOf(Where.Grid)
        private set
    var pos by mutableStateOf(Offset.Zero)
    val gridCells = mutableStateMapOf<Int, Bounds>()
    val dockCells = mutableStateMapOf<Int, Bounds>()
    var gridArea by mutableStateOf<Bounds?>(null)

    val active get() = key != null

    fun start(key: String, from: Where, at: Offset) {
        this.key = key
        this.from = from
        pos = at
    }

    fun target(gridSize: Int): DropTarget =
        Drop.target(pos.x, pos.y, gridCells.filterKeys { it < gridSize }, dockCells, gridArea)

    /** The layout after the drop, or null when nothing was being dragged. */
    fun end(layout: HomeLayout): HomeLayout? {
        val k = key ?: return null
        val result = Drop.apply(layout, k, target(layout.grid.size), fromDrawer = from == Where.Drawer)
        key = null
        return result
    }

    fun cancel() {
        key = null
    }
}

/** The launcher screen's own state (what's open), apart from the model's data. */
class LauncherUi {
    var drawerOpen by mutableStateOf(false)
    var overlay by mutableStateOf(OverlayMode.Hidden)
    var setup by mutableStateOf(false)
    var homeMenu by mutableStateOf(false)
    val drag = DragState()
}

/** What the screen asks the activity to do. */
interface LauncherActions {
    fun open(entry: Entry)
    /** [view]: "app", "chat" or "thread" (a new one); null = the chat page as it opens. */
    fun openJarvisApp(app: JarvisApp, view: String?)
    fun copyAppLink(app: JarvisApp)
    fun appInfo(entry: Entry)
    fun uninstall(entry: Entry)
    /** The full Jarvis, where it was left. */
    fun openJarvis()
    /** A new chat's composer in a sheet: "text", "voice" or "files". */
    fun compose(mode: String, text: String? = null)
    fun expandShade()
    fun dismissOverlay()
    fun expandOverlay()
    fun retryJarvis()
    fun changeAddress()
    fun pickWallpaper()
    fun homeSettings()
    fun checkForUpdate()
    fun installUpdate()
    fun toast(text: String)
}

fun Entry.jarvisApp(): JarvisApp? = (this as? JarvisEntry)?.app
