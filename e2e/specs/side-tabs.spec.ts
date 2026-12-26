import { readFileSync, writeFileSync } from 'fs'
import { dirname, join } from 'path'
import { test, expect, signIn, openConversation, appFrame } from '../helpers'

/**
 * Tabs beside a chat: documents and links in the side pane, next to the app.
 * A file link in an answer opens as the temporary tab (italic, replaced by the
 * next one); the pin keeps it. Jarvis opens tabs through /internal, and a
 * document re-renders when its file changes.
 */
const RUN = dirname(process.env.E2E_CREDENTIALS || '')
const API = process.env.E2E_API || 'http://127.0.0.1:3105'
// /internal is the engine's door: on the backend itself, never through the account router.
const BACKEND = process.env.E2E_DEFAULT_BACKEND || API
// Framed by the link test: a page that allows it and touches no storage.
const ENGINE_HEALTH = `http://127.0.0.1:${process.env.E2E_ENGINE_PORT || 3110}/health`
const SPEC_CHAT = '00000000-0000-4000-8000-000000000014'
const BRIEF_CHAT = '00000000-0000-4000-8000-000000000003'
const internalSecret = () => JSON.parse(readFileSync(join(RUN, 'secrets.json'), 'utf8')).internal as string

/** Back to the fixture: the spec chat holds its pinned spec.md and nothing else. */
async function resetTabs() {
  const headers = { 'X-Internal-Secret': internalSecret() }
  const { tabs } = await (await fetch(`${BACKEND}/internal/conversations/${SPEC_CHAT}/tabs`, { headers })).json() as { tabs: { id: string; title: string }[] }
  for (const tab of tabs) {
    if (tab.title !== 'spec.md') await fetch(`${BACKEND}/internal/conversations/${SPEC_CHAT}/tabs/${tab.id}`, { method: 'DELETE', headers })
  }
}

