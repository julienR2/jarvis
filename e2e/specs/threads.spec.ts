import { test, expect, signIn } from '../helpers'

/**
 * A routine belongs to a chat; a run with something to say becomes a thread
 * there, the others only a line in its log. Fixtures: surf-watch belongs to
 * "🏄 Surf" — three quiet runs (log only), then one with news, in the thread
 * "Go now — 1.6 m at 12 s", unread; price-watch hangs under nothing (a chat of
 * its own) and had news; backup-check hangs under nothing and only ever said
 * nothing.
 */
const SURF = '00000000-0000-4000-8000-00000000000f'
const SURF_THREAD = '00000000-0000-4000-8000-000000000010'
const PRICE_THREAD = '00000000-0000-4000-8000-000000000011'

test.describe('threads', () => {
  // In order: the first reads the badges before anything opens the report.
  test.describe.configure({ mode: 'serial' })
  test.beforeEach(async ({ page }) => {
    await signIn(page)
  })

  test('a routine\'s news is a thread under its chat; the routine itself is not listed', async ({ page }) => {
    await page.goto('')
    const sidebar = page.locator('aside')
    // The chat itself has nothing new: nothing was written into it.
    const surf = sidebar.getByText('🏄 Surf', { exact: true }).locator('..')
    await expect(surf.getByText('1', { exact: true })).toHaveCount(0)
    // The run that had news is a thread under it, unread…
    const report = sidebar.getByText('Go now — 1.6 m at 12 s', { exact: true }).locator('..')
    await expect(report.getByText('1', { exact: true })).toBeVisible()
    // …and the routine is no row of its own.
    await expect(sidebar.getByText('surf-watch', { exact: true })).toHaveCount(0)

    await page.goto(`c/${SURF}`)
    await expect(page.getByText('Go now.')).toHaveCount(0)
    // Its news, above the composer — the report's thread, not the routine.
    const news = page.getByTestId('thread-news')
    await expect(news).toContainText('Go now')
    await expect(news).not.toContainText('surf-watch')
    await news.click()
    await expect(page.getByText('Go now.')).toBeVisible()
  })

  test('a report thread names its routine in its first message; the name opens the routine\'s settings', async ({ page }) => {
    await page.goto(`c/${SURF_THREAD}`)
    const panel = page.getByTestId('thread-panel')
    // No bar of its own above the thread: the first message says what sent it.
    await expect(panel.getByTestId('routine-chip')).toHaveCount(0)
    const name = panel.getByTestId('auto-prompt-routine')
    await expect(name).toHaveText('surf-watch')
    await name.click()
    await expect(page).toHaveURL(/\/routines\?edit=/)
    await expect(page.getByTestId('routine-edit').getByLabel('Prompt')).toHaveValue('Check the Guincho forecast.')
  })

  test('a routine under no chat is a chat like any other; one that never had news is too, without a badge', async ({ page }) => {
    await page.goto('')
    const sidebar = page.locator('aside')
    const price = sidebar.getByText('price-watch', { exact: true }).locator('..')
    // (Its badge is not checked: the Routines page spec may have read it already.)
    await expect(price).toBeVisible()
    const backup = sidebar.getByText('backup-check', { exact: true }).locator('..')
    await expect(backup).toBeVisible()
    await expect(backup.getByTestId('routine-mark')).toBeVisible()
    // No Routines group any more: the page is in the Settings menu.
    await expect(page.getByTestId('threads-group')).toHaveCount(0)
  })

  test('a routine’s runs open under it on the Routines page, each into its conversation', async ({ page }) => {
    await page.goto('routines')
    const row = page.getByTestId('routine-row').filter({ hasText: 'price-watch' })
    await expect(row.getByText('its own chat')).toBeVisible()
    await row.getByRole('button', { name: /last ran/ }).click()
    const runs = row.getByTestId('routine-runs').getByRole('button')
    await expect(runs).toHaveCount(2)
    await runs.first().click()
    await expect(page).toHaveURL(new RegExp(`/c/${PRICE_THREAD}\\?run=`))
    await expect(page.getByText('Dropped to')).toBeVisible()
  })

  test('a thread has no page of its own: its address opens its chat with it as a tab; archived from the sidebar, the tab closes', async ({ page }) => {
    const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.E2E_TOKEN}` }
    const chat = await (await page.request.post('api/conversations', { headers, data: { title: 'Archive home' } })).json() as { id: string }
    const thread = await (await page.request.post('api/conversations', { headers, data: { title: 'Done with this' } })).json() as { id: string }
    await page.request.patch(`api/conversations/${thread.id}`, { headers, data: { parent_id: chat.id } })
    await page.goto(`c/${thread.id}`)
    await expect(page).toHaveURL(new RegExp(`/c/${chat.id}\\?thread=${thread.id}`))
    const tab = page.getByRole('tablist', { name: 'Side panel tabs' }).getByRole('tab', { name: /Done with this/ })
    await expect(tab).toHaveAttribute('aria-selected', 'true')

    // Its row in the sidebar is the open one; archived from there, its tab goes.
    const row = page.locator('aside').getByText('Done with this', { exact: true }).locator('xpath=ancestor::div[contains(@class,"group")][1]')
    await row.hover()
    await row.getByTitle('Conversation options').click()
    await page.getByRole('button', { name: 'Archive', exact: true }).click()
    await expect(tab).toHaveCount(0)
    await expect(page).toHaveURL(new RegExp(`/c/${chat.id}$`))
    const after = await (await page.request.get(`api/conversations/${thread.id}`, { headers })).json() as { archived_at: number | null }
    expect(after.archived_at).not.toBeNull()
    await page.request.patch(`api/conversations/${chat.id}`, { headers, data: { archived: true } })
  })

  test('a thread can be hung under another conversation, and not under itself', async ({ page }) => {
    const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.E2E_TOKEN}` }
    const patch = (id: string, body: object) => page.request.patch(`api/conversations/${id}`, { headers, data: body })
    // Under its own thread: a loop, refused.
    expect((await patch(SURF, { parent_id: SURF_THREAD })).status()).toBe(400)
    // A report moved under price-watch, and back: an ordinary thread — the
    // routine stays with its chat.
    expect((await patch(SURF_THREAD, { parent_id: PRICE_THREAD })).ok()).toBe(true)
    const crons = await (await page.request.get('api/crons', { headers })).json() as { name: string; conversation_id: string | null }[]
    expect(crons.find((c) => c.name === 'surf-watch')?.conversation_id).toBe(SURF)
    expect((await patch(SURF_THREAD, { parent_id: SURF })).ok()).toBe(true)
  })
})

