package app.jarvis.launcher.ui

import android.widget.FrameLayout
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectVerticalDragGestures
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.systemBars
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import app.jarvis.launcher.web.WebHost

/**
 * Jarvis over the home screen: the warm WebView, full screen (an app's chat,
 * the ✳) or as a sheet (the bar's composer). Hidden, it stays composed and
 * sized, just moved below the screen, so the page keeps its state and layout
 * and comes back instantly.
 */
@Composable
fun JarvisOverlay(ui: LauncherUi, actions: LauncherActions, onContainer: (FrameLayout) -> Unit) {
    val mode = ui.overlay
    val dark = isSystemInDarkTheme()
    var shown by remember { mutableStateOf(OverlayMode.Full) }
    if (mode != OverlayMode.Hidden) shown = mode
    BoxWithConstraints(Modifier.fillMaxSize()) {
        val screen = maxHeight
        val statusBar = with(LocalDensity.current) { WindowInsets.statusBars.getTop(this).toDp() }
        val sheetTop = statusBar + screen * 0.1f
        val top by animateDpAsState(
            when (mode) {
                OverlayMode.Hidden -> screen
                OverlayMode.Sheet -> sheetTop
                OverlayMode.Full -> 0.dp
            },
            animationSpec = tween(220),
            label = "overlay",
        )
        if (mode == OverlayMode.Sheet) {
            Box(
                Modifier
                    .fillMaxSize()
                    .background(Color.Black.copy(alpha = 0.4f))
                    .clickable(interactionSource = remember { MutableInteractionSource() }, indication = null) { actions.dismissOverlay() },
            )
        }
        val sheet = shown == OverlayMode.Sheet
        Column(
            Modifier
                .offset(y = top)
                .fillMaxWidth()
                .height(if (sheet) screen - sheetTop else screen)
                .clip(if (sheet) RoundedCornerShape(topStart = 20.dp, topEnd = 20.dp) else RoundedCornerShape(0.dp))
                .background(if (dark) JarvisColors.bgDark else JarvisColors.bgLight),
        ) {
            if (sheet) Handle(actions)
            Box(
                Modifier
                    .weight(1f)
                    .fillMaxWidth()
                    .windowInsetsPadding(
                        if (sheet) WindowInsets.navigationBars.union(WindowInsets.ime)
                        else WindowInsets.systemBars.union(WindowInsets.ime),
                    ),
            ) {
                AndroidView(factory = { ctx -> FrameLayout(ctx).also(onContainer) }, modifier = Modifier.fillMaxSize())
                WebHost.loadError?.let { Unreachable(it, onRetry = { WebHost.reload() }) }
            }
        }
    }
}

/** The sheet's grip: drag up for the full Jarvis, down (or tap outside) to close. */
@Composable
private fun Handle(actions: LauncherActions) {
    val far = with(LocalDensity.current) { 48.dp.toPx() }
    var dy by remember { mutableStateOf(0f) }
    Box(
        Modifier
            .fillMaxWidth()
            .height(22.dp)
            .semantics { contentDescription = "Drag up for the full Jarvis, down to close" }
            .clickable { actions.expandOverlay() }
            .pointerInput(Unit) {
                detectVerticalDragGestures(
                    onDragStart = { dy = 0f },
                    onDragEnd = { if (dy < -far) actions.expandOverlay() else if (dy > far) actions.dismissOverlay() },
                ) { _, d -> dy += d }
            },
        contentAlignment = Alignment.Center,
    ) {
        Box(Modifier.width(40.dp).height(4.dp).clip(RoundedCornerShape(2.dp)).background(Color.Gray.copy(alpha = 0.5f)))
    }
}