test.describe('tabs beside a chat', () => {
  // Several of these open the same chat's temporary tab: one at a time.
  test.describe.configure({ mode: 'serial' })
  test.beforeEach(async ({ page }) => {
    await resetTabs()
    await signIn(page)
  })

  test('a pinned document renders beside the chat; a file link opens as the temporary tab, the pin keeps it', async ({ page }) => {
    await openConversation(page, 'Spec draft')
    const pane = page.getByRole('tablist', { name: 'Side panel tabs' })
    await expect(pane.getByRole('tab', { name: /spec\.md/ })).toBeVisible()
    await expect(page.getByTestId('doc-view').getByRole('heading', { name: 'Side pane tabs — spec' })).toBeVisible()

    await page.getByRole('link', { name: 'report.md' }).click()
    const report = pane.getByRole('tab', { name: /report\.md/ })
    await expect(report).toHaveAttribute('aria-selected', 'true')
    await expect(page.getByTestId('doc-view').getByRole('heading', { name: 'Weekly report' })).toBeVisible()
    await expect(report.locator('.italic')).toHaveCount(1)

    await report.hover()
    await page.getByRole('button', { name: 'Keep report.md' }).click()
    await expect(report.locator('.italic')).toHaveCount(0)

    await page.getByRole('button', { name: 'Close report.md' }).click()
    await expect(pane.getByRole('tab', { name: /report\.md/ })).toHaveCount(0)
    await expect(page.getByTestId('doc-view').getByRole('heading', { name: 'Side pane tabs — spec' })).toBeVisible()
  })

  test('on a phone an image link opens in the pane, not over the app, and Back brings the chat back', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(`c/${SPEC_CHAT}`)
    const composer = page.getByPlaceholder('How can I help you today?')
    const at = page.url()
    await page.getByRole('link', { name: 'cover sketch' }).click()
    await expect(page.getByRole('tablist').getByRole('tab', { name: /sketch\.svg/ })).toHaveAttribute('aria-selected', 'true')
    await expect(page.getByRole('img', { name: 'sketch.svg' })).toBeVisible()
    await expect(composer).toBeHidden()
    expect(page.url()).toBe(at)

    await page.goBack()
    await expect(composer).toBeVisible()
    expect(page.url()).toBe(at)
  })

  test('an HTML document opens in its tab, framed — signed in by the URL it is loaded from', async ({ page }) => {
    await openConversation(page, 'Spec draft')
    const headers = { 'X-Internal-Secret': internalSecret(), 'Content-Type': 'application/json' }
    const res = await fetch(`${BACKEND}/internal/conversations/${SPEC_CHAT}/tabs`, {
      method: 'POST', headers, body: JSON.stringify({ path: `/jarvis/agent/workspace/uploads/${SPEC_CHAT}/mockup.html` }),
    })
    expect(res.ok).toBe(true)
    await expect(page.getByRole('tablist', { name: 'Side panel tabs' }).getByRole('tab', { name: /mockup\.html/ })).toHaveAttribute('aria-selected', 'true')
    // A frame cannot send the session header: it rode in ?token=, and used to get a 401.
    await expect(page.frameLocator('iframe[title="mockup.html"]').getByRole('heading', { name: 'Rendered mockup' })).toBeVisible()
  })

  test("the panel's tab strip ends on the same line as the chat's", async ({ page }) => {
    await openConversation(page, 'Spec draft')
    await expect(page.getByRole('tablist', { name: 'Side panel tabs' })).toBeVisible()
    const bottom = (el: Element) => el.closest('.border-b')!.getBoundingClientRect().bottom
    const title = await page.getByRole('tablist', { name: 'Chat tabs' }).evaluate(bottom)
    const strip = await page.getByRole('tablist', { name: 'Side panel tabs' }).evaluate(bottom)
    expect(strip).toBe(title)
  })

  test('the app keeps the first tab, documents sit beside it', async ({ page }) => {
    await openConversation(page, 'App with docs')
    const pane = page.getByRole('tablist', { name: 'Side panel tabs' })
    await expect(pane.getByRole('tab', { name: 'App' })).toHaveAttribute('aria-selected', 'true')
    await expect(page.frameLocator('iframe[title="App preview"]').getByText('Docs app')).toBeVisible()
    await pane.getByRole('tab', { name: /spec\.md/ }).click()
    await expect(page.getByTestId('doc-view').getByRole('heading', { name: 'Side pane tabs — spec' })).toBeVisible()
    await pane.getByRole('tab', { name: 'App' }).click()
    await expect(page.frameLocator('iframe[title="App preview"]').getByText('Docs app')).toBeVisible()
  })

  test('Jarvis opens a document beside the chat, and it re-renders as the file changes', async ({ page }) => {
    await openConversation(page, 'Spec draft')
    const file = join(RUN, 'workspace', 'uploads', SPEC_CHAT, 'live.md')
    writeFileSync(file, '# Draft one\n')
    const res = await fetch(`${BACKEND}/internal/conversations/${SPEC_CHAT}/tabs`, {
      method: 'POST',
      headers: { 'X-Internal-Secret': internalSecret(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: `/jarvis/agent/workspace/uploads/${SPEC_CHAT}/live.md`, title: 'Live draft' }),
    })
    expect(res.ok).toBe(true)
    await expect(page.getByRole('tab', { name: /Live draft/ })).toHaveAttribute('aria-selected', 'true')
    await expect(page.getByTestId('doc-view').getByRole('heading', { name: 'Draft one' })).toBeVisible()

    writeFileSync(file, '# Draft two\n')
    await expect(page.getByTestId('doc-view').getByRole('heading', { name: 'Draft two' })).toBeVisible({ timeout: 10_000 })
  })

  test('a link opens as a tab, with the way out always on screen', async ({ page }) => {
    await openConversation(page, 'Spec draft')
    const res = await fetch(`${BACKEND}/internal/conversations/${SPEC_CHAT}/tabs`, {
      method: 'POST',
      headers: { 'X-Internal-Secret': internalSecret(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: ENGINE_HEALTH }),
    })
    expect(res.ok).toBe(true)
    await expect(page.getByRole('tab', { name: /127\.0\.0\.1/ })).toHaveAttribute('aria-selected', 'true')
    await expect(page.getByRole('link', { name: /Open in a new tab/ })).toHaveAttribute('href', ENGINE_HEALTH)
  })

  test('a document outside the workspace and the repo is refused', async () => {
    const res = await fetch(`${BACKEND}/internal/conversations/${SPEC_CHAT}/tabs`, {
      method: 'POST',
      headers: { 'X-Internal-Secret': internalSecret(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: '/etc/passwd' }),
    })
    expect(res.status).toBe(400)
  })

  test("a topic's document is a tab in each of its chats, listed on its page; a chat's tab can join it", async ({ page }) => {
    // Morning brief is in Daily, whose spec is pinned to the topic: the pane
    // waits behind the toggle (the chat has nothing of its own beside it).
    await openConversation(page, 'Morning brief')
    await page.getByRole('button', { name: 'Open the side panel' }).first().click()
    const pane = page.getByRole('tablist', { name: 'Side panel tabs' })
    const shared = pane.getByRole('tab', { name: /Daily spec/ })
    await expect(shared).toHaveAttribute('aria-selected', 'true')
    await expect(page.getByRole('button', { name: 'Close Daily spec' })).toHaveCount(0)
    await expect(page.getByTestId('doc-view').getByRole('heading', { name: 'Side pane tabs — spec' })).toBeVisible()

    // A document of the chat's own, shared with the topic, then taken back.
    const headers = { 'X-Internal-Secret': internalSecret(), 'Content-Type': 'application/json' }
    const res = await fetch(`${BACKEND}/internal/conversations/${BRIEF_CHAT}/tabs`, {
      method: 'POST', headers, body: JSON.stringify({ path: `/jarvis/agent/workspace/uploads/${SPEC_CHAT}/report.md` }),
    })
    expect(res.ok).toBe(true)
    await expect(pane.getByRole('tab', { name: /report\.md/ })).toHaveAttribute('aria-selected', 'true')
    await page.getByTitle('Pin to the category — a tab in each of its chats').click()
    await expect(pane.getByRole('tab', { name: /report\.md/ })).toHaveAttribute('title', /Pinned to/)

    await page.goto(`t/${(await (await fetch(`${BACKEND}/internal/conversations/${BRIEF_CHAT}`, { headers })).json()).topic.id}`)
    const docs = page.getByTestId('topic-docs')
    await expect(docs.getByTestId('topic-doc')).toHaveCount(2)
    await docs.getByRole('button', { name: 'Remove report.md from the category' }).click()
    await expect(docs.getByTestId('topic-doc')).toHaveCount(1)
  })

  test('an app talks to its chat through window.jarvis: send, ask, run, context', async ({ page }) => {
    await openConversation(page, 'Bridge app')
    const app = await appFrame(page)

    await app.getByRole('button', { name: 'Ask' }).click()
    await expect(app.getByText('answer: Answer from the stub engine')).toBeVisible()
    await app.getByRole('button', { name: 'Context' }).click()
    await expect(app.getByText('chat: ◫ Bridge app')).toBeVisible()
    await app.getByRole('button', { name: 'Run', exact: true }).click()
    await expect(app.getByText('ran', { exact: true })).toBeVisible()
    // Only the routines reporting into this chat.
    await app.getByRole('button', { name: 'Run other' }).click()
    await expect(app.getByText(/refused: No enabled webhook "fixture-hook"/)).toBeVisible()
    await app.getByRole('button', { name: 'Send' }).click()
    await expect(app.getByText('sent')).toBeVisible()
    await expect(page.locator('[data-message-id]').filter({ hasText: 'Hello from the bridge app' })).toBeVisible()
  })

  test('jarvis.prefill stages a message: the quote above the composer, text in it, the chat brought back — nothing sent', async ({ page }) => {
    await openConversation(page, 'Bridge app')
    const main = page.getByRole('main')
    const composer = page.getByPlaceholder('How can I help you today?')
    // The app alone, the chat put away…
    await main.getByRole('button', { name: 'Expand the side panel' }).click()
    await expect(composer).toBeHidden()
    const app = await appFrame(page)
    await app.getByRole('button', { name: 'Prefill' }).click()
    await expect(app.getByText('prefilled')).toBeVisible()
    // …comes back, holding the app's quote and text, the cursor in it.
    await expect(page.getByTestId('composer-quote')).toContainText('Invoice 42 from the bridge app')
    await expect(composer).toBeVisible()
    await expect(composer).toHaveValue('Can we pay it')
    await expect(composer).toBeFocused()
    await expect(page.locator('[data-message-id]').filter({ hasText: 'Can we pay it' })).toHaveCount(0)
    // Sent, the bubble carries the quote — nothing in the chat to jump to.
    await composer.pressSequentially('?')
    await composer.press('Enter')
    const sent = page.locator('[data-message-id]').filter({ hasText: 'Can we pay it?' })
    await expect(sent).toBeVisible()
    await expect(sent.getByTestId('reply-citation')).toContainText('Invoice 42 from the bridge app')
    await expect(page.getByTestId('composer-quote')).toHaveCount(0)
  })

  test('jarvis.prefill on a phone switches from the app to the chat, focused', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto('c/00000000-0000-4000-8000-000000000016')
    const composer = page.getByPlaceholder('How can I help you today?')
    const frame = page.locator('iframe[title="App preview"]')
    await expect(frame).toBeVisible()
    await expect(composer).toBeHidden()
    await (await appFrame(page)).getByRole('button', { name: 'Prefill' }).click()
    await expect(composer).toBeVisible()
    await expect(frame).toBeHidden()
    await expect(composer).toBeFocused()
    await expect(page.getByTestId('composer-quote')).toContainText('Invoice 42 from the bridge app')
  })

  test('jarvis.openThread opens a side chat with the app\'s context, answers with its id once sent; openConversation brings it back', async ({ page }) => {
    await openConversation(page, 'Bridge app')
    const app = await appFrame(page)
    await app.getByRole('button', { name: 'Discuss', exact: true }).click()
    const input = page.getByPlaceholder('Write in the side chat…')
    await expect(input).toBeVisible()
    await expect(input).toHaveValue('What next')
    await expect(page.getByText('Subject 7 from the bridge app')).toBeVisible()
    await input.pressSequentially('?')
    await input.press('Enter')
    await expect(app.getByText(/^thread: [0-9a-f-]{36}$/)).toBeVisible()
    await expect(page.locator('[data-message-id]').filter({ hasText: 'What next?' }).last()).toBeVisible()

    const id = ((await app.locator('#out').textContent()) ?? '').replace('thread: ', '')
    await expect(page).toHaveURL(new RegExp(`thread=${id}`))

    // Back to the app, then the same side chat opened again from it — not a new one.
    await page.getByRole('main').getByTitle('App', { exact: true }).click()
    await expect(page).not.toHaveURL(/thread=/)
    await (await appFrame(page)).getByRole('button', { name: 'Discuss again' }).click()
    // The side chat takes the pane: the app is behind it, still answered.
    await expect(app.locator('#out')).toHaveText('reopened')
    await expect(page).toHaveURL(new RegExp(`thread=${id}`))
    await expect(page.locator('[data-message-id]').filter({ hasText: 'What next?' }).last()).toBeVisible()
  })

  test('opened on its own, as a share link is, an app has no bridge', async ({ page }) => {
    await page.goto(`${API}/api/apps/fixture-bridge/index.html?token=${process.env.E2E_TOKEN}`)
    await expect(page.getByText('bridge: off')).toBeVisible()
  })
})

