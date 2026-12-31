import { test as base, expect, type Page } from '@playwright/test'
import { appendFileSync } from 'fs'

/**
 * Two things every spec gets for free:
 *
 * - a console guard: an uncaught exception or a console.error during the test
 *   fails it, whatever it was asserting. The cheapest regression net there is,
 *   and the one most likely to catch a renderer blowing up on fixture data.
 * - `signIn(page)`: the e2e session, planted before the first script runs.
 */
// Chrome's own "Failed to load resource" lines are judged through the response
// tracker below instead, where the URL and status are known.
const IGNORE_CONSOLE = [
  /favicon/i,
  /React DevTools/i,
  /\[vite\]/,
  /Failed to load resource/,
  // The backend sets COOP; over plain http between containers Chrome discards
  // it and says so. Behind https it is honoured silently.
  /Cross-Origin-Opener-Policy/,
  // signIn's init script, which Playwright runs in every frame: a document in
  // a side tab is framed sandboxed (no scripts), so Chrome refuses it there.
  /Blocked script execution in '[^']*\/(tabs|docs)\/[^']*\/content/,
]

/** The sidebar's New chat: on screen once signed in. */
export const newChatButton = (page: Page) => page.locator('aside').getByRole('button', { name: 'New chat', exact: true })

/** A conversation id no fixture uses — a deep link to a deleted chat. */
export const MISSING_CONVERSATION = '00000000-0000-4000-8000-0000000000ff'

// Responses that are part of a test's own script rather than a defect.
const EXPECTED_RESPONSES: Array<{ status: number; path: RegExp }> = [
  { status: 401, path: /\/api\/auth\/login$/ }, // the wrong-password test
  { status: 403, path: /\/api\/auth\/password$/ }, // a wrong current password
  { status: 400, path: /\/api\/auth\/connection$/ }, // a refused model key
  // The deep-link spec's chat that does not exist: every call about it 404s.
  { status: 404, path: new RegExp(MISSING_CONVERSATION) },
  // The bridge spec's app firing a routine of another chat, which is refused.
  { status: 404, path: /\/api\/conversations\/00000000-0000-4000-8000-000000000016\/run$/ },
]

export const test = base.extend<{ consoleGuard: void }>({
  consoleGuard: [
    async ({ page }, use, testInfo) => {
      const problems: string[] = []
      page.on('pageerror', (e) => problems.push(`uncaught: ${e.message}`))
      page.on('console', (m) => {
        if (m.type() !== 'error') return
        const text = m.text()
        if (IGNORE_CONSOLE.some((re) => re.test(text))) return
        problems.push(`console.error: ${text}`)
      })
      // Any 4xx/5xx the page provoked is a wrong path, a missing asset or a
      // broken call — under a mount prefix, exactly the class of bug to catch.
      page.on('response', (res) => {
        const status = res.status()
        if (status < 400) return
        const path = new URL(res.url()).pathname
        if (EXPECTED_RESPONSES.some((e) => e.status === status && e.path.test(path))) return
        problems.push(`${status} ${res.request().method()} ${path}`)
      })
      // E2E_COUNT=1 writes every API call each test made to results/requests.log.
      // The backend allows 300 requests a minute per client and the whole suite
      // is one client, so when 429s appear this is how to see what to trim.
      const apiCalls: string[] = []
      page.on('request', (r) => { if (/\/api\//.test(r.url())) apiCalls.push(`${r.method()} ${new URL(r.url()).pathname}`) })
      await use()
      if (process.env.E2E_COUNT) appendFileSync(`${process.env.E2E_RESULTS_DIR || 'results'}/requests.log`, `${testInfo.title}\n  ${apiCalls.join('\n  ')}\n`)
      expect(problems, 'no console errors or failed requests during the test').toEqual([])
    },
    { auto: true },
  ],
})

export { expect }

/**
 * The sidebar lists only the latest chats of a category; specs look for any of
 * them. Presses each "n more" as it shows up.
 */
export async function listEveryChat(page: Page): Promise<void> {
  // Dispatched, not clicked: on a phone the sidebar is off screen.
  const more = page.locator('aside').getByRole('button', { name: /^\d+ more$/ })
  await page.addLocatorHandler(more.first(), async () => { await more.evaluateAll((all) => all.forEach((b) => (b as HTMLElement).click())) }, { noWaitAfter: true })
}

/** Plant the e2e session and open the app, every chat listed unless `wholeSidebar` is false. */
export async function signIn(page: Page, { wholeSidebar = true } = {}): Promise<void> {
  const token = process.env.E2E_TOKEN
  if (!token) throw new Error('E2E_TOKEN missing — did globalSetup run?')
  const origin = new URL(process.env.E2E_BASE_URL || 'http://127.0.0.1:5273/').origin
  await page.context().addInitScript(([t, o]) => {
    // Runs in every frame, of every origin: only the interface's is signed in,
    // or an app on its own origin would find a session it never had.
    if (location.origin !== o) return
    // Sandboxed frames refuse storage.
    try {
      if (!localStorage.getItem('token')) localStorage.setItem('token', t)
    } catch { /* a sandboxed frame: nothing to sign in */ }
  }, [token, origin] as const)
  if (wholeSidebar) await listEveryChat(page)
  await page.goto('./')
  await expect(newChatButton(page)).toBeVisible()
}

/**
 * The app beside the chat, once it can take a click. Apps run on an origin of
 * their own, as in prod, and Chromium routes input into a cross-origin frame
 * only once it has the frame's hit-test data: a click in the first tens of
 * milliseconds after the app paints can land nowhere (no person clicks that
 * fast). Waits for `ready` in the app, then a beat.
 */
export async function appFrame(page: Page, ready: string | RegExp = 'bridge: on') {
  const app = page.frameLocator('iframe[title="App preview"]')
  await expect(app.getByText(ready).first()).toBeVisible()
  await page.waitForTimeout(300)
  return app
}

/**
 * Open a seeded conversation from the sidebar. Substring match on purpose:
 * titles carry an emoji prefix ("🗞️ Morning brief"), like real ones do.
 */
export async function openConversation(page: Page, title: string): Promise<void> {
  // In the sidebar, and visible: on a chat's own page its title is also in
  // the (hidden) phone title bar, which can come first in the page and would
  // make the click wait for it to show — it never does on a desktop viewport.
  await page.locator('aside').getByText(title).locator('visible=true').first().click()
  await expect(page).toHaveURL(/\/c\/[0-9a-f-]{36}$/)
  // The URL changes before the route swaps: Today stays mounted for a beat,
  // and its inbox cards draw the same message components as the chat (run
  // blocks, bubbles). Wait for it to be gone so a spec's locator does not
  // catch a card's run block instead of the chat's.
  await expect(page.getByTestId('today-inbox')).toHaveCount(0)
}
