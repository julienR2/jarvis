package app.jarvis.launcher.ui

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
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
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.requiredHeight
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.wrapContentHeight
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import app.jarvis.launcher.R
import app.jarvis.launcher.core.Sheet
import app.jarvis.launcher.core.SheetState
import app.jarvis.launcher.web.WebHost
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlin.math.roundToInt

/**
 * The launcher's sheet (docs/launcher.md, *The sheet*): a card standing on
 * the home screen's bar — inset like the bar, rounded all round, its bottom
 * edge just above it — holding the warm WebView on the chat page's sheet mode.
 * The bar stays below it, the composer; the dock stays free. Half (grown up
 * to mid-screen) when opened, full (up to the status bar) dragged up; dragged
 * down it shrinks to one line above the bar, where the home screen's strip
 * takes over. The card grows and shrinks; the WebView keeps its size while it
 * moves (the card clips it) and is fitted to what shows once it rests.
 *
 * [barTop]: the bar's top, in px from the top of the screen.
 */
@Composable
fun Panel(ui: SheetUi, barTop: Float, actions: SheetActions) {
    BoxWithConstraints(Modifier.fillMaxSize()) { PanelIn(ui, barTop, actions, constraints.maxHeight.toFloat()) }
}

@Composable
private fun PanelIn(ui: SheetUi, barTop: Float, actions: SheetActions, screenPx: Float) {
    val density = LocalDensity.current
    val dark = isSystemInDarkTheme()
    val surface = if (dark) JarvisColors.bgDark else JarvisColors.bgLight
    val ink = MaterialTheme.colorScheme.onSurface
    val scope = rememberCoroutineScope()

    val fullTop = WindowInsets.statusBars.getTop(density) + with(density) { 8.dp.toPx() }
    val bottom = barTop - with(density) { GAP_DP.dp.toPx() }
    val strip = with(density) { STRIP_DP.dp.toPx() }
    val header = with(density) { 36.dp.toPx() }
    val minHalf = with(density) { 220.dp.toPx() }
    fun topOf(s: SheetState) = Sheet.panelTop(s, screenPx, fullTop, bottom, strip, minHalf)
    fun contentFor(s: SheetState) = (bottom - topOf(s) - header).coerceAtLeast(0f)

    // It grows from the strip's place, on the bar.
    val top = remember { Animatable(bottom - strip) }
    // The WebView's height: changed when the card rests, never while it moves.
    var content by remember { mutableFloatStateOf(contentFor(SheetState.Half)) }

    LaunchedEffect(ui.moves, ui.closing) {
        if (ui.closing) {
            top.animateTo(bottom, tween(180))
            actions.closed()
            return@LaunchedEffect
        }
        val s = ui.state
        // Going up, the page is fitted first: the room it gets is already there.
        if (s != SheetState.Strip && contentFor(s) > content) content = contentFor(s)
        top.animateTo(topOf(s), spring(dampingRatio = 0.9f, stiffness = Spring.StiffnessMediumLow))
        if (s != SheetState.Strip) content = contentFor(s)
        actions.settled(s)
    }

    // The bar moved (the keyboard came or went): once it rests, so does the card, on it.
    LaunchedEffect(bottom) {
        delay(150)
        if (ui.closing) return@LaunchedEffect
        val s = ui.state
        if (s != SheetState.Strip && contentFor(s) > content) content = contentFor(s)
        top.animateTo(topOf(s), spring(dampingRatio = 0.9f, stiffness = Spring.StiffnessMediumLow))
        if (s != SheetState.Strip) content = contentFor(s)
    }

    val half = topOf(SheetState.Half)
    val dim = (((bottom - strip - top.value) / (bottom - strip - half)).coerceIn(0f, 1f)) * 0.45f

    Box(Modifier.fillMaxSize()) {
        // The home screen behind, dimmed down to the bar: a tap on it puts the card down to the strip.
        if (dim > 0f) {
            Box(
                Modifier
                    .fillMaxWidth()
                    .height(with(density) { barTop.toDp() })
                    .background(Color.Black.copy(alpha = dim))
                    .pointerInput(Unit) { detectTapGestures { if (!ui.closing) actions.move(SheetState.Strip) } },
            )
        }

        val dragState = rememberDraggableState { dy ->
            scope.launch { top.snapTo((top.value + dy).coerceIn(fullTop, bottom - strip)) }
        }
        fun settle(v: Float) = actions.move(Sheet.settleAmong(ui.state, top.value, v, SheetState.entries.map(::topOf)))
        // A drag on the page that is the panel's (PanelFrame): as on the handle.
        val latestSettle by rememberUpdatedState(::settle)
        val pageDrag = remember {
            object : PanelFrame.Listener {
                override val state get() = ui.state
                override fun drag(dy: Float) = dragState.dispatchRawDelta(dy).let { }
                override fun release(velocity: Float) = latestSettle(velocity)
            }
        }
        Column(
            Modifier
                .offset { IntOffset(0, top.value.roundToInt()) }
                .padding(horizontal = 16.dp)
                .fillMaxWidth()
                .height(with(density) { (bottom - top.value).coerceAtLeast(0f).toDp() })
                .shadow(8.dp, RoundedCornerShape(18.dp))
                .clip(RoundedCornerShape(18.dp))
                .background(surface)
                .border(1.dp, ink.copy(alpha = 0.12f), RoundedCornerShape(18.dp))
                .takesTouches(),
        ) {
            Box(
                Modifier
                    .fillMaxWidth()
                    .height(with(density) { header.toDp() })
                    .draggable(
                        dragState,
                        Orientation.Vertical,
                        onDragStopped = { v -> settle(v) },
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
            Box(
                Modifier
                    .fillMaxWidth()
                    .wrapContentHeight(Alignment.Top, unbounded = true)
                    .requiredHeight(with(density) { content.toDp() }),
            ) {
                AndroidView(factory = { ctx -> PanelFrame(ctx, pageDrag).also(actions::container) }, modifier = Modifier.fillMaxSize())
                WebHost.loadError?.let { Unreachable(it, onRetry = { WebHost.reload() }) }
            }
        }
    }
}

/** Between the card and the bar. */
const val GAP_DP = 8
/** The strip's height: the card at its smallest. */
const val STRIP_DP = 48
