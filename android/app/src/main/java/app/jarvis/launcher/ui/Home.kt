package app.jarvis.launcher.ui

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.detectVerticalDragGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.nestedscroll.NestedScrollConnection
import androidx.compose.ui.input.nestedscroll.NestedScrollSource
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.unit.Velocity
import androidx.compose.ui.layout.boundsInRoot
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.jarvis.launcher.BuildConfig
import app.jarvis.launcher.Entry
import app.jarvis.launcher.HomeModel
import app.jarvis.launcher.JarvisEntry
import app.jarvis.launcher.PhoneEntry
import app.jarvis.launcher.R
import app.jarvis.launcher.core.DropTarget
import kotlin.math.roundToInt

const val COLUMNS = 4

/** Direction A: the curated grid, the Jarvis bar above the dock. */
@Composable
fun HomeScreen(model: HomeModel, ui: LauncherUi, actions: LauncherActions) {
    val density = LocalDensity.current
    val swipe = with(density) { 56.dp.toPx() }
    var dy by remember { mutableStateOf(0f) }
    Column(
        Modifier
            .fillMaxSize()
            .statusBarsPadding()
            .navigationBarsPadding()
            // Swipe up: the drawer. Swipe down: Android's notification shade.
            .pointerInput(Unit) {
                detectVerticalDragGestures(
                    onDragStart = { dy = 0f },
                    onDragEnd = {
                        if (dy < -swipe) ui.drawerOpen = true else if (dy > swipe) actions.expandShade()
                    },
                    onVerticalDrag = { _, d -> dy += d },
                )
            }
            .pointerInput(Unit) { detectTapGestures(onLongPress = { ui.homeMenu = true }) },
    ) {
        Banners(model, actions)
        // The grid scrolls when it is long; what it doesn't use of a swipe opens
        // the drawer or the shade, like a swipe anywhere else.
        val leftover = remember {
            object : NestedScrollConnection {
                var acc = 0f
                override fun onPostScroll(consumed: Offset, available: Offset, source: NestedScrollSource): Offset {
                    if (source != NestedScrollSource.UserInput) return Offset.Zero
                    acc += available.y
                    if (acc < -swipe) {
                        acc = 0f
                        ui.drawerOpen = true
                    } else if (acc > swipe) {
                        acc = 0f
                        actions.expandShade()
                    }
                    return Offset.Zero
                }
                override suspend fun onPostFling(consumed: Velocity, available: Velocity): Velocity {
                    acc = 0f
                    return Velocity.Zero
                }
            }
        }
        Box(
            Modifier
                .weight(1f)
                .fillMaxWidth()
                .nestedScroll(leftover)
                .onGloballyPositioned { ui.drag.gridArea = it.boundsInRoot().toBounds() },
        ) {
            Grid(model, ui, actions)
            Box(Modifier.align(Alignment.TopEnd).padding(end = 24.dp)) { HomeMenu(ui, actions) }
        }
        Bar(actions)
        Spacer(Modifier.height(12.dp))
        Dock(model, ui, actions)
        Spacer(Modifier.height(8.dp))
    }
}

@Composable
private fun Banners(model: HomeModel, actions: LauncherActions) {
    val lines = buildList<Pair<String, (() -> Unit)?>> {
        if (model.instance == null) add("Set up Jarvis" to actions::changeAddress)
        else if (model.reachable == false) add("Jarvis is unreachable · your apps still work" to actions::retryJarvis)
        else if (model.signedOut) add("Sign in to Jarvis" to actions::openJarvis)
        model.updateProgress?.let { add(it to null) }
            ?: model.update?.let { add("Update available · ${it.versionName}" to actions::installUpdate) }
    }
    Column(Modifier.fillMaxWidth().padding(top = 8.dp), horizontalAlignment = Alignment.CenterHorizontally) {
        lines.forEach { (text, onClick) ->
            Text(
                text,
                color = Color.White,
                fontSize = 13.sp,
                modifier = Modifier
                    .padding(vertical = 3.dp)
                    .clip(RoundedCornerShape(16.dp))
                    .background(Color.Black.copy(alpha = 0.45f))
                    .then(if (onClick != null) Modifier.clickable(onClick = onClick) else Modifier)
                    .padding(horizontal = 14.dp, vertical = 7.dp),
            )
        }
    }
}

