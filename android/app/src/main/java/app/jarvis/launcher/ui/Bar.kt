package app.jarvis.launcher.ui

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material3.CircularProgressIndicator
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
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.AwaitPointerEventScope
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.PointerId
import androidx.compose.ui.input.pointer.PointerInputChange
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.util.VelocityTracker
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntRect
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Popup
import androidx.compose.ui.window.PopupPositionProvider
import androidx.compose.ui.window.PopupProperties
import app.jarvis.launcher.Aimed
import app.jarvis.launcher.Composer
import app.jarvis.launcher.R
import app.jarvis.launcher.core.Aim
import app.jarvis.launcher.core.Aiming
import app.jarvis.launcher.core.ChatRef
import app.jarvis.launcher.core.IconMove
import kotlinx.coroutines.delay
import kotlin.math.abs
import kotlin.math.roundToInt

/** What the bar asks of the screen it is on: the home screen or the sheet. */
interface BarActions {
    fun send()
    fun attach()
    fun record()
    fun stopRecording(andSend: Boolean)
    fun cancelRecording()
    /** Picked in the stack or a list, or the icon dragged right (null: ✳, a new chat). */
    fun aim(at: Aim?)
    /** The list of every chat opened: its topics, asked for again. */
    fun topicsWanted() {}
    /** The full Jarvis, offered at the end of the list of every chat (the home screen only). */
    val opensJarvis: Boolean get() = false
    fun openJarvis() {}
    /**
     * A vertical swipe on the bar, outside the icon, about to move the
     * sheet's card ([up]: its way). False: the card doesn't take it (closed
     * and going down, or nothing to show), and the bar keeps the touch.
     */
    fun cardStart(up: Boolean): Boolean = false
    /** The card follows the finger: [dy] px, down is positive. */
    fun cardDrag(dy: Float) {}
    /** Let go at [velocity] px/s: the card snaps. */
    fun cardRelease(velocity: Float) {}
}

/** What the icon has open above the bar. */
enum class Pick { None, Stack, Recent, All }

class Picker {
    var mode by mutableStateOf(Pick.None)
    /** The stack's highlighted entry. */
    var sel by mutableIntStateOf(0)
    /** The icon dragged right, in px: past [RIGHT_DP] it lets go to ✳. */
    var shift by mutableFloatStateOf(0f)
}

private const val RIGHT_DP = 56
private const val ROW_DP = 44

/**
 * The bar (docs/launcher.md, *The bar*): native, behaving like Jarvis's
 * composer — 📎 attaches, 🎙 records (✕ cancel · ✎ edit first · ➤ send), ➤
 * sends — to what it is aimed at, shown by the icon at its left: Jarvis's
 * mark for ✳ (a new chat), else the chat's emoji. The icon's gestures start
 * on it: drag up/down = the recent stack, release to aim; drag right = ✳;
 * hold = every chat by topic; tap = the recent list. A dot on it: a recent
 * entry other than the aim has news. Anywhere else on the bar, a vertical
 * swipe moves the sheet's card ([cardSwipe]); a tap still types.
 *
 * [focus] bumped: the field takes the keyboard. [blur] or [blurs] bumped: it
 * lets go. [recent] bumped: the recent list opens, as a tap on the icon does
 * (the widget's icon).
 */
