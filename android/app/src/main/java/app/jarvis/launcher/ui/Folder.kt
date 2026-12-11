package app.jarvis.launcher.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.jarvis.launcher.FolderEntry
import app.jarvis.launcher.HomeModel

/** Columns of an open folder. */
private const val COLUMNS = 4

/**
 * A folder, open over the home screen: its name (a tap renames it) and its
 * icons, which open, long-press and drag like anywhere else. Dragged out, an
 * icon lands on the home screen; the folder hides meanwhile (still composed,
 * like the drawer: the drag is its gesture) and closes on the drop. A tap
 * beside it, back or home closes it.
 */
@Composable
fun FolderView(model: HomeModel, ui: LauncherUi, actions: LauncherActions) {
    val key = ui.openFolder ?: return
    val folder = model.entry(key) as? FolderEntry
    if (folder == null) {
        // Gone meanwhile (its last-but-one app removed): nothing to show.
        LaunchedEffect(key) { ui.openFolder = null }
        return
    }
    Box(
        Modifier
            .fillMaxSize()
            .takesTouches()
            .alpha(if (ui.drag.active) 0f else 1f)
            .background(Color.Black.copy(alpha = 0.35f))
            .pointerInput(Unit) { detectTapGestures { ui.openFolder = null } },
        contentAlignment = Alignment.Center,
    ) {
        Column(
            Modifier
                .padding(horizontal = 20.dp)
                .fillMaxWidth()
                .clip(RoundedCornerShape(28.dp))
                .background(Color(0xFF141210).copy(alpha = 0.94f))
                // A tap on the panel itself doesn't close it.
                .pointerInput(Unit) { detectTapGestures { } }
                .padding(vertical = 16.dp, horizontal = 8.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Text(
                folder.name,
                color = Color.White,
                fontSize = 18.sp,
                fontWeight = FontWeight.SemiBold,
                modifier = Modifier.clip(RoundedCornerShape(12.dp)).clickable { ui.renaming = key }.padding(horizontal = 12.dp, vertical = 6.dp),
            )
            folder.items.chunked(COLUMNS).forEach { row ->
                Row(Modifier.fillMaxWidth().padding(top = 8.dp)) {
                    row.forEach { e ->
                        Box(Modifier.weight(1f), contentAlignment = Alignment.Center) {
                            Cell(e, Where.Folder, model, ui, actions) { LabeledIcon(e, model::icon) }
                        }
                    }
                    repeat(COLUMNS - row.size) { Box(Modifier.weight(1f)) }
                }
            }
        }
    }
}

/** "Rename…": the folder's name, in a dialog. Empty: it shows as "Folder". */
@Composable
fun RenameFolder(model: HomeModel, ui: LauncherUi) {
    val key = ui.renaming ?: return
    val folder = model.layout.folders[key] ?: run {
        LaunchedEffect(key) { ui.renaming = null }
        return
    }
    var name by remember(key) { mutableStateOf(folder.name) }
    fun save() {
        model.editLayout { it.rename(key, name) }
        ui.renaming = null
    }
    AlertDialog(
        onDismissRequest = { ui.renaming = null },
        title = { Text("Folder name") },
        text = {
            OutlinedTextField(
                value = name,
                onValueChange = { name = it },
                singleLine = true,
                placeholder = { Text("Folder") },
                keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences, imeAction = ImeAction.Done),
                keyboardActions = KeyboardActions(onDone = { save() }),
            )
        },
        confirmButton = { TextButton(onClick = ::save) { Text("Save") } },
        dismissButton = { TextButton(onClick = { ui.renaming = null }) { Text("Cancel") } },
    )
}
