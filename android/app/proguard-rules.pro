# Nothing is called by reflection from the web page (no @JavascriptInterface);
# the default optimize rules are enough. Kept for StatusBarManager, looked up
# by name to pull the notification shade down.
-dontwarn android.app.StatusBarManager
