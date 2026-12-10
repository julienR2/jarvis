package app.jarvis.launcher.ui

import android.widget.FrameLayout
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.systemBars
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import app.jarvis.launcher.web.WebHost

/**
 * Jarvis over the home screen: the warm WebView, full screen. Hidden, it
 * stays composed and sized, just moved below the screen, so the page keeps
 * its state and layout and comes back instantly. Shown, it takes every touch:
 * nothing reaches the home screen under it.
 */
@Composable
fun JarvisOverlay(ui: LauncherUi, onContainer: (FrameLayout) -> Unit) {
    val dark = isSystemInDarkTheme()
    BoxWithConstraints(Modifier.fillMaxSize()) {
        val screen = maxHeight
        val top by animateDpAsState(if (ui.jarvisOpen) 0.dp else screen, animationSpec = tween(220), label = "overlay")
        Box(
            Modifier
                .offset(y = top)
                .fillMaxWidth()
                .height(screen)
                .then(if (ui.jarvisOpen) Modifier.takesTouches() else Modifier)
                .background(if (dark) JarvisColors.bgDark else JarvisColors.bgLight)
                .windowInsetsPadding(WindowInsets.systemBars.union(WindowInsets.ime)),
        ) {
            AndroidView(factory = { ctx -> FrameLayout(ctx).also(onContainer) }, modifier = Modifier.fillMaxSize())
            WebHost.loadError?.let { Unreachable(it, onRetry = { WebHost.reload() }) }
        }
    }
}
