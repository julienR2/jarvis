package app.jarvis.launcher.ui

import android.widget.FrameLayout
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.rememberDraggableState
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.requiredHeight
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import app.jarvis.launcher.R
import app.jarvis.launcher.core.Sheet
import app.jarvis.launcher.core.SheetInfo
import app.jarvis.launcher.core.SheetState
import app.jarvis.launcher.web.WebHost
import kotlinx.coroutines.launch
import kotlin.math.roundToInt

/** The sheet's own state: where it stands, and what its strip says. */
class SheetUi {
    var state by mutableStateOf(SheetState.Half)
        private set
    /** Bumped on every move, so a drag let go where it started still snaps back. */
    var moves by mutableIntStateOf(0)
        private set
    /** ✕: going away. */
    var closing by mutableStateOf(false)
    /** The strip is on screen (the frame has gone down). */
    var stripShown by mutableStateOf(false)
    var info by mutableStateOf<SheetInfo?>(null)
    /**
     * The launcher's card, moved by a swipe on the bar (docs/launcher.md,
     * *The sheet*): while [held] it follows the finger and nothing else moves
     * it. [drag] is the card's own drag, there while the card is on screen;
     * what the bar dragged before that waits in [pending].
     */
    var held by mutableStateOf(false)
    var drag: PanelFrame.Listener? = null
    var pending = 0f

    fun go(s: SheetState) {
        state = s
        closing = false
        if (s != SheetState.Down) stripShown = false
        moves++
    }
}

/** What the screen asks its activity to do. */
interface SheetActions {
    /** To another state (the activity gets the window and the page ready first). */
    fun move(to: SheetState)
    /** The sheet came to rest in [state]. */
    fun settled(state: SheetState)
    /** A tap beside the strip: the sheet steps aside, kept as it is. */
    fun aside()
    /** ✕, or the strip swiped away: the sheet goes. */
    fun close()
    /** It has gone off screen. */
    fun closed()
    fun container(c: FrameLayout)
}

/**
 * The sheet (docs/launcher.md, *The sheet*): over whatever is behind, dimmed,
 * a native frame — its handle and ✕ — holding the warm WebView on the chat
 * page's sheet mode. Half when opened, full screen dragged up, the strip
 * dragged down. The frame slides; the WebView keeps its size while it moves
 * and is fitted to what shows once it rests.
 *
 * [screenPx]: the screen's full height.
 */
