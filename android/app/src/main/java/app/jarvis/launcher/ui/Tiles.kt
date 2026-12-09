package app.jarvis.launcher.ui

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.produceState
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.Shadow
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.jarvis.launcher.Entry
import app.jarvis.launcher.JarvisEntry
import app.jarvis.launcher.PhoneApp
import app.jarvis.launcher.PhoneEntry
import app.jarvis.launcher.R
import app.jarvis.launcher.core.JarvisApp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/** Labels over the wallpaper: white with a soft shadow, as launchers draw them. */
val onWallpaper = TextStyle(
    color = Color.White,
    fontSize = 12.sp,
    shadow = Shadow(Color.Black.copy(alpha = 0.6f), blurRadius = 6f),
    textAlign = TextAlign.Center,
)

@Composable
fun EntryIcon(entry: Entry, size: Dp, iconOf: (PhoneApp) -> ImageBitmap?) {
    when (entry) {
        is PhoneEntry -> PhoneIcon(entry.app, size, iconOf)
        is JarvisEntry -> JarvisIcon(entry.app, size)
    }
}

@Composable
fun PhoneIcon(app: PhoneApp, size: Dp, iconOf: (PhoneApp) -> ImageBitmap?) {
    val bmp by produceState<ImageBitmap?>(null, app.key) {
        value = withContext(Dispatchers.IO) { runCatching { iconOf(app) }.getOrNull() }
    }
    Box(Modifier.size(size)) {
        bmp?.let { Image(it, contentDescription = null, modifier = Modifier.size(size)) }
    }
}

/**
 * A Jarvis app: its chat's emoji on a plain tile, Jarvis's own mark small in a
 * corner (an asterisk: app*, a Jarvis kind of app), and the red badge with
 * unread replies — or, with none, the amber count its app set.
 */
@Composable
fun JarvisIcon(app: JarvisApp, size: Dp) {
    val dark = isSystemInDarkTheme()
    val tile = if (dark) Color(0xFF2B2824) else Color(0xFFF6F4E8)
    val accent = if (dark) JarvisColors.accentDark else JarvisColors.accentLight
    Box(Modifier.size(size)) {
        Box(
            Modifier.size(size).shadow(2.dp, RoundedCornerShape(size * 0.28f)).clip(RoundedCornerShape(size * 0.28f)).background(tile),
            contentAlignment = Alignment.Center,
        ) {
            Text(
                app.emoji ?: app.name.take(1).uppercase(),
                fontSize = (size.value * 0.5f).sp,
                color = if (app.emoji == null) accent else Color.Unspecified,
            )
        }
        Box(
            Modifier.align(Alignment.BottomEnd).offset(x = 3.dp, y = 3.dp).size(size * 0.36f).clip(CircleShape).background(tile).padding(size * 0.05f),
        ) {
            Image(
                painterResource(R.drawable.jarvis_mark),
                contentDescription = "Jarvis app",
                colorFilter = ColorFilter.tint(accent),
            )
        }
        Badge(app, Modifier.align(Alignment.TopEnd).offset(x = 6.dp, y = (-6).dp))
    }
}

@Composable
private fun Badge(app: JarvisApp, modifier: Modifier) {
    val (count, color) = when {
        app.unread > 0 -> app.unread to JarvisColors.danger
        app.appBadge > 0 -> app.appBadge to JarvisColors.warning
        else -> return
    }
    Box(
        modifier.widthIn(min = 20.dp).height(20.dp).clip(CircleShape).background(color).padding(horizontal = 5.dp),
        contentAlignment = Alignment.Center,
    ) {
        Text(if (count > 99) "99+" else count.toString(), color = Color.White, fontSize = 11.sp, lineHeight = 11.sp)
    }
}

/** An icon with its name under it, as on the grid and in the drawer. */
@Composable
fun LabeledIcon(entry: Entry, iconOf: (PhoneApp) -> ImageBitmap?, labelStyle: TextStyle = onWallpaper, size: Dp = 54.dp) {
    Column(horizontalAlignment = Alignment.CenterHorizontally, modifier = Modifier.padding(vertical = 6.dp)) {
        EntryIcon(entry, size, iconOf)
        Spacer(Modifier.height(6.dp))
        Text(
            entry.name,
            style = labelStyle,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.widthIn(max = 84.dp),
        )
    }
}
