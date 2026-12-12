package app.jarvis.launcher

import android.app.Activity
import android.content.pm.LauncherApps
import android.os.Bundle
import app.jarvis.launcher.core.ItemKey

/**
 * An app asks to pin a shortcut to the home screen (a browser's "Add to Home
 * screen", a contact, a map place…): Android sends the request to the default
 * home app. Accepted without a dialog of ours (the app already asked), and put
 * on the home screen when it next shows, in the first free cell of its page.
 */
class PinShortcutActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        try {
            val request = getSystemService(LauncherApps::class.java).getPinItemRequest(intent)
            val s = request?.shortcutInfo
            if (request != null && request.requestType == LauncherApps.PinItemRequest.REQUEST_TYPE_SHORTCUT && request.isValid && s != null) {
                if (request.accept()) Store(this).addPinned(ItemKey.shortcut(s.`package`, s.id))
            }
        } catch (_: Exception) {
        }
        finish()
    }
}
