import { appsOrigin } from './account'
import { APPS_ORIGIN_KEY, LAST_EMAIL_KEY } from './accountState'

/**
 * Apps used to run on the interface's own origin, so what they kept in
 * localStorage (a course's progress, a game's scores, a view's settings) sits
 * in the interface's storage, beside its session. On their own origin
 * (VITE_APPS_ORIGIN, or the account's: lib/account) they start empty. The first
 * time an app opens inside Jarvis on a device, its bridge (backend app-jarvis-bridge.ts) asks for that
 * storage once, and this hands it over: every key that isn't the interface's.
 *
 * Once per app per device, and only until the cutoff below — the handover is a
 * migration, not a way for an app to keep reading the interface's storage.
 * Never the session token, nor the interface's drafts or layout.
 */

// Versioned by the origin handed to: apps moved from jarvis-apps.nowmad.io to
// apps.nowmad.io on 6 December, and those opened in between hand over again.
const HANDED = 'app-storage-handed-2:'
const HANDED_BEFORE = 'app-storage-handed:'
const UNTIL = Date.parse('2027-03-01')

const INTERFACE_KEYS = new Set([
  'token',
  // Always set, so it would start a handover for every app on every device.
  // An app that read it to follow the interface's theme falls back to its own.
  'jarvis-theme',
  'composer-drafts',
  'pane-views',
  'thread-tabs',
  'sidebar-width',
  'sidebar-sections-collapsed',
  'sidebar-threads-open',
  'app-pane-pct',
  'jarvis-chat-detail',
  LAST_EMAIL_KEY,
  APPS_ORIGIN_KEY,
  '__chats__',
  '__webhooks__',
])
const INTERFACE_PREFIXES = ['review-edit:', HANDED, HANDED_BEFORE]

export function isInterfaceKey(key: string): boolean {
  return INTERFACE_KEYS.has(key) || INTERFACE_PREFIXES.some((p) => key.startsWith(p))
}

/**
 * Whether opening this app should start with the handover: only then does the
 * preview ask for it (`handover=1`), so an app with nothing to take over loads
 * once, as it always did.
 */
export function hasLegacyStorage(slug: string): boolean {
  if (!appsOrigin() || !slug || Date.now() > UNTIL) return false
  try {
    if (localStorage.getItem(HANDED + slug)) return false
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)
      if (key !== null && !isInterfaceKey(key)) return true
    }
  } catch { /* site data blocked */ }
  return false
}

/** What the app with this slug used to keep here, or null when there is nothing to hand over. */
export function legacyStorageFor(slug: string): Record<string, string> | null {
  if (!appsOrigin() || !slug || Date.now() > UNTIL) return null
  try {
    if (localStorage.getItem(HANDED + slug)) return null
    localStorage.setItem(HANDED + slug, new Date().toISOString())
    const items: Record<string, string> = {}
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)
      if (key === null || isInterfaceKey(key)) continue
      const value = localStorage.getItem(key)
      if (value !== null) items[key] = value
    }
    return items
  } catch {
    return null // site data blocked: nothing to hand over
  }
}
