package app.jarvis.launcher.ui

import android.annotation.SuppressLint
import android.content.Context
import android.os.SystemClock
import android.view.MotionEvent
import android.view.VelocityTracker
import android.view.ViewConfiguration
import android.widget.FrameLayout
import app.jarvis.launcher.core.SheetState
import app.jarvis.launcher.web.WebHost
import kotlin.math.abs

/**
 * The panel's page, holding the WebView, with a sheet's nested-scroll rules
 * (docs/launcher.md, *The sheet*): the page is the inner scroller, the panel
 * the outer one. A vertical drag on the page is the panel's — it moves like a
 * drag on the handle — when the panel is at half (the page never scrolls
 * there), or at full when the finger goes down and the page is at its top;
 * otherwise the page scrolls. One gesture can hand over mid-way: the page
 * scrolls back to its top, then the panel follows the finger.
 *
 * Whether the page is at its top is asked of it (the scroller under the
 * finger: the chat's own list, not the document), when the finger lands and
 * every [ASK_EVERY_MS] while it moves; only during a touch. Over a Jarvis
 * app from another origin, which can't be asked, it is never at its top.
 */
@SuppressLint("ViewConstructor")
class PanelFrame(context: Context, private val panel: Listener) : FrameLayout(context) {
    interface Listener {
        val state: SheetState
        fun drag(dy: Float)
        /** Let go at [velocity] px/s (down is positive). */
        fun release(velocity: Float)
    }

    private val slop = ViewConfiguration.get(context).scaledTouchSlop
    private var downX = 0f
    private var downY = 0f
    private var lastY = 0f
    private var dragging = false
    private var atTop = false
    private var asked = 0L
    private var velocity: VelocityTracker? = null

    /** Speed on the screen, not in the frame (it moves). */
    private fun track(ev: MotionEvent) {
        val e = MotionEvent.obtain(ev)
        e.setLocation(ev.rawX, ev.rawY)
        velocity?.addMovement(e)
        e.recycle()
    }

    private fun ask(x: Float, y: Float) {
        asked = SystemClock.uptimeMillis()
        val d = resources.displayMetrics.density
        WebHost.eval(TOP_JS.format(java.util.Locale.ROOT, x / d, y / d)) { atTop = it == "true" }
    }

    /** The page asks its parents to keep out once it scrolls; this frame still decides (it hands over mid-way). */
    override fun requestDisallowInterceptTouchEvent(disallow: Boolean) {
        parent?.requestDisallowInterceptTouchEvent(disallow)
    }

    override fun onInterceptTouchEvent(ev: MotionEvent): Boolean {
        when (ev.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                downX = ev.x
                downY = ev.rawY
                lastY = ev.rawY
                dragging = false
                atTop = false
                velocity?.recycle()
                velocity = VelocityTracker.obtain()
                track(ev)
                if (panel.state == SheetState.Full) ask(ev.x, ev.y)
            }
            MotionEvent.ACTION_MOVE -> {
                track(ev)
                // Raw: the frame itself moves under the finger.
                val total = ev.rawY - downY
                val step = ev.rawY - lastY
                lastY = ev.rawY
                // Sideways (the tabs, a carousel) stays the page's.
                if (abs(total) < slop || abs(total) < abs(ev.x - downX)) return false
                val take = when (panel.state) {
                    SheetState.Full -> step > 0 && atTop
                    else -> true
                }
                if (take) {
                    dragging = true
                    return true
                }
                if (panel.state == SheetState.Full && step > 0 && SystemClock.uptimeMillis() - asked > ASK_EVERY_MS) ask(ev.x, ev.y)
            }
        }
        return false
    }

    @SuppressLint("ClickableViewAccessibility")
    override fun onTouchEvent(ev: MotionEvent): Boolean {
        if (!dragging) return ev.actionMasked == MotionEvent.ACTION_DOWN
        track(ev)
        when (ev.actionMasked) {
            MotionEvent.ACTION_MOVE -> {
                panel.drag(ev.rawY - lastY)
                lastY = ev.rawY
            }
            MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                val v = velocity?.let { it.computeCurrentVelocity(1000); it.yVelocity } ?: 0f
                velocity?.recycle()
                velocity = null
                dragging = false
                panel.release(if (ev.actionMasked == MotionEvent.ACTION_CANCEL) 0f else v)
            }
        }
        return true
    }

    companion object {
        const val ASK_EVERY_MS = 60L

        /**
         * True when the scroller under (x, y) — or the document — can't go
         * further up. Into an app's frame when the page may look inside it;
         * an app from another origin (the apps origin) can't be asked, so it
         * keeps the gesture: it may be scrolled (the card moves by its handle and tabs).
         */
        private const val TOP_JS = """(function(x,y){function top(doc,x,y){var e=doc.elementFromPoint(x,y);
while(e&&e!==doc.body&&e!==doc.documentElement){if(e.tagName==='IFRAME'){var r=e.getBoundingClientRect(),c=null;
try{c=e.contentDocument}catch(_){}return c?top(c,x-r.left,y-r.top):false}
var s=e.ownerDocument.defaultView.getComputedStyle(e).overflowY;
if((s==='auto'||s==='scroll')&&e.scrollHeight>e.clientHeight+1)return e.scrollTop<=0;e=e.parentElement}
var d=doc.scrollingElement;return !d||d.scrollTop<=0}return top(document,x,y)})(%f,%f)"""
    }
}
