/**
 * A link that leaves the installed Jarvis for the browser itself.
 *
 * In the installed app on Android, a link to another origin (an app, once
 * VITE_APPS_ORIGIN gives apps a host of their own) opens in a Custom Tab over
 * Jarvis, not in Chrome. An intent URL hands it to Chrome as an ordinary tab,
 * where its menu can add it to the home screen. Anywhere else — a browser tab,
 * desktop, iOS — the plain URL with target=_blank already does that.
 *
 * Same-origin links are left alone: Android routes them straight back into the
 * installed Jarvis, which claims the whole origin, so there is nothing to win.
 */
export function outsideHref(url: string): string {
  const u = new URL(url, window.location.origin)
  if (u.origin === window.location.origin) return u.href
  if (!/Android/i.test(navigator.userAgent)) return u.href
  if (!window.matchMedia('(display-mode: standalone)').matches) return u.href
  const scheme = u.protocol.replace(':', '')
  return `intent://${u.host}${u.pathname}${u.search}${u.hash}#Intent;scheme=${scheme};package=com.android.chrome;S.browser_fallback_url=${encodeURIComponent(u.href)};end`
}
