package app.jarvis.launcher.ui

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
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
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.jarvis.launcher.Composer
import app.jarvis.launcher.R
import kotlinx.coroutines.delay

/**
 * "Ask Jarvis…" on the home screen: a new chat's composer, native, with
 * Jarvis's own behaviour — 📎 attaches, 🎙 records (✕ cancel · ✎ edit first ·
 * ➤ send), ➤ sends and opens the new chat. ✳ opens the full Jarvis on Today.
 */
@Composable
fun Bar(composer: Composer, ui: LauncherUi, actions: LauncherActions) {
    val focus = remember { FocusRequester() }
    val keyboard = LocalSoftwareKeyboardController.current
    val focusManager = LocalFocusManager.current
    val ink = MaterialTheme.colorScheme.onSurface
    LaunchedEffect(ui.focusBar) {
        if (ui.focusBar > 0) {
            // After the drawer has closed and let go of its own keyboard.
            delay(300)
            focus.requestFocus()
            keyboard?.show()
        }
    }
    // Home pressed, or Jarvis opened: the field lets go, the keyboard goes down.
    LaunchedEffect(ui.jarvisOpen, ui.drawerOpen, ui.blurBar) {
        if (ui.jarvisOpen || ui.drawerOpen || ui.blurBar > 0) focusManager.clearFocus()
    }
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
        Row(
            Modifier
                .fillMaxWidth()
                .heightIn(min = 52.dp)
                // Above the tiles (they cast a 2dp shadow) when the keyboard lifts the bar over the grid.
                .shadow(6.dp, RoundedCornerShape(26.dp))
                .clip(RoundedCornerShape(26.dp))
                .background(MaterialTheme.colorScheme.surface)
                .padding(horizontal = 6.dp, vertical = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Box(
                Modifier.size(40.dp).clip(CircleShape).clickable { actions.openJarvis() }.semantics { contentDescription = "Open Jarvis" },
                contentAlignment = Alignment.Center,
            ) {
                Image(painterResource(R.drawable.jarvis_art), contentDescription = null, modifier = Modifier.size(34.dp).clip(CircleShape))
            }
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
                        if (composer.text.isEmpty()) Text("Ask Jarvis…", color = ink.copy(alpha = 0.55f), fontSize = 15.sp)
                        BasicTextField(
                            value = composer.text,
                            onValueChange = composer::edit,
                            enabled = !composer.sending,
                            maxLines = 5,
                            textStyle = TextStyle(color = ink, fontSize = 15.sp),
                            cursorBrush = SolidColor(MaterialTheme.colorScheme.primary),
                            modifier = Modifier.fillMaxWidth().focusRequester(focus).semantics { contentDescription = "Ask Jarvis" },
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