test.describe('a routine\'s runs', () => {
  test('a run with nothing to say leaves no thread, only its line in the log, kept on the chat', async ({ page }) => {
    await signIn(page)
    const headers = { Authorization: `Bearer ${process.env.E2E_TOKEN}`, 'Content-Type': 'application/json' }
    const chat = await (await page.request.post('api/conversations', { headers, data: { title: 'Quiet routine home' } })).json() as { id: string }
    const cron = await (await page.request.post('api/crons', {
      headers, data: { name: 'e2e-quiet', schedule: '0 0 1 1 *', prompt: 'Check, say nothing.', conversation_id: chat.id, enabled: false },
    })).json() as { id: string; thread_id: string }
    const children = async () => ((await (await page.request.get('api/conversations', { headers })).json()) as { id: string; parent_id: string | null }[])
      .filter((c) => c.parent_id === chat.id)
    // Its own conversation holds its settings: not listed.
    expect(await children()).toHaveLength(0)
    expect((await page.request.post(`api/crons/${cron.id}/trigger`, { headers: { Authorization: headers.Authorization } })).ok()).toBe(true)
    await expect.poll(async () => {
      const runs = await (await page.request.get(`api/runs?source_id=${cron.id}`, { headers })).json() as { status: string; conversation_id: string; quiet: number }[]
      return runs.map((r) => `${r.status}:${r.quiet}:${r.conversation_id === chat.id}`).join()
    }).toBe('done:1:true')
    expect(await children()).toHaveLength(0)
    await page.request.delete(`api/crons/${cron.id}`, { headers: { Authorization: headers.Authorization } })
    await page.request.patch(`api/conversations/${chat.id}`, { headers, data: { archived: true } })
  })
})

test.describe('a webhook with a thread per call', () => {
  test.beforeEach(async ({ page }) => {
    await signIn(page)
  })

  test('each call opens a thread under its chat; a call with a key already seen goes back to it', async ({ page }) => {
    const headers = { Authorization: `Bearer ${process.env.E2E_TOKEN}`, 'Content-Type': 'application/json' }
    const chat = await (await page.request.post('api/conversations', { headers, data: { title: 'Per-call home' } })).json() as { id: string }
    const hook = await (await page.request.post('api/webhooks', {
      // Always: every call has something to say, so its thread stays (a quiet one goes).
      headers, data: { name: 'e2e-per-call', prompt: 'Handle it.', conversation_id: chat.id, thread_per_fire: true, notify: 'always' },
    })).json() as { id: string; token: string; thread_id: string }
    const fire = (data: object) => page.request.post(`api/hooks/${hook.token}/trigger`, { headers: { 'Content-Type': 'application/json' }, data })
    const threads = async () => ((await (await page.request.get('api/conversations', { headers })).json()) as { id: string; parent_id: string | null }[])
      .filter((c) => c.parent_id === chat.id && c.id !== hook.thread_id)

    expect((await fire({ thread_key: 'mail-a', body: 'first' })).ok()).toBe(true)
    await expect.poll(async () => (await threads()).length).toBe(1)
    expect((await fire({ thread_key: 'mail-b', body: 'other' })).ok()).toBe(true)
    await expect.poll(async () => (await threads()).length).toBe(2)
    // The same key: back into its thread, no new one.
    expect((await fire({ thread_key: 'mail-a', body: 'reply' })).ok()).toBe(true)
    await expect.poll(async () => {
      const runs = await (await page.request.get(`api/runs?source_id=${hook.id}`, { headers })).json() as { conversation_id: string }[]
      return runs.length
    }).toBe(3)
    expect((await threads()).length).toBe(2)
    const runs = await (await page.request.get(`api/runs?source_id=${hook.id}`, { headers })).json() as { conversation_id: string }[]
    expect(new Set(runs.map((r) => r.conversation_id)).size).toBe(2)

    // Leave the instance as found — archived, not deleted: another test's
    // Today may be reading these threads' messages right now.
    await page.request.patch(`api/conversations/${chat.id}`, { headers, data: { archived: true } })
    await page.request.delete(`api/webhooks/${hook.id}`, { headers: { Authorization: headers.Authorization } })
  })
})
