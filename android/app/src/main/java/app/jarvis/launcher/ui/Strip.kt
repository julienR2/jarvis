package app.jarvis.launcher.ui

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.rememberDraggableState
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.jarvis.launcher.core.Aim
import app.jarvis.launcher.core.Sheet
import kotlinx.coroutines.launch
import kotlin.math.roundToInt

/**
 * The strip (docs/launcher.md, *The sheet*): the panel collapsed onto the
 * home screen's bar, the same card — the chat, › the thread if one is shown,
 * the last reply, a dot when unread; a handle on its top edge. Tap or drag up
 * → the panel at half; swipe sideways = ✕.
 */
@Composable
fun Strip(aim: Aim, last: String, unread: Boolean, onOpen: () -> Unit, onClose: () -> Unit) {
    val dark = isSystemInDarkTheme()
    val bg = if (dark) JarvisColors.bgDark else JarvisColors.bgLight
    val ink = MaterialTheme.colorScheme.onSurface
    val scope = rememberCoroutineScope()
    BoxWithConstraints(Modifier.fillMaxWidth().padding(horizontal = 16.dp)) {
        val width = constraints.maxWidth.toFloat()
        val sx = remember { Animatable(0f) }
        var dyUp by remember { mutableFloatStateOf(0f) }
        LaunchedEffect(aim.id) { sx.snapTo(0f) }
        Box(
            Modifier
                .offset { IntOffset(sx.value.roundToInt(), 0) }
                .fillMaxWidth()
                .height(STRIP_DP.dp)
                .shadow(8.dp, RoundedCornerShape(18.dp))
                .clip(RoundedCornerShape(18.dp))
                .background(bg)
                .border(1.dp, ink.copy(alpha = 0.12f), RoundedCornerShape(18.dp))
                .draggable(
                    rememberDraggableState { dx -> scope.launch { sx.snapTo(sx.value + dx) } },
                    Orientation.Horizontal,
                    onDragStopped = { v ->
                        if (Sheet.swipedAway(sx.value, v, width)) {
                            sx.animateTo(if (sx.value + v / 10 > 0) width else -width, tween(160))
                            onClose()
                        } else {
                            sx.animateTo(0f, spring())
                        }
                    },
                )
                .draggable(
                    rememberDraggableState { dy -> dyUp += dy },
                    Orientation.Vertical,
                    onDragStarted = { dyUp = 0f },
                    onDragStopped = { v -> if (dyUp < -40f || v < -Sheet.FLICK) onOpen() },
                )
                .clickable { onOpen() }
                .semantics { contentDescription = "Open the sheet" },
        ) {
          // The handle, as on the panel: it opens.
          Box(Modifier.align(Alignment.TopCenter).padding(top = 5.dp).size(width = 32.dp, height = 3.dp).clip(CircleShape).background(ink.copy(alpha = 0.25f)))
          Row(Modifier.fillMaxSize().padding(start = 14.dp, end = 14.dp, top = 4.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(aim.emoji ?: "💬", fontSize = 18.sp)
            Spacer(Modifier.width(8.dp))
            Text(
                aim.name.ifBlank { "Jarvis" },
                color = ink,
                fontWeight = FontWeight.SemiBold,
                fontSize = 14.sp,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.widthIn(max = 150.dp),
            )
            when {
                aim.thread != null -> " › 🧵 ${aim.threadTitle.orEmpty().ifBlank { "Thread" }}"
                aim.newThread -> " › ＋"
                else -> null
            }?.let {
                Text(it, color = ink, fontSize = 14.sp, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.widthIn(max = 130.dp))
            }
            Spacer(Modifier.width(8.dp))
            Text(
                last,
                color = ink.copy(alpha = 0.55f),
                fontSize = 13.sp,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
            )
            if (unread) {
                Spacer(Modifier.width(8.dp))
                Box(Modifier.size(8.dp).clip(CircleShape).background(JarvisColors.danger))
            }
          }
        }
    }
}
