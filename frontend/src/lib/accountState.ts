/** Where this account's apps are served (lib/account). */
export const APPS_ORIGIN_KEY = 'jarvis-apps-origin'

/**
 * What this browser keeps about the signed-in account, as opposed to about the
 * device. Chats' drafts, open tabs and layouts are keyed by ids that only mean
 * something to one account, so they go when the account does: on logout, and
 * when someone else signs in on the same browser.
 *
 * Device preferences stay: the theme (`jarvis-theme`), how much of a turn the
 * chat shows (`jarvis-chat-detail`), the sidebar's and app pane's widths
 * (`sidebar-width`, `app-pane-pct`) and the app storage handover's ledger
 * (`app-storage-handed*`).
 *
 * No imports: api.ts uses this, and everything else imports api.ts.
 */
const ACCOUNT_KEYS = [
  APPS_ORIGIN_KEY,
  'composer-drafts',
  'pane-views',
  'thread-tabs',
  'tab-areas',
  'sidebar-sections-collapsed',
  'sidebar-threads-open',
]
const ACCOUNT_PREFIXES = ['review-edit:']

/** Who last signed in here. A device key: it is what the next sign-in is compared to. */
export const LAST_EMAIL_KEY = 'jarvis-last-email'

const normalise = (email: string) => email.trim().toLowerCase()

/** Signs out of this browser: the session and everything kept about the account. */
export function clearAccountState(): void {
  try {
    localStorage.removeItem('token')
    for (const key of ACCOUNT_KEYS) localStorage.removeItem(key)
    const prefixed: string[] = []
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)
      if (key !== null && ACCOUNT_PREFIXES.some((p) => key.startsWith(p))) prefixed.push(key)
    }
    for (const key of prefixed) localStorage.removeItem(key)
  } catch { /* site data blocked */ }
}

/** Notes whose state this browser holds, for a session that began before the note existed. */
export function rememberAccount(email: string): void {
  try {
    localStorage.setItem(LAST_EMAIL_KEY, normalise(email))
  } catch { /* site data blocked */ }
}

/**
 * Stores a fresh session. When it is someone other than the last person signed
 * in here, what the browser kept for that person goes first — and this returns
 * true: stores already loaded in memory still hold it, so the caller should
 * continue with a full page load rather than a client-side navigation. The
 * same person signing back in after an expired session keeps their drafts.
 */
export function startSession(token: string, email: string): boolean {
  let switched = false
  try {
    const last = localStorage.getItem(LAST_EMAIL_KEY)
    if (last !== null && last !== normalise(email)) {
      clearAccountState()
      switched = true
    }
  } catch { /* site data blocked */ }
  rememberAccount(email)
  localStorage.setItem('token', token)
  return switched
}
