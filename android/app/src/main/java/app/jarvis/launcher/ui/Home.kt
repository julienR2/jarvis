package app.jarvis.launcher.ui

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
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.boundsInRoot
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.layout.positionInRoot
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.zIndex
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import app.jarvis.launcher.Aimed
import app.jarvis.launcher.BuildConfig
import app.jarvis.launcher.core.Aiming
import app.jarvis.launcher.Composer
import app.jarvis.launcher.Entry
import app.jarvis.launcher.FolderEntry
import app.jarvis.launcher.HomeModel
import app.jarvis.launcher.JarvisEntry
import app.jarvis.launcher.PhoneEntry
import app.jarvis.launcher.core.HomeLayout
import app.jarvis.launcher.core.Spot
import kotlinx.coroutines.delay
import kotlin.math.roundToInt

/**
 * Direction A: pages of icons, the Jarvis bar above the dock. [panel]: the
 * sheet (docs/launcher.md, *The sheet*), drawn over the home screen and under
 * the bar, which stays the composer while it is open.
 */
@Composable
fun HomeScreen(model: HomeModel, composer: Composer, ui: LauncherUi, actions: LauncherActions, panel: @Composable () -> Unit = {}) {
    val density = LocalDensity.current
    val swipe = with(density) { 56.dp.toPx() }
    var dy by remember { mutableStateOf(0f) }
    // The bar and its strip's height: the pages leave it free, the bar itself is drawn on top of everything.
    var barArea by remember { mutableStateOf(0) }
    Box(Modifier.fillMaxSize()) {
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
            GroupTimer(model, ui)
            Box(Modifier.weight(1f).fillMaxWidth()) {
                Pages(model, ui, actions)
                Box(Modifier.align(Alignment.TopEnd).padding(end = 24.dp)) { HomeMenu(model, ui, actions) }
            }
            Spacer(Modifier.height(with(density) { barArea.toDp() }))
            Spacer(Modifier.height(12.dp))
            Dock(model, ui, actions)
            Spacer(Modifier.height(8.dp))
        }

        panel()

        // The bar rides above the keyboard; the pages and the dock stay where
        // they are, under it, rather than squeezing to make room.
        val ime = WindowInsets.ime.getBottom(density)
        val nav = WindowInsets.navigationBars.getBottom(density)
        val below = with(density) { (12 + 72 + 8).dp.roundToPx() } + nav
        // With the keyboard up, a gap between the two rather than the bar sitting on it.
        val gap = with(density) { 12.dp.roundToPx() }
        val lift = if (ime > 0) (ime + gap - below).coerceAtLeast(0) else 0
        Column(
            Modifier
                .align(Alignment.BottomCenter)
                .padding(bottom = with(density) { below.toDp() })
                .offset { IntOffset(0, -lift) }
                .onSizeChanged { barArea = it.height },
        ) {
            // The sheet put down: its strip, above the bar it is aimed with (docs/launcher.md, *The sheet*).
            val aim = Aimed.aim
            AnimatedVisibility(visible = aim != null && !ui.sheetShown, enter = fadeIn(), exit = shrinkVertically() + fadeOut()) {
                // Held while it goes, so it leaves drawn as it was.
                val shown = remember { mutableStateOf(aim) }
                if (aim != null) shown.value = aim
                shown.value?.let { a ->
                    Box(Modifier.padding(bottom = GAP_DP.dp)) {
                        Strip(a, Aimed.last, Aiming.unread(Aimed.refs, a), onOpen = actions::openSheet, onClose = { actions.aim(null) })
                    }
                }
            }
            Box(Modifier.onGloballyPositioned { ui.barTop = it.positionInRoot().y }) {
                Bar(composer, actions, focus = ui.focusBar, blur = ui.jarvisOpen || ui.drawerOpen, blurs = ui.blurBar)
            }
        }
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

/** The home pages, side by side; each a grid of cells where icons stay where they're put. */
@Composable
private fun Pages(model: HomeModel, ui: LauncherUi, actions: LauncherActions) {
    val count by rememberUpdatedState(model.layout.pages.size)
    val pager = rememberPagerState(initialPage = ui.page.coerceIn(0, count - 1)) { count }
    LaunchedEffect(pager) { snapshotFlow { pager.currentPage }.collect { ui.page = it } }
    LaunchedEffect(ui.goToPage) {
        ui.goToPage?.let {
            pager.animateScrollToPage(it.coerceIn(0, count - 1))
            ui.goToPage = null
        }
    }
    // Held at a side of the screen while dragging: the page next to it.
    val edge = with(LocalDensity.current) { 28.dp.toPx() }
    val width = with(LocalDensity.current) { LocalConfiguration.current.screenWidthDp.dp.toPx() }
    LaunchedEffect(ui.drag.active) {
        while (ui.drag.active) {
            delay(500)
            val x = ui.drag.pos.x
            val to = when {
                x < edge && pager.currentPage > 0 -> pager.currentPage - 1
                x > width - edge && pager.currentPage < count - 1 -> pager.currentPage + 1
                else -> null
            }
            if (to != null) {
                pager.animateScrollToPage(to)
                delay(300)
            }
        }
    }
    Column(Modifier.fillMaxSize(), horizontalAlignment = Alignment.CenterHorizontally) {
        Box(Modifier.weight(1f).fillMaxWidth()) {
            // Every page stays composed: an icon dragged to the next page is still
            // held by the gesture that started on its own page.
            HorizontalPager(pager, Modifier.fillMaxSize(), key = { it }, beyondViewportPageCount = count, userScrollEnabled = !ui.drag.active) { p ->
                PageGrid(p, p == pager.currentPage, model, ui, actions)
            }
            val nothing = model.layout.gridItems.none { model.entry(it) != null } && count == 1
            if (nothing) {
                Text(
                    "Swipe up for all your apps.\nLong-press one to add it here.",
                    style = onWallpaper.copy(fontSize = 14.sp),
                    modifier = Modifier.fillMaxWidth().padding(top = 120.dp),
                )
            }
        }
        // The page dots, on their own row: as far from the last row of icons
        // (its 8dp padding + 4) as from the bar.
        if (count > 1) {
            Row(Modifier.padding(top = 4.dp, bottom = 12.dp), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                repeat(count) { i ->
                    Box(Modifier.size(6.dp).clip(CircleShape).background(Color.White.copy(alpha = if (i == pager.currentPage) 0.9f else 0.4f)))
                }
            }
        }
    }
}

@Composable
private fun PageGrid(page: Int, shown: Boolean, model: HomeModel, ui: LauncherUi, actions: LauncherActions) {
    val cells = model.layout.pages.getOrNull(page) ?: return
    val target = if (ui.drag.active && shown) ui.drag.target(page) else null
    Column(Modifier.fillMaxSize().padding(horizontal = 12.dp, vertical = 8.dp)) {
        (0 until HomeLayout.ROWS).forEach { r ->
            Row(Modifier.fillMaxWidth().weight(1f)) {
                (0 until HomeLayout.COLUMNS).forEach { c ->
                    val i = r * HomeLayout.COLUMNS + c
                    Box(
                        Modifier
                            .weight(1f)
                            .fillMaxSize()
                            .onGloballyPositioned { if (shown) ui.drag.cells[i] = it.boundsInRoot().toBounds() }
                            .then(if (target == Spot.Cell(page, i)) Modifier.dropHighlight(ui.drag.group) else Modifier),
                        contentAlignment = Alignment.Center,
                    ) {
                        cells[i]?.let(model::entry)?.let { Cell(it, Where.Grid, model, ui, actions) { LabeledIcon(it, model::icon) } }
                    }
                }
            }
        }
    }
}

/** Where the icon would land; [group]: it makes a folder there (a stronger tile with a ring). */
private fun Modifier.dropHighlight(group: Boolean = false) =
    if (group) this.clip(RoundedCornerShape(18.dp)).background(Color.White.copy(alpha = 0.32f)).border(2.dp, Color.White.copy(alpha = 0.85f), RoundedCornerShape(18.dp))
    else this.clip(RoundedCornerShape(18.dp)).background(Color.White.copy(alpha = 0.22f))

/**
 * An icon held still over another one for [GROUP_AFTER_MS]: dropping it there
 * makes a folder (or puts it in the folder there) instead of swapping. Moving
 * to another spot starts the wait again. Its own composable, so the drag's
 * moves don't recompose the whole home screen.
 */
@Composable
private fun GroupTimer(model: HomeModel, ui: LauncherUi) {
    val key = ui.drag.key
    val over = if (key != null) ui.drag.target(ui.page) else null
    val haptic = LocalHapticFeedback.current
    LaunchedEffect(key, over) {
        ui.drag.group = false
        if (key == null || over == null || !model.layout.canGroup(key, over)) return@LaunchedEffect
        delay(GROUP_AFTER_MS)
        ui.drag.group = true
        haptic.performHapticFeedback(HapticFeedbackType.LongPress)
    }
}

private const val GROUP_AFTER_MS = 600L

@Composable
private fun Dock(model: HomeModel, ui: LauncherUi, actions: LauncherActions) {
    val target = if (ui.drag.active) ui.drag.target(ui.page) else null
    Row(Modifier.fillMaxWidth().padding(horizontal = 12.dp).height(72.dp), verticalAlignment = Alignment.CenterVertically) {
        model.layout.dock.forEachIndexed { i, key ->
            Box(
                Modifier
                    .weight(1f)
                    .height(68.dp)
                    .onGloballyPositioned { ui.drag.dockCells[i] = it.boundsInRoot().toBounds() }
                    .then(
                        when {
                            target == Spot.Dock(i) -> Modifier.dropHighlight(ui.drag.group)
                            ui.drag.active && key == null -> Modifier.border(1.dp, Color.White.copy(alpha = 0.35f), RoundedCornerShape(18.dp))
                            else -> Modifier
                        },
                    ),
                contentAlignment = Alignment.Center,
            ) {
                key?.let(model::entry)?.let { Cell(it, Where.Dock, model, ui, actions) { EntryIcon(it, ICON_SIZE, model::icon) } }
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
    // Should the icon go away mid-drag anyway, the drop happens where the finger is.
    DisposableEffect(entry.key) {
        onDispose {
            if (ui.drag.key == entry.key) ui.drag.end(model.layout, ui.page)?.let { next -> model.editLayout { next } }
        }
    }
    Box(
        Modifier
            .alpha(if (dragging) 0.3f else 1f)
            .iconGestures(
                entry.key,
                object : IconGestures {
                    override fun onTap() {
                        val e = current
                        if (e is FolderEntry) ui.openFolder = e.key else actions.open(e)
                    }
                    override fun onLongPress() {
                        haptic.performHapticFeedback(HapticFeedbackType.LongPress)
                        menu = true
                    }
                    override fun onDragStart(at: Offset) {
                        menu = false
                        // From the drawer, it stays composed (just invisible) until the
                        // drop: closing it now would end this very gesture.
                        ui.drag.start(current.key, where, at)
                    }
                    override fun onDrag(at: Offset) {
                        ui.drag.pos = at
                    }
                    override fun onDragEnd() {
                        ui.drag.end(model.layout, ui.page)?.let { next -> model.editLayout { next } }
                        if (where == Where.Drawer) ui.drawerOpen = false
                        if (where == Where.Folder) ui.openFolder = null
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
    if (entry is FolderEntry) {
        DropdownMenu(expanded = expanded, onDismissRequest = close) {
            DropdownMenuItem(text = { Text("Rename…") }, onClick = { close(); ui.renaming = entry.key })
            // Its apps go back on the home screen, where the folder was and after it.
            DropdownMenuItem(text = { Text("Remove folder") }, onClick = { close(); model.editLayout { it.ungroup(entry.key) } })
        }
        return
    }
    val own: List<Pair<String, () -> Unit>> = when (entry) {
        is JarvisEntry -> listOf(
            "Open app" to { actions.openJarvisApp(entry.app, "app") },
            "Open its chat" to { actions.openJarvisApp(entry.app, "chat") },
            "New thread…" to { actions.openJarvisApp(entry.app, "thread") },
            "Copy app link" to { actions.copyAppLink(entry.app) },
        )
        // A pinned shortcut: the app that made it.
        is PhoneEntry -> if (entry.app.shortcutId != null) listOf("App info" to { actions.appInfo(entry) }) else listOf(
            "App info" to { actions.appInfo(entry) },
            "Uninstall" to { actions.uninstall(entry) },
            "Ask Jarvis about it…" to { actions.ask("About the app “${entry.name}”: ") },
        )
        is FolderEntry -> emptyList()
    }
    val placing: List<Pair<String, () -> Unit>> = if (where == Where.Drawer && entry.key !in model.layout) listOf(
        "Add to home" to {
            model.editLayout { it.add(entry.key, ui.page) }
            actions.toast("Added to your home screen")
        },
        "Add to dock" to {
            val next = model.layout.putInDock(entry.key)
            if (next == null) actions.toast("The dock is full: remove one from it first") else model.editLayout { next }
        },
    ) else listOfNotNull(
        if (where == Where.Folder) "Remove from folder" to { model.editLayout { it.takeOut(entry.key, ui.page) } } else null,
        "Remove from home" to { model.editLayout { it.remove(entry.key) } },
    )
    DropdownMenu(expanded = expanded, onDismissRequest = close) {
        own.forEach { (text, run) -> DropdownMenuItem(text = { Text(text) }, onClick = { close(); run() }) }
        HorizontalDivider()
        placing.forEach { (text, run) -> DropdownMenuItem(text = { Text(text) }, onClick = { close(); run() }) }
    }
}

/** Long-press on the wallpaper. */
@Composable
private fun HomeMenu(model: HomeModel, ui: LauncherUi, actions: LauncherActions) {
    DropdownMenu(expanded = ui.homeMenu, onDismissRequest = { ui.homeMenu = false }) {
        val pages = model.layout.pages.size
        buildList<Pair<String, () -> Unit>> {
            add("Add page" to actions::addPage)
            if (pages > 1 || model.layout.pages[0].any { it != null }) add("Delete this page" to actions::deletePage)
            add("Wallpaper" to actions::pickWallpaper)
            add("Default home app" to actions::homeSettings)
            add("Jarvis address…" to actions::changeAddress)
            add("Check for updates" to actions::checkForUpdate)
            add("Report a bug…" to actions::reportBug)
        }.forEach { (text, run) ->
            DropdownMenuItem(text = { Text(text) }, onClick = { ui.homeMenu = false; run() })
        }
        val context = androidx.compose.ui.platform.LocalContext.current
        val recording = app.jarvis.launcher.Launches.isOn(context)
        DropdownMenuItem(
            text = { Text("Record app launches") },
            trailingIcon = { Switch(checked = recording, onCheckedChange = null) },
            onClick = { ui.homeMenu = false; actions.recordLaunches(!recording) },
        )
        HorizontalDivider()
        val health = app.jarvis.launcher.Health.summary(context)
        DropdownMenuItem(
            text = { Text("Jarvis Launcher ${BuildConfig.VERSION_NAME}" + (health?.let { "\n$it" } ?: ""), fontSize = 12.sp) },
            onClick = { ui.homeMenu = false },
            enabled = false,
        )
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
