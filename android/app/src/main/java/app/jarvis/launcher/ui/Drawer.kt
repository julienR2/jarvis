package app.jarvis.launcher.ui

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.lazy.grid.rememberLazyGridState
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Text
import androidx.compose.material3.TextField
import androidx.compose.material3.TextFieldDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.jarvis.launcher.Entry
import app.jarvis.launcher.HomeModel
import app.jarvis.launcher.JarvisEntry
import app.jarvis.launcher.PhoneEntry
import app.jarvis.launcher.core.JarvisChat
import app.jarvis.launcher.core.Search

/** The drawer keeps 4 columns, for its long names; the home grid has [app.jarvis.launcher.core.HomeLayout.COLUMNS]. */
private const val COLUMNS = 4

/** Chats shown at most for a search: past that, typing more finds it. */
private const val MAX_CHATS = 8

/**
 * Swipe up: every phone app and every Jarvis app, listed by themselves, and
 * one search over both and over Jarvis's other chats (by title, under the
 * apps). Enter opens the first match — or, when nothing matches, asks
 * Jarvis (the composer opens with what was typed).
 */
@Composable
fun Drawer(model: HomeModel, ui: LauncherUi, actions: LauncherActions) {
    AnimatedVisibility(
        visible = ui.drawerOpen,
        enter = slideInVertically { it / 3 } + fadeIn(),
        exit = slideOutVertically { it / 3 } + fadeOut(),
    ) {
        var query by rememberSaveable { mutableStateOf("") }
        val keyboard = LocalSoftwareKeyboardController.current
        val jarvis = Search.filter(query, model.jarvisApps.map(::JarvisEntry)) { it.name }
        val phone = Search.filter(query, model.phoneApps.map(::PhoneEntry)) { it.name }
        // Only once something is typed, under the apps: the best matches, the most recent first.
        val chats = Search.ranked(query, model.jarvisChats) { it.name }.take(MAX_CHATS)
        val close = with(LocalDensity.current) { 64.dp.toPx() }
        val grid = rememberLazyGridState()
        fun submit() {
            val first: Entry? = jarvis.firstOrNull() ?: phone.firstOrNull()
            keyboard?.hide()
            if (query.isBlank()) return
            when {
                first != null -> actions.open(first)
                chats.isNotEmpty() -> actions.openChat(chats.first())
                else -> actions.ask(query.trim())
            }
        }
        Column(
            Modifier
                .fillMaxSize()
                .takesTouches()
                // A swipe down that starts with the list at its top closes the
                // drawer, from anywhere in it; scrolled, the swipe scrolls up
                // first, and the next one closes. Watched, not consumed.
                .pointerInput(Unit) {
                    awaitEachGesture {
                        val down = awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
                        val atTop = grid.firstVisibleItemIndex == 0 && grid.firstVisibleItemScrollOffset == 0
                        while (true) {
                            val e = awaitPointerEvent(PointerEventPass.Initial)
                            val c = e.changes.firstOrNull { it.id == down.id } ?: break
                            if (!c.pressed) break
                            val d = c.position - down.position
                            if (atTop && !ui.drag.active && d.y > close && d.y > 2 * kotlin.math.abs(d.x)) {
                                ui.drawerOpen = false
                                break
                            }
                        }
                    }
                }
                // Hidden, not gone, while an icon is dragged out of it to the home screen.
                .alpha(if (ui.drag.active) 0f else 1f)
                // Opaque: the search field sits right over the home screen's bar and dock.
                .background(Color(0xFF141210))
                .statusBarsPadding()
                .navigationBarsPadding()
                .imePadding(),
        ) {
            LazyVerticalGrid(
                columns = GridCells.Fixed(COLUMNS),
                state = grid,
                modifier = Modifier.weight(1f).fillMaxWidth(),
            ) {
                if (jarvis.isNotEmpty()) {
                    item(span = { GridItemSpan(maxLineSpan) }) { Header("Jarvis") }
                    items(jarvis, key = { it.key }) { e ->
                        Box(contentAlignment = Alignment.Center) { Cell(e, Where.Drawer, model, ui, actions) { LabeledIcon(e, model::icon) } }
                    }
                }
                if (phone.isNotEmpty()) {
                    item(span = { GridItemSpan(maxLineSpan) }) { Header("Apps") }
                    items(phone, key = { it.key }) { e ->
                        Box(contentAlignment = Alignment.Center) { Cell(e, Where.Drawer, model, ui, actions) { LabeledIcon(e, model::icon) } }
                    }
                }
                if (chats.isNotEmpty()) {
                    item(span = { GridItemSpan(maxLineSpan) }) { Header("Chats") }
                    items(chats, key = { "chat:" + it.id }, span = { GridItemSpan(maxLineSpan) }) { c ->
                        ChatRow(c) { actions.openChat(c) }
                    }
                }
                if (query.isNotBlank()) {
                    item(span = { GridItemSpan(maxLineSpan) }) {
                        Text(
                            "Ask Jarvis: “${query.trim()}”  ↵",
                            color = Color.White,
                            fontSize = 15.sp,
                            modifier = Modifier
                                .padding(16.dp)
                                .clip(RoundedCornerShape(14.dp))
                                .background(Color.White.copy(alpha = 0.1f))
                                .clickable { actions.ask(query.trim()) }
                                .padding(horizontal = 16.dp, vertical = 14.dp)
                                .fillMaxWidth(),
                        )
                    }
                }
            }
            // At the bottom, in the thumb's reach; it rides above the keyboard (imePadding).
            TextField(
                value = query,
                onValueChange = { query = it },
                singleLine = true,
                placeholder = { Text("Search apps and Jarvis") },
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                keyboardActions = KeyboardActions(onSearch = { submit() }),
                shape = RoundedCornerShape(26.dp),
                colors = TextFieldDefaults.colors(
                    focusedContainerColor = Color.White.copy(alpha = 0.14f),
                    unfocusedContainerColor = Color.White.copy(alpha = 0.1f),
                    focusedTextColor = Color.White,
                    unfocusedTextColor = Color.White,
                    focusedPlaceholderColor = Color.White.copy(alpha = 0.6f),
                    unfocusedPlaceholderColor = Color.White.copy(alpha = 0.6f),
                    focusedIndicatorColor = Color.Transparent,
                    unfocusedIndicatorColor = Color.Transparent,
                    cursorColor = Color.White,
                ),
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 16.dp, vertical = 12.dp),
            )
        }
    }
}

@Composable
private fun ChatRow(chat: JarvisChat, onClick: () -> Unit) {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick)
            .padding(horizontal = 20.dp, vertical = 10.dp),
    ) {
        Text(chat.emoji ?: "💬", fontSize = 20.sp, modifier = Modifier.width(32.dp))
        Text(chat.name, color = Color.White, fontSize = 15.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}

@Composable
private fun Header(text: String) {
    Text(
        text.uppercase(),
        color = Color.White.copy(alpha = 0.6f),
        fontSize = 11.sp,
        fontWeight = FontWeight.SemiBold,
        letterSpacing = 1.sp,
        modifier = Modifier.padding(start = 20.dp, top = 14.dp, bottom = 4.dp),
    )
}
