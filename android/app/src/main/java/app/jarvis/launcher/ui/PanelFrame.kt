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
 * (docs/launcher.md, *The sheet*): the page is the inner scroller, the card
 * the outer one. A vertical drag on the page is the card's — it moves the
 * card, following the finger — when:
 *   - it starts on the page's tab strip (the card's top edge), always;
 *   - the card is at half, over anything but an app or the list of chats
 *     (a chat doesn't scroll at half; those do, like at full);
 *   - the card is full, the finger goes down and the page is at its top.
 * Otherwise the page has it. One gesture can hand over mid-way at full: the
 * page scrolls back to its top, then the card follows the finger. A drag
 * that starts sideways stays the page's to the end (its tabs pager, a
 * carousel).
 *
 * What is under the finger is asked of the page when it lands (and, at full,
 * every [ASK_EVERY_MS] while it moves down; only during a touch). Until it
 * answers, at half, [Listener.onApp] (the tab the page last said it showed)
 * stands in for it. Over a Jarvis app from another origin, which can't be
 * asked, the page is never at its top.
 */
@SuppressLint("ViewConstructor")
class PanelFrame(context: Context, private val panel: Listener) : FrameLayout(context) {
    interface Listener {
        val state: SheetState
        /** The page shows a Jarvis app: at half, it keeps vertical drags. */
        val onApp: Boolean
        fun drag(dy: Float)
        /** Let go at [velocity] px/s (down is positive). */
        fun release(velocity: Float)
    }

    private val slop = ViewConfiguration.get(context).scaledTouchSlop
    private var downX = 0f
    private var downY = 0f
    private var lastY = 0f
    private var dragging = false
    private var sideways = false
    /** What the page said is under the finger ([WHERE_JS]); null until it has. */
    private var where: String? = null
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
        WebHost.eval(WHERE_JS.format(java.util.Locale.ROOT, x / d, y / d)) { where = it?.trim('"') }
    }

    /** Is a vertical drag going [step] the card's, now? */
    private fun cardTakes(step: Float): Boolean {
        val w = where
        if (w == "strip") return true
        val own = w?.startsWith("own") ?: panel.onApp
        return when (panel.state) {
            SheetState.Full -> step > 0 && (w == "top" || w == "own-top")
            else -> !own
        }
    }

    /** The page asks its parents to keep out once it scrolls; this frame still decides (it hands over mid-way). */
    override fun requestDisallowInterceptTouchEvent(disallow: Boolean) {
        parent?.requestDisallowInterceptTouchEvent(disallow)
    }

    override fun onInterceptTouchEvent(ev: MotionEvent): Boolean {
        when (ev.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                downX = ev.rawX
                downY = ev.rawY
                lastY = ev.rawY
                dragging = false
                sideways = false
                where = null
                velocity?.recycle()
                velocity = VelocityTracker.obtain()
                track(ev)
                ask(ev.x, ev.y)
            }
            MotionEvent.ACTION_MOVE -> {
                track(ev)
                if (sideways) return false
                // Raw: the frame itself moves under the finger.
                val total = ev.rawY - downY
                val across = abs(ev.rawX - downX)
                val step = ev.rawY - lastY
                lastY = ev.rawY
                // Sideways first (the tabs, a carousel): the page's, to the end of the gesture.
                if (across > slop && across > abs(total)) {
                    sideways = true
                    return false
                }
                if (abs(total) < slop || abs(total) < across) return false
                if (cardTakes(step)) {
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
         * What is under (x, y): `strip` (the page's tab strip, marked
         * `data-sheet-edge`); else whether the scroller under it — or the
         * document — can't go further up (`top`) or can (``), prefixed `own`
         * inside what scrolls on its own even at half (marked
         * `data-sheet-own`: a Jarvis app's frame, the list of chats), e.g.
         * `own-top`. Into an app's frame when the page may look inside it; an
         * app from another origin (the apps origin) can't be asked, so it is
         * never at its top: it may be scrolled.
         */
        private const val WHERE_JS = """(function(x,y){function top(doc,x,y){var e=doc.elementFromPoint(x,y);
while(e&&e!==doc.body&&e!==doc.documentElement){if(e.tagName==='IFRAME'){var r=e.getBoundingClientRect(),c=null;
try{c=e.contentDocument}catch(_){}return c?top(c,x-r.left,y-r.top):''}
var s=e.ownerDocument.defaultView.getComputedStyle(e).overflowY;
if((s==='auto'||s==='scroll')&&e.scrollHeight>e.clientHeight+1)return e.scrollTop<=0?'top':'';e=e.parentElement}
var d=doc.scrollingElement;return !d||d.scrollTop<=0?'top':''}
var e=document.elementFromPoint(x,y),k=!!(e&&e.closest);if(k&&e.closest('[data-sheet-edge]'))return 'strip';
var t=top(document,x,y);return k&&e.closest('[data-sheet-own]')?'own'+(t?'-'+t:''):t})(%f,%f)"""
    }
}
