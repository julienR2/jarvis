package app.jarvis.launcher.ui

import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.layout.onGloballyPositioned

/** What a press on an icon became. */
interface IconGestures {
    fun onTap()
    fun onLongPress()
    /** The finger moved after the long press: the icon is being dragged. Positions are in root coordinates. */
    fun onDragStart(at: Offset)
    fun onDrag(at: Offset)
    fun onDragEnd()
}

private enum class Press { Tap, Moved, Long }

/**
 * Tap, long press, and long press then drag, in one detector — the long press
 * opens the menu, and moving from there turns it into a drag. Before the long
 * press nothing is consumed, so a list around it still scrolls and the home
 * screen still sees a swipe.
 */
fun Modifier.iconGestures(key: Any, handler: IconGestures): Modifier {
    var coords: LayoutCoordinates? = null
    fun root(p: Offset) = coords?.takeIf { it.isAttached }?.localToRoot(p) ?: p
    return this
        .onGloballyPositioned { coords = it }
        .pointerInput(key) {
            awaitEachGesture {
                val down = awaitFirstDown(requireUnconsumed = false)
                // Claimed, so the home screen's own long-press (its menu) stays out
                // of it; scrolling and swiping don't need the down unconsumed.
                down.consume()
                val slop = viewConfiguration.touchSlop
                val press = withTimeoutOrNull(viewConfiguration.longPressTimeoutMillis) {
                    var result = Press.Moved
                    while (true) {
                        val ev = awaitPointerEvent()
                        val c = ev.changes.firstOrNull { it.id == down.id } ?: break
                        if (!c.pressed) {
                            result = Press.Tap
                            break
                        }
                        if (c.isConsumed || (c.position - down.position).getDistance() > slop) break
                    }
                    result
                } ?: Press.Long
                when (press) {
                    Press.Tap -> handler.onTap()
                    Press.Moved -> Unit
                    Press.Long -> {
                        handler.onLongPress()
                        var dragging = false
                        while (true) {
                            val ev = awaitPointerEvent()
                            val c = ev.changes.firstOrNull { it.id == down.id } ?: break
                            if (!c.pressed) break
                            if (!dragging && (c.position - down.position).getDistance() > slop) {
                                dragging = true
                                handler.onDragStart(root(c.position))
                            }
                            if (dragging) {
                                handler.onDrag(root(c.position))
                                c.consume()
                            }
                        }
                        if (dragging) handler.onDragEnd()
                    }
                }
            }
        }
}