@Composable
fun Bar(composer: Composer, actions: BarActions, focus: Int = 0, blur: Boolean = false, blurs: Int = 0, recent: Int = 0) {
    val focusRq = remember { FocusRequester() }
    val keyboard = LocalSoftwareKeyboardController.current
    val focusManager = LocalFocusManager.current
    val ink = MaterialTheme.colorScheme.onSurface
    val picker = remember { Picker() }
    val aim = Aimed.aim
    LaunchedEffect(focus) {
        if (focus > 0) {
            // After the drawer has closed and let go of its own keyboard.
            delay(300)
            focusRq.requestFocus()
            keyboard?.show()
        }
    }
    LaunchedEffect(recent) {
        if (recent > 0) picker.mode = Pick.Recent
    }
    LaunchedEffect(blur, blurs) {
        if (blur || blurs > 0) focusManager.clearFocus()
        if (blur) picker.mode = Pick.None
    }
    var barWidth by remember { mutableIntStateOf(0) }
    Column(Modifier.padding(horizontal = 16.dp).fillMaxWidth()) {
        if (composer.files.isNotEmpty()) {
            Row(Modifier.horizontalScroll(rememberScrollState()).padding(bottom = 6.dp), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                composer.files.forEach { f ->
                    Row(
                        Modifier.clip(RoundedCornerShape(14.dp)).background(MaterialTheme.colorScheme.surface.copy(alpha = 0.92f)).padding(start = 10.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(f.name, fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis, color = ink, modifier = Modifier.widthIn(max = 160.dp))
                        if (!composer.sending) {
                            BarButton(R.drawable.ic_close, "Remove ${f.name}", size = 30, iconSize = 14) { composer.detach(f) }
                        } else {
                            Spacer(Modifier.size(10.dp))
                        }
                    }
                }
            }
        }
        Box(Modifier.fillMaxWidth().onSizeChanged { barWidth = it.width }) {
            Row(
                Modifier
                    .fillMaxWidth()
                    .heightIn(min = 52.dp)
                    // Above the tiles (they cast a 2dp shadow) when the keyboard lifts the bar over the grid.
                    .shadow(6.dp, RoundedCornerShape(26.dp))
                    .clip(RoundedCornerShape(26.dp))
                    .background(MaterialTheme.colorScheme.surface)
                    .cardSwipe(actions, iconEnd = (6 + 40).dp)
                    .padding(horizontal = 6.dp, vertical = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                AimIcon(aim, picker, actions)
                when {
                    composer.recording -> {
                        BarButton(R.drawable.ic_close, "Cancel recording") { actions.cancelRecording() }
                        Box(Modifier.size(8.dp).clip(CircleShape).background(JarvisColors.danger))
                        Text(
                            "%d:%02d".format(composer.seconds / 60, composer.seconds % 60),
                            color = JarvisColors.danger,
                            fontSize = 14.sp,
                            modifier = Modifier.padding(start = 6.dp).weight(1f),
                        )
                        BarButton(R.drawable.ic_edit, "Transcribe to text") { actions.stopRecording(andSend = false) }
                        SendButton(sending = false) { actions.stopRecording(andSend = true) }
                    }
                    composer.transcribing -> {
                        Text("Transcribing…", color = ink.copy(alpha = 0.6f), fontSize = 15.sp, modifier = Modifier.padding(start = 10.dp).weight(1f))
                        Box(Modifier.size(44.dp), contentAlignment = Alignment.Center) { CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp) }
                    }
                    else -> {
                        Box(Modifier.weight(1f).padding(start = 10.dp, end = 4.dp, top = 8.dp, bottom = 8.dp)) {
                            if (composer.text.isEmpty()) {
                                Text(Aiming.placeholder(aim), color = ink.copy(alpha = 0.55f), fontSize = 15.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            }
                            BasicTextField(
                                value = composer.text,
                                onValueChange = composer::edit,
                                enabled = !composer.sending,
                                maxLines = 5,
                                textStyle = TextStyle(color = ink, fontSize = 15.sp),
                                cursorBrush = SolidColor(MaterialTheme.colorScheme.primary),
                                modifier = Modifier.fillMaxWidth().focusRequester(focusRq).semantics { contentDescription = "Ask Jarvis" },
                            )
                        }
                        if (!composer.sending) BarButton(R.drawable.ic_attach, "Attach files") { actions.attach() }
                        if (composer.canSend || composer.sending) {
                            SendButton(sending = composer.sending) { actions.send() }
                        } else {
                            BarButton(R.drawable.ic_mic, "Dictate") { actions.record() }
                        }
                    }
                }
            }
            if (picker.mode != Pick.None) Picked(picker, aim, barWidth, actions)
        }
    }
}

/**
 * The icon and its gestures. Nothing is consumed before the press is known,
 * then the whole gesture is the icon's (the home screen's swipes stay out).
 */
@Composable
private fun AimIcon(aim: Aim?, picker: Picker, actions: BarActions) {
    val density = LocalDensity.current
    val haptic = LocalHapticFeedback.current
    val right = with(density) { RIGHT_DP.dp.toPx() }
    val step = with(density) { ROW_DP.dp.toPx() }
    val news = Aiming.news(Aimed.refs, aim)
    Box(
        Modifier
            .size(40.dp)
            .offset { IntOffset(picker.shift.roundToInt(), 0) }
            .pointerInput(Unit) {
                awaitEachGesture {
                    val down = awaitFirstDown(requireUnconsumed = false)
                    down.consume()
                    val id = down.id
                    val slop = viewConfiguration.touchSlop
                    picker.mode = Pick.None
                    var move: IconMove? = null
                    var tapped = false
                    val decided = withTimeoutOrNull(viewConfiguration.longPressTimeoutMillis) {
                        while (true) {
                            val c = next(id) ?: break
                            if (!c.pressed) { tapped = true; break }
                            val d = c.position - down.position
                            move = Aiming.move(d.x, d.y, slop)
                            if (move != null) { c.consume(); break }
                        }
                        true
                    }
                    when {
                        decided == null -> {
                            // Held: every chat, by topic. The rest of the press is the list's.
                            haptic.performHapticFeedback(HapticFeedbackType.LongPress)
                            actions.topicsWanted()
                            picker.mode = Pick.All
                            drain(id)
                        }
                        tapped -> picker.mode = Pick.Recent
                        move == IconMove.Stack -> {
                            val recent = Aiming.recent(Aimed.refs)
                            if (recent.isEmpty()) return@awaitEachGesture drain(id)
                            val from = recent.indexOfFirst { Aiming.isAim(it, Aimed.aim) }.coerceAtLeast(0)
                            picker.sel = from
                            picker.mode = Pick.Stack
                            haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                            var released = false
                            while (true) {
                                val c = next(id) ?: break
                                c.consume()
                                if (!c.pressed) { released = true; break }
                                val sel = Aiming.pick(from, c.position.y - down.position.y, step, recent.size)
                                if (sel != picker.sel) {
                                    picker.sel = sel
                                    haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                                }
                            }
                            picker.mode = Pick.None
                            if (released) recent.getOrNull(picker.sel)?.let { actions.aim(it.aim()) }
                        }
                        move == IconMove.Right -> {
                            var dx = 0f
                            var released = false
                            while (true) {
                                val c = next(id) ?: break
                                c.consume()
                                dx = c.position.x - down.position.x
                                if (!c.pressed) { released = true; break }
                                picker.shift = dx.coerceIn(0f, right)
                            }
                            picker.shift = 0f
                            if (released && dx >= right * 0.7f && Aimed.aim != null) {
                                haptic.performHapticFeedback(HapticFeedbackType.LongPress)
                                actions.aim(null)
                            }
                        }
                        else -> drain(id)
                    }
                }
            }
            .semantics { contentDescription = if (aim == null) "Aimed at a new chat" else "Aimed at ${aim.name}" },
        contentAlignment = Alignment.Center,
    ) {
        val e = aim?.emoji
        when {
            aim == null -> Image(painterResource(R.drawable.jarvis_art), contentDescription = null, modifier = Modifier.size(34.dp).clip(CircleShape))
            else -> Box(
                Modifier.size(34.dp).clip(CircleShape).background(MaterialTheme.colorScheme.primary.copy(alpha = 0.14f)),
                contentAlignment = Alignment.Center,
            ) {
                Text(e ?: aim.name.take(1).uppercase().ifEmpty { "💬" }, fontSize = if (e != null) 20.sp else 16.sp, fontWeight = FontWeight.SemiBold, color = MaterialTheme.colorScheme.onSurface)
            }
        }
        if (news) Box(Modifier.align(Alignment.TopEnd).size(10.dp).clip(CircleShape).background(JarvisColors.danger).border(1.5.dp, MaterialTheme.colorScheme.surface, CircleShape))
    }
}

/**
 * A vertical swipe starting on the bar right of [iconEnd] (the icon keeps its
 * own) moves the sheet's card, following the finger; let go, it snaps
 * (docs/launcher.md, *The sheet*). Watched before the field and the buttons
 * see it, and taken only once it is clearly vertical: a tap still focuses the
 * field, a press still presses, a sideways drag still selects.
 */
private fun Modifier.cardSwipe(actions: BarActions, iconEnd: androidx.compose.ui.unit.Dp): Modifier = pointerInput(actions) {
    val icon = iconEnd.toPx()
    awaitEachGesture {
        val down = awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
        if (down.position.x < icon) return@awaitEachGesture
        val slop = viewConfiguration.touchSlop
        val tracker = VelocityTracker()
        tracker.addPosition(down.uptimeMillis, down.position)
        var taking = false
        var released = false
        var last = 0f
        try {
            while (true) {
                val c = awaitPointerEvent(PointerEventPass.Initial).changes.firstOrNull { it.id == down.id } ?: break
                tracker.addPosition(c.uptimeMillis, c.position)
                if (!c.pressed) {
                    if (taking) {
                        c.consume()
                        released = true
                        actions.cardRelease(tracker.calculateVelocity().y)
                    }
                    break
                }
                if (taking) {
                    c.consume()
                    actions.cardDrag(c.position.y - last)
                    last = c.position.y
                    continue
                }
                val d = c.position - down.position
                if (abs(d.x) > slop && abs(d.x) >= abs(d.y)) break
                if (abs(d.y) > slop) {
                    if (!actions.cardStart(up = d.y < 0)) break
                    taking = true
                    c.consume()
                    // From where it became a swipe: the card doesn't jump by the slop.
                    last = down.position.y + if (d.y < 0) -slop else slop
                    actions.cardDrag(c.position.y - last)
                    last = c.position.y
                }
            }
        } finally {
            if (taking && !released) actions.cardRelease(0f)
        }
    }
}

/** The pointer's next change (null: it went away). */
private suspend fun AwaitPointerEventScope.next(id: PointerId): PointerInputChange? =
    awaitPointerEvent().changes.firstOrNull { it.id == id }

/** The rest of a press, taken so nothing under the icon sees it. */
private suspend fun AwaitPointerEventScope.drain(id: PointerId) {
    while (true) {
        val c = next(id) ?: return
        c.consume()
        if (!c.pressed) return
    }
}

/** Above the bar, as wide as it. */
private class Above(private val gap: Int) : PopupPositionProvider {
    override fun calculatePosition(anchorBounds: IntRect, windowSize: IntSize, layoutDirection: LayoutDirection, popupContentSize: IntSize) =
        IntOffset(anchorBounds.left, (anchorBounds.top - popupContentSize.height - gap).coerceAtLeast(0))
}

/** What the icon opened above the bar: the stack while the finger is down, or a list to tap in. */
@Composable
private fun Picked(picker: Picker, aim: Aim?, width: Int, actions: BarActions) {
    val density = LocalDensity.current
    val gap = with(density) { 8.dp.roundToPx() }
    val tappable = picker.mode != Pick.Stack
    Popup(
        popupPositionProvider = remember(gap) { Above(gap) },
        onDismissRequest = { picker.mode = Pick.None },
        properties = PopupProperties(focusable = tappable),
    ) {
        val maxH = (LocalConfiguration.current.screenHeightDp * 0.62f).dp
        Column(
            Modifier
                .width(with(density) { width.toDp() })
                .heightIn(max = maxH)
                .shadow(10.dp, RoundedCornerShape(18.dp))
                .clip(RoundedCornerShape(18.dp))
                .background(MaterialTheme.colorScheme.surface)
                .border(1.dp, MaterialTheme.colorScheme.primary.copy(alpha = 0.5f), RoundedCornerShape(18.dp))
                .padding(6.dp),
        ) {
            fun pick(to: Aim?) {
                picker.mode = Pick.None
                actions.aim(to)
            }
            when (picker.mode) {
                Pick.Stack, Pick.Recent -> {
                    val recent = Aiming.recent(Aimed.refs)
                    Hint(if (picker.mode == Pick.Stack) "Recent · release to aim" else "Recent")
                    if (recent.isEmpty()) Hint("Nothing yet")
                    // The most recent nearest the bar.
                    recent.indices.reversed().forEach { i ->
                        val r = recent[i]
                        val on = if (picker.mode == Pick.Stack) i == picker.sel else Aiming.isAim(r, aim)
                        RefRow(r, on, strong = picker.mode == Pick.Stack, onClick = if (tappable) ({ pick(r.aim()) }) else null)
                    }
                }
                Pick.All -> AllChats(aim, ::pick, actions)
                Pick.None -> Unit
            }
        }
    }
}

@Composable
private fun AllChats(aim: Aim?, pick: (Aim?) -> Unit, actions: BarActions) {
    var query by remember { mutableStateOf("") }
    val ink = MaterialTheme.colorScheme.onSurface
    val groups = Aiming.byTopic(Aimed.refs, Aimed.topics, query)
    Box(
        Modifier
            .fillMaxWidth()
            .padding(4.dp)
            .clip(RoundedCornerShape(12.dp))
            .background(ink.copy(alpha = 0.06f))
            .padding(horizontal = 12.dp, vertical = 9.dp),
    ) {
        if (query.isEmpty()) Text("Search chats", color = ink.copy(alpha = 0.5f), fontSize = 14.sp)
        BasicTextField(
            value = query,
            onValueChange = { query = it },
            singleLine = true,
            textStyle = TextStyle(color = ink, fontSize = 14.sp),
            cursorBrush = SolidColor(MaterialTheme.colorScheme.primary),
            modifier = Modifier.fillMaxWidth().semantics { contentDescription = "Search chats" },
        )
    }
    LazyColumn {
        if (query.isBlank()) {
            item { NewChatRow(on = aim == null) { pick(null) } }
        }
        groups.forEach { g ->
            item { Hint(g.name ?: if (query.isBlank()) "Chats" else "Found") }
            items(g.chats, key = { it.id }) { r -> RefRow(r, Aiming.isAim(r, aim), strong = false) { pick(r.aim()) } }
        }
        if (query.isNotBlank() && groups.isEmpty()) item { Hint("No chat found") }
        if (actions.opensJarvis && query.isBlank()) {
            item {
                Row(
                    Modifier.fillMaxWidth().height(ROW_DP.dp).clip(RoundedCornerShape(10.dp)).clickable { pick(Aimed.aim); actions.openJarvis() }.padding(horizontal = 10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Image(painterResource(R.drawable.jarvis_art), contentDescription = null, modifier = Modifier.size(22.dp).clip(CircleShape))
                    Spacer(Modifier.width(10.dp))
                    Text("Open Jarvis", color = ink.copy(alpha = 0.7f), fontSize = 14.sp)
                }
            }
        }
    }
}

@Composable
private fun Hint(text: String) {
    Text(
        text,
        color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.5f),
        fontSize = 11.sp,
        fontWeight = FontWeight.SemiBold,
        modifier = Modifier.padding(start = 10.dp, top = 6.dp, bottom = 4.dp),
    )
}

@Composable
private fun NewChatRow(on: Boolean, onClick: () -> Unit) {
    val ink = MaterialTheme.colorScheme.onSurface
    Row(
        Modifier
            .fillMaxWidth()
            .height(ROW_DP.dp)
            .clip(RoundedCornerShape(10.dp))
            .background(if (on) MaterialTheme.colorScheme.primary.copy(alpha = 0.14f) else Color.Transparent)
            .clickable(onClick = onClick)
            .padding(horizontal = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text("✳", color = MaterialTheme.colorScheme.primary, fontWeight = FontWeight.Bold, fontSize = 18.sp, modifier = Modifier.width(30.dp))
        Text("New chat", color = ink, fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
    }
}

/** A chat, or a thread under its chat's name; a dot when it has news. [strong]: the stack's highlight. */
@Composable
private fun RefRow(r: ChatRef, on: Boolean, strong: Boolean, onClick: (() -> Unit)?) {
    val accent = MaterialTheme.colorScheme.primary
    val ink = if (on && strong) Color.White else MaterialTheme.colorScheme.onSurface
    Row(
        Modifier
            .fillMaxWidth()
            .height(ROW_DP.dp)
            .clip(RoundedCornerShape(10.dp))
            .background(if (on) (if (strong) accent else accent.copy(alpha = 0.14f)) else Color.Transparent)
            .then(if (onClick != null) Modifier.clickable(onClick = onClick) else Modifier)
            .padding(horizontal = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(r.emoji ?: "💬", fontSize = 18.sp, modifier = Modifier.width(30.dp))
        Text(
            r.name.ifBlank { "Chat" },
            color = ink,
            fontSize = 14.sp,
            fontWeight = if (r.isThread) FontWeight.Normal else FontWeight.SemiBold,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = if (r.isThread) Modifier.widthIn(max = 120.dp) else Modifier.weight(1f),
        )
        if (r.isThread) {
            Text(
                " › 🧵 ${r.threadTitle.orEmpty().ifBlank { "Thread" }}",
                color = ink,
                fontSize = 14.sp,
                fontWeight = FontWeight.SemiBold,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
            )
        }
        if (r.unread) Box(Modifier.padding(start = 6.dp).size(8.dp).clip(CircleShape).background(if (on && strong) Color.White else JarvisColors.danger))
    }
}

@Composable
private fun BarButton(icon: Int, label: String, size: Int = 44, iconSize: Int = 22, onClick: () -> Unit) {
    Box(
        Modifier.size(size.dp).clip(CircleShape).clickable(onClick = onClick).semantics { contentDescription = label },
        contentAlignment = Alignment.Center,
    ) {
        Icon(painterResource(icon), contentDescription = null, tint = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.7f), modifier = Modifier.size(iconSize.dp))
    }
}

/** ➤ in Jarvis's accent; a small loader on it while the message goes. */
@Composable
private fun SendButton(sending: Boolean, onClick: () -> Unit) {
    Box(
        Modifier
            .padding(start = 2.dp)
            .size(40.dp)
            .clip(CircleShape)
            .background(MaterialTheme.colorScheme.primary)
            .clickable(enabled = !sending, onClick = onClick)
            .semantics { contentDescription = if (sending) "Sending" else "Send" },
        contentAlignment = Alignment.Center,
    ) {
        if (sending) CircularProgressIndicator(Modifier.size(18.dp), color = Color.White, strokeWidth = 2.dp)
        else Icon(painterResource(R.drawable.ic_send), contentDescription = null, tint = Color.White, modifier = Modifier.size(18.dp))
    }
}