@Composable
private fun Grid(model: HomeModel, ui: LauncherUi, actions: LauncherActions) {
    val keys = model.layout.grid
    val target = if (ui.drag.active) ui.drag.target(keys.size) else null
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 12.dp, vertical = 16.dp)) {
        if (keys.none { model.entry(it) != null }) {
            Text(
                "Swipe up for all your apps.\nLong-press one to add it here.",
                style = onWallpaper.copy(fontSize = 14.sp),
                modifier = Modifier.fillMaxWidth().padding(top = 120.dp),
            )
        }
        keys.indices.chunked(COLUMNS).forEach { row ->
            Row(Modifier.fillMaxWidth()) {
                row.forEach { i ->
                    val key = keys[i]
                    Box(
                        Modifier
                            .weight(1f)
                            .onGloballyPositioned { ui.drag.gridCells[i] = it.boundsInRoot().toBounds() }
                            .then(if (target == DropTarget.Grid(i)) Modifier.dropHighlight() else Modifier),
                        contentAlignment = Alignment.Center,
                    ) {
                        model.entry(key)?.let { Cell(it, Where.Grid, model, ui, actions) { LabeledIcon(it, model::icon) } }
                    }
                }
                repeat(COLUMNS - row.size) { Spacer(Modifier.weight(1f)) }
            }
        }
    }
}

private fun Modifier.dropHighlight() =
    this.clip(RoundedCornerShape(18.dp)).background(Color.White.copy(alpha = 0.22f))

/** "Ask Jarvis…": a native placeholder for Jarvis's own composer, opened in a sheet. */
@Composable
private fun Bar(actions: LauncherActions) {
    Row(
        Modifier
            .padding(horizontal = 16.dp)
            .fillMaxWidth()
            .height(52.dp)
            .clip(RoundedCornerShape(26.dp))
            .background(MaterialTheme.colorScheme.surface.copy(alpha = 0.92f)),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(
            Modifier
                .padding(start = 8.dp)
                .size(38.dp)
                .clip(CircleShape)
                .clickable { actions.openJarvis() }
                .semantics { contentDescription = "Open Jarvis" },
            contentAlignment = Alignment.Center,
        ) {
            Image(painterResource(R.drawable.jarvis_art), contentDescription = null, modifier = Modifier.size(34.dp).clip(CircleShape))
        }
        Text(
            "Ask Jarvis…",
            color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.6f),
            fontSize = 15.sp,
            modifier = Modifier
                .weight(1f)
                .height(52.dp)
                .clickable { actions.compose("text") }
                .padding(start = 10.dp, top = 15.dp),
        )
        BarButton(R.drawable.ic_attach, "Attach files") { actions.compose("files") }
        BarButton(R.drawable.ic_mic, "Dictate") { actions.compose("voice") }
        Spacer(Modifier.size(6.dp))
    }
}

@Composable
private fun BarButton(icon: Int, label: String, onClick: () -> Unit) {
    Box(
        Modifier.size(44.dp).clip(CircleShape).clickable(onClick = onClick).semantics { contentDescription = label },
        contentAlignment = Alignment.Center,
    ) {
        Icon(painterResource(icon), contentDescription = null, tint = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.7f), modifier = Modifier.size(22.dp))
    }
}

@Composable
private fun Dock(model: HomeModel, ui: LauncherUi, actions: LauncherActions) {
    val target = if (ui.drag.active) ui.drag.target(model.layout.grid.size) else null
    Row(Modifier.fillMaxWidth().padding(horizontal = 12.dp).height(72.dp), verticalAlignment = Alignment.CenterVertically) {
        model.layout.dock.forEachIndexed { i, key ->
            Box(
                Modifier
                    .weight(1f)
                    .height(68.dp)
                    .onGloballyPositioned { ui.drag.dockCells[i] = it.boundsInRoot().toBounds() }
                    .then(
                        when {
                            target == DropTarget.Dock(i) -> Modifier.dropHighlight()
                            ui.drag.active && key == null -> Modifier.border(1.dp, Color.White.copy(alpha = 0.35f), RoundedCornerShape(18.dp))
                            else -> Modifier
                        },
                    ),
                contentAlignment = Alignment.Center,
            ) {
                key?.let(model::entry)?.let { Cell(it, Where.Dock, model, ui, actions) { EntryIcon(it, 54.dp, model::icon) } }
            }
        }
    }
}

