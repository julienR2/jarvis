package app.jarvis.launcher

import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import app.jarvis.launcher.ui.JarvisTheme
import app.jarvis.launcher.ui.SetupScreen

/** Stage A: the address, and a way into Jarvis. The home screen comes next. */
class LauncherActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        val store = Store(this)
        var instance by mutableStateOf(store.instance)
        var editing by mutableStateOf(false)
        setContent {
            JarvisTheme {
                if (instance == null || editing) {
                    SetupScreen(instance, onDone = { store.instance = it; instance = it; editing = false }, onCancel = if (instance != null) ({ editing = false }) else null)
                } else {
                    Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
                        Column(Modifier.fillMaxSize().padding(32.dp), verticalArrangement = Arrangement.Center, horizontalAlignment = Alignment.CenterHorizontally) {
                            Text("Jarvis Launcher", style = MaterialTheme.typography.headlineSmall)
                            Spacer(Modifier.height(8.dp))
                            Text(instance!!, style = MaterialTheme.typography.bodySmall)
                            Spacer(Modifier.height(24.dp))
                            Button(onClick = { startActivity(Intent(this@LauncherActivity, JarvisActivity::class.java)) }) { Text("Open Jarvis") }
                            TextButton(onClick = { editing = true }) { Text("Change address") }
                        }
                    }
                }
            }
        }
    }
}
