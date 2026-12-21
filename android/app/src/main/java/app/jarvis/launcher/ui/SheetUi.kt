package app.jarvis.launcher.ui

import android.widget.FrameLayout
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import app.jarvis.launcher.core.SheetInfo
import app.jarvis.launcher.core.SheetState

/** The sheet's own state (docs/launcher.md, *The sheet*): where the card stands, and what it shows. */
class SheetUi {
    var state by mutableStateOf(SheetState.Half)
        private set
    /** Bumped on every move, so a drag let go where it started still snaps back. */
    var moves by mutableIntStateOf(0)
        private set
    /** Going away (✳ picked while it is up). */
    var closing by mutableStateOf(false)
    var info by mutableStateOf<SheetInfo?>(null)
    /**
     * The card, moved by a swipe on the bar: while [held] it follows the
     * finger and nothing else moves it. [drag] is the card's own drag, there
     * while the card is on screen; what the bar dragged before that waits in
     * [pending].
     */
    var held by mutableStateOf(false)
    var drag: PanelFrame.Listener? = null
    var pending = 0f

    fun go(s: SheetState) {
        state = s
        closing = false
        moves++
    }
}

/** What the card asks of the screen it is on: the launcher's home, or `SheetActivity`. */
interface SheetActions {
    /** To another state (the screen gets the page ready first). */
    fun move(to: SheetState)
    /** The card came to rest in [state]. */
    fun settled(state: SheetState)
    /** Going away: the card closes, the bar goes back to ✳. */
    fun close()
    /** It has gone. */
    fun closed()
    fun container(c: FrameLayout)
}
