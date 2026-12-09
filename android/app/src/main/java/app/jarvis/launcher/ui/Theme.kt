package app.jarvis.launcher.ui

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color

/** Jarvis's own palette (frontend/src/index.css), light and dark as the system is. */
object JarvisColors {
    val bgLight = Color(0xFFFAF9F7)
    val bgDark = Color(0xFF1A1816)
    val surfaceLight = Color(0xFFFFFFFF)
    val surfaceDark = Color(0xFF262420)
    val accentLight = Color(0xFFC4704B)
    val accentDark = Color(0xFFD4845E)
    val danger = Color(0xFFD94444)
    val warning = Color(0xFFC98A1B)
}

@Composable
fun JarvisTheme(content: @Composable () -> Unit) {
    val dark = isSystemInDarkTheme()
    val scheme = if (dark) {
        darkColorScheme(
            primary = JarvisColors.accentDark,
            background = JarvisColors.bgDark,
            surface = JarvisColors.surfaceDark,
            onBackground = Color(0xFFE8E5E0),
            onSurface = Color(0xFFE8E5E0),
            error = Color(0xFFE05252),
        )
    } else {
        lightColorScheme(
            primary = JarvisColors.accentLight,
            background = JarvisColors.bgLight,
            surface = JarvisColors.surfaceLight,
            onBackground = Color(0xFF1A1816),
            onSurface = Color(0xFF1A1816),
            error = JarvisColors.danger,
        )
    }
    MaterialTheme(colorScheme = scheme, content = content)
}
