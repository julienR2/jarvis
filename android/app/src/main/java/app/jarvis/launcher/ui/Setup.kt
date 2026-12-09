package app.jarvis.launcher.ui

import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import app.jarvis.launcher.R
import app.jarvis.launcher.core.Urls
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.net.HttpURLConnection
import java.net.URL

/** Is there a Jarvis at [instance]? Its web manifest says so. */
private suspend fun looksLikeJarvis(instance: String): String? = withContext(Dispatchers.IO) {
    try {
        val c = URL(Urls.api(instance, "manifest.webmanifest")).openConnection() as HttpURLConnection
        c.connectTimeout = 5000
        c.readTimeout = 5000
        try {
            if (c.responseCode != 200) return@withContext "That address answers, but not as Jarvis (HTTP ${c.responseCode})."
            val body = c.inputStream.bufferedReader().use { it.readText() }
            if (!body.contains("\"Jarvis\"")) "That address answers, but not as Jarvis." else null
        } finally {
            c.disconnect()
        }
    } catch (e: Exception) {
        "Couldn't reach it (${e.message ?: e.javaClass.simpleName})."
    }
}

/** First run (and "Jarvis address…"): which instance this phone talks to. */
@Composable
fun SetupScreen(initial: String?, onDone: (String) -> Unit, onCancel: (() -> Unit)? = null) {
    var text by remember { mutableStateOf(initial ?: "") }
    var error by remember { mutableStateOf<String?>(null) }
    var checking by remember { mutableStateOf(false) }
    var unverified by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()

    fun submit() {
        val url = Urls.normalizeInstance(text)
        if (url == null) {
            error = "That doesn't look like an address."
            return
        }
        checking = true
        error = null
        scope.launch {
            val problem = looksLikeJarvis(url)
            checking = false
            if (problem == null) onDone(url) else {
                error = problem
                unverified = url
            }
        }
    }

    Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
        Column(
            Modifier.fillMaxSize().safeDrawingPadding().padding(28.dp),
            verticalArrangement = Arrangement.Center,
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Image(
                painterResource(R.drawable.jarvis_art),
                contentDescription = null,
                modifier = Modifier.size(88.dp).clip(RoundedCornerShape(22.dp)),
            )
            Spacer(Modifier.height(20.dp))
            Text("Your Jarvis", style = MaterialTheme.typography.headlineSmall)
            Spacer(Modifier.height(8.dp))
            Text(
                "The address you open Jarvis at, e.g. jarvis.example.com",
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onBackground.copy(alpha = 0.7f),
            )
            Spacer(Modifier.height(20.dp))
            OutlinedTextField(
                value = text,
                onValueChange = { text = it; error = null; unverified = null },
                singleLine = true,
                placeholder = { Text("https://…") },
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri, imeAction = ImeAction.Go, autoCorrectEnabled = false),
                keyboardActions = KeyboardActions(onGo = { submit() }),
                isError = error != null,
                modifier = Modifier.fillMaxWidth(),
            )
            error?.let {
                Spacer(Modifier.height(8.dp))
                Text(it, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
            }
            Spacer(Modifier.height(20.dp))
            Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                if (onCancel != null) TextButton(onClick = onCancel) { Text("Cancel") }
                unverified?.let { url -> TextButton(onClick = { onDone(url) }) { Text("Use it anyway") } }
                Button(onClick = { submit() }, enabled = !checking && text.isNotBlank()) {
                    Text(if (checking) "Checking…" else "Continue")
                }
            }
        }
    }
}