@Composable
fun SheetScreen(ui: SheetUi, screenPx: Float, actions: SheetActions) {
    val density = LocalDensity.current
    val dark = isSystemInDarkTheme()
    val surface = if (dark) JarvisColors.bgDark else JarvisColors.bgLight
    val strip = if (dark) JarvisColors.surfaceDark else JarvisColors.surfaceLight
    val accent = MaterialTheme.colorScheme.primary
    val ink = MaterialTheme.colorScheme.onSurface
    val scope = rememberCoroutineScope()

    val statusTop = WindowInsets.statusBars.getTop(density).toFloat()
    val navBottom = WindowInsets.navigationBars.getBottom(density).toFloat()
    val fullTop = statusTop + with(density) { 8.dp.toPx() }
    val header = with(density) { 36.dp.toPx() }
    fun topOf(s: SheetState) = Sheet.top(s, screenPx, fullTop)
    fun contentFor(s: SheetState) = (screenPx - topOf(s) - header - navBottom).coerceAtLeast(0f)

    val top = remember { Animatable(screenPx) }
    // The WebView's height: changed when the sheet rests, never while it moves.
    var content by remember { mutableFloatStateOf(contentFor(SheetState.Half)) }

    LaunchedEffect(ui.moves, ui.closing) {
        if (ui.closing) {
            top.animateTo(screenPx, tween(200))
            actions.closed()
            return@LaunchedEffect
        }
        val s = ui.state
        // Going up, the page is fitted first: the room it gets is already there.
        if (s != SheetState.Down && contentFor(s) > content) content = contentFor(s)
        top.animateTo(topOf(s), spring(dampingRatio = 0.9f, stiffness = Spring.StiffnessMediumLow))
        if (s != SheetState.Down) content = contentFor(s)
        actions.settled(s)
    }

    val half = topOf(SheetState.Half)
    val dim = (((screenPx - top.value) / (screenPx - half)).coerceIn(0f, 1f)) * 0.45f

    BoxWithConstraints(Modifier.fillMaxSize()) {
        val width = constraints.maxWidth.toFloat()
        // The dimmed home screen: a tap on it puts the sheet down to the
        // strip; beside the strip, it puts the sheet aside.
        if (ui.stripShown) {
            Box(Modifier.fillMaxSize().pointerInput(Unit) { detectTapGestures { if (!ui.closing) actions.aside() } })
        } else if (dim > 0f) {
            Box(
                Modifier
                    .fillMaxSize()
                    .background(Color.Black.copy(alpha = dim))
                    .pointerInput(Unit) { detectTapGestures { if (!ui.closing) actions.move(SheetState.Down) } },
            )
        }

        // The frame, from its top to the bottom of the screen.
        val dragState = rememberDraggableState { dy ->
            scope.launch { top.snapTo((top.value + dy).coerceIn(fullTop, screenPx)) }
        }
        Column(
            Modifier
                .offset { IntOffset(0, top.value.roundToInt()) }
                .fillMaxWidth()
                .requiredHeight(with(density) { (screenPx - fullTop).toDp() })
                .clip(RoundedCornerShape(topStart = 18.dp, topEnd = 18.dp))
                .background(surface)
                .takesTouches(),
        ) {
            Box(
                Modifier
                    .fillMaxWidth()
                    .height(with(density) { header.toDp() })
                    .draggable(
                        dragState,
                        Orientation.Vertical,
                        onDragStopped = { v ->
                            actions.move(Sheet.settle(ui.state, top.value, v, screenPx, fullTop))
                        },
                    ),
            ) {
                Box(
                    Modifier
                        .align(Alignment.Center)
                        .size(width = 40.dp, height = 4.dp)
                        .clip(CircleShape)
                        .background(ink.copy(alpha = 0.25f)),
                )
                Box(
                    Modifier
                        .align(Alignment.CenterEnd)
                        .padding(end = 6.dp)
                        .size(36.dp)
                        .clip(CircleShape)
                        .clickable { actions.close() }
                        .semantics { contentDescription = "Done" },
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(painterResource(R.drawable.ic_close), contentDescription = null, tint = ink.copy(alpha = 0.6f), modifier = Modifier.size(20.dp))
                }
            }
            Box(Modifier.fillMaxWidth().requiredHeight(with(density) { content.toDp() })) {
                AndroidView(factory = { ctx -> FrameLayout(ctx).also(actions::container) }, modifier = Modifier.fillMaxSize())
                WebHost.loadError?.let { Unreachable(it, onRetry = { WebHost.reload() }) }
            }
        }

        // The strip: one line at the bottom — tap or drag up for half, swipe sideways = ✕.
        AnimatedVisibility(
            visible = ui.stripShown && !ui.closing,
            modifier = Modifier.align(Alignment.BottomCenter),
            enter = slideInVertically { it } + fadeIn(),
            exit = slideOutVertically { it } + fadeOut(),
        ) {
            val sx = remember { Animatable(0f) }
            var dyUp by remember { mutableFloatStateOf(0f) }
            LaunchedEffect(ui.stripShown) { sx.snapTo(0f) }
            Row(
                Modifier
                    .windowInsetsPadding(WindowInsets.navigationBars)
                    .padding(horizontal = 10.dp, vertical = 8.dp)
                    .offset { IntOffset(sx.value.roundToInt(), 0) }
                    .fillMaxWidth()
                    .height(48.dp)
                    .clip(RoundedCornerShape(14.dp))
                    .background(strip)
                    .border(1.5.dp, accent, RoundedCornerShape(14.dp))
                    .draggable(
                        rememberDraggableState { dx -> scope.launch { sx.snapTo(sx.value + dx) } },
                        Orientation.Horizontal,
                        onDragStopped = { v ->
                            if (Sheet.swipedAway(sx.value, v, width)) {
                                sx.animateTo(if (sx.value + v / 10 > 0) width else -width, tween(160))
                                actions.close()
                            } else {
                                sx.animateTo(0f, spring())
                            }
                        },
                    )
                    .draggable(
                        rememberDraggableState { dy -> dyUp += dy },
                        Orientation.Vertical,
                        onDragStarted = { dyUp = 0f },
                        onDragStopped = { v -> if (dyUp < -40f || v < -Sheet.FLICK) actions.move(SheetState.Half) },
                    )
                    .clickable { actions.move(SheetState.Half) }
                    .semantics { contentDescription = "Open the sheet" }
                    .padding(horizontal = 12.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                val info = ui.info
                Text(info?.emoji ?: "💬", fontSize = 18.sp)
                Spacer(Modifier.width(8.dp))
                Text(
                    info?.name ?: "Jarvis",
                    color = ink,
                    fontWeight = FontWeight.SemiBold,
                    fontSize = 14.sp,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.widthIn(max = 150.dp),
                )
                info?.threadTitle?.let {
                    Text(" › $it", color = ink, fontSize = 14.sp, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.widthIn(max = 130.dp))
                }
                Spacer(Modifier.width(8.dp))
                Text(
                    info?.last.orEmpty(),
                    color = ink.copy(alpha = 0.55f),
                    fontSize = 13.sp,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
                if (info?.unread == true) {
                    Spacer(Modifier.width(6.dp))
                    Box(Modifier.size(8.dp).clip(CircleShape).background(JarvisColors.danger))
                }
                Spacer(Modifier.width(6.dp))
                Text("⌃", color = ink.copy(alpha = 0.5f), fontSize = 16.sp)
            }
        }
    }
}