/** An icon that opens on tap, shows its menu on a long press, and drags after it. */
@Composable
fun Cell(entry: Entry, where: Where, model: HomeModel, ui: LauncherUi, actions: LauncherActions, content: @Composable () -> Unit) {
    var menu by remember { mutableStateOf(false) }
    val current by rememberUpdatedState(entry)
    val haptic = LocalHapticFeedback.current
    val dragging = ui.drag.key == entry.key
    Box(
        Modifier
            .alpha(if (dragging) 0.3f else 1f)
            .iconGestures(
                entry.key,
                object : IconGestures {
                    override fun onTap() = actions.open(current)
                    override fun onLongPress() {
                        haptic.performHapticFeedback(HapticFeedbackType.LongPress)
                        menu = true
                    }
                    override fun onDragStart(at: Offset) {
                        menu = false
                        ui.drag.start(current.key, where, at)
                    }
                    override fun onDrag(at: Offset) {
                        ui.drag.pos = at
                    }
                    override fun onDragEnd() {
                        ui.drag.end(model.layout)?.let { next -> model.editLayout { next } }
                        if (where == Where.Drawer) ui.drawerOpen = false
                    }
                },
            ),
    ) {
        content()
        EntryMenu(entry, where, menu, { menu = false }, model, ui, actions)
    }
}

@Composable
private fun EntryMenu(entry: Entry, where: Where, expanded: Boolean, close: () -> Unit, model: HomeModel, ui: LauncherUi, actions: LauncherActions) {
    val own: List<Pair<String, () -> Unit>> = when (entry) {
        is JarvisEntry -> listOf(
            "Open app" to { actions.openJarvisApp(entry.app, "app") },
            "Open its chat" to { actions.openJarvisApp(entry.app, "chat") },
            "New thread…" to { actions.openJarvisApp(entry.app, "thread") },
            "Copy app link" to { actions.copyAppLink(entry.app) },
        )
        is PhoneEntry -> listOf(
            "App info" to { actions.appInfo(entry) },
            "Uninstall" to { actions.uninstall(entry) },
            "Ask Jarvis about it…" to { actions.compose("text", "About the app “${entry.name}”: ") },
        )
    }
    val placing: List<Pair<String, () -> Unit>> = if (where == Where.Drawer && entry.key !in model.layout) listOf(
        "Add to home" to {
            model.editLayout { it.addToGrid(entry.key) }
            actions.toast("Added to your home screen")
        },
        "Add to dock" to {
            val next = model.layout.putInDock(entry.key)
            if (next == null) actions.toast("The dock is full: remove one from it first") else model.editLayout { next }
        },
    ) else listOf("Remove from home" to { model.editLayout { it.remove(entry.key) } })
    DropdownMenu(expanded = expanded, onDismissRequest = close) {
        own.forEach { (text, run) -> DropdownMenuItem(text = { Text(text) }, onClick = { close(); run() }) }
        HorizontalDivider()
        placing.forEach { (text, run) -> DropdownMenuItem(text = { Text(text) }, onClick = { close(); run() }) }
    }
}

/** Long-press on the wallpaper. */
@Composable
private fun HomeMenu(ui: LauncherUi, actions: LauncherActions) {
    DropdownMenu(expanded = ui.homeMenu, onDismissRequest = { ui.homeMenu = false }) {
        listOf<Pair<String, () -> Unit>>(
            "Wallpaper" to actions::pickWallpaper,
            "Default home app" to actions::homeSettings,
            "Jarvis address…" to actions::changeAddress,
            "Check for updates" to actions::checkForUpdate,
        ).forEach { (text, run) ->
            DropdownMenuItem(text = { Text(text) }, onClick = { ui.homeMenu = false; run() })
        }
        HorizontalDivider()
        DropdownMenuItem(text = { Text("Jarvis Launcher ${BuildConfig.VERSION_NAME}", fontSize = 12.sp) }, onClick = { ui.homeMenu = false }, enabled = false)
    }
}

/** The icon under the finger while dragging. */
@Composable
fun DragLayer(model: HomeModel, ui: LauncherUi) {
    val key = ui.drag.key ?: return
    val entry = model.entry(key) ?: return
    val half = with(LocalDensity.current) { 30.dp.toPx() }
    Box(Modifier.offset { IntOffset((ui.drag.pos.x - half).roundToInt(), (ui.drag.pos.y - half).roundToInt()) }) {
        EntryIcon(entry, 60.dp, model::icon)
    }
}