test.describe('a thread beside an app', () => {
  test('is a tab like the app: expanded, it has the width; its composer in the window, Archive in its strip', async ({ page }) => {
    await signIn(page)
    const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.E2E_TOKEN}` }
    const all = (await (await page.request.get('api/conversations', { headers })).json()) as { id: string; title: string }[]
    const app = all.find((c) => c.title === '◫ Second app')!
    const thread = (await (await page.request.post('api/conversations', { headers, data: { title: 'Beside the app' } })).json()) as { id: string }
    await page.request.patch(`api/conversations/${thread.id}`, { headers, data: { parent_id: app.id } })

    await page.goto(`c/${app.id}?thread=${thread.id}`)
    const main = page.getByRole('main')
    const strip = page.getByRole('tablist', { name: 'Side panel tabs' })
    await expect(strip.getByRole('tab', { name: /Beside the app/ })).toHaveAttribute('aria-selected', 'true')
    await main.getByRole('button', { name: 'Expand the side panel' }).click()
    await expect(page.getByPlaceholder('How can I help you today?')).toBeHidden()
    // The thread takes the pane, the app waits behind its tab.
    const panel = page.getByTestId('thread-panel')
    await expect(panel).toBeVisible()
    await expect(page.locator('iframe[title="App preview"]')).toBeHidden()
    // The composer sits inside the window, not pushed below it by the title bar.
    const composer = panel.getByRole('textbox').last()
    await expect(composer).toBeVisible()
    const box = await composer.boundingBox()
    expect(box!.y + box!.height).toBeLessThanOrEqual(page.viewportSize()!.height)
    // Picking another tab keeps the thread's.
    await strip.getByRole('tab', { name: 'App', exact: true }).click()
    await expect(page.locator('iframe[title="App preview"]')).toBeVisible()
    await strip.getByRole('tab', { name: /Beside the app/ }).click()
    // Its own action is Archive, in the strip: it closes its tab, the app comes back.
    await page.getByTestId('thread-archive').click()
    await expect(strip.getByRole('tab', { name: /Beside the app/ })).toHaveCount(0)
    await expect(page.locator('iframe[title="App preview"]')).toBeVisible()
    await main.getByRole('button', { name: 'Show chat' }).click()
  })
})
