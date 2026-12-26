import { readFileSync } from 'fs'
import { dirname, join } from 'path'
import { test, expect, signIn, openConversation, appFrame } from '../helpers'

/**
 * A chat's badge, set by its app: `jarvis.setBadge(n)` from the app, or the
 * internal API from a routine while the app is closed. It shows on the chat's
 * row, paler than the unread count — which sits on top of it when the chat has
 * both — and stays while you are in the chat.
 */
const RUN = dirname(process.env.E2E_CREDENTIALS || '')
const API = process.env.E2E_API || 'http://127.0.0.1:3105'
// /internal is the engine's door: on the backend itself, never through the account router.
const BACKEND = process.env.E2E_DEFAULT_BACKEND || API
const SECOND_APP = '00000000-0000-4000-8000-000000000008'
const internalSecret = () => JSON.parse(readFileSync(join(RUN, 'secrets.json'), 'utf8')).internal as string

async function setBadge(count: number | null, id = SECOND_APP) {
  const res = await fetch(`${BACKEND}/internal/apps/${id}/badge`, {
    method: 'PUT',
    headers: { 'X-Internal-Secret': internalSecret(), 'Content-Type': 'application/json' },
    body: JSON.stringify({ count }),
  })
  expect(res.ok).toBe(true)
}

const rowOf = (page: import('@playwright/test').Page, title: string) =>
  page.getByRole('complementary').getByText(title, { exact: true }).locator('xpath=..')

test.describe('a chat badge set by its app', () => {
  test.describe.configure({ mode: 'serial' })

  test.beforeEach(async ({ page }) => {
    await signIn(page)
  })

  test('from a routine, through the internal API: shown on the row, then cleared', async ({ page }) => {
    const row = rowOf(page, '◫ Second app')
    await expect(row.getByTestId('chat-badge')).toHaveCount(0)
    try {
      await setBadge(6)
      await expect(row.getByTestId('chat-badge')).toHaveText('6')
      // The app's count, not news: its own pill, and no unread one.
      await expect(row.getByTestId('chat-badge-app')).toHaveText('6')
      await expect(row.getByTestId('chat-badge-unread')).toHaveCount(0)
    } finally {
      await setBadge(null)
    }
    await expect(row.getByTestId('chat-badge')).toHaveCount(0)
  })

  test('from the app, through jarvis.setBadge — and it stays while the chat is open', async ({ page }) => {
    await openConversation(page, 'Bridge app')
    const row = rowOf(page, '◫ Bridge app')
    const app = await appFrame(page)
    await app.getByRole('button', { name: 'Badge', exact: true }).click()
    await expect(app.getByText('badged', { exact: true })).toBeVisible()
    await expect(row.getByTestId('chat-badge')).toHaveText('6')
    await app.getByRole('button', { name: 'Unbadge' }).click()
    await expect(app.getByText('unbadged')).toBeVisible()
    await expect(row.getByTestId('chat-badge')).toHaveCount(0)
  })

  test('with unread replies too: the unread count on top, the app\'s behind it without its number', async ({ page }) => {
    // "Unread thread" has three answers nobody read; only an app count is
    // added, and taken away — its read state is left alone (chat.spec reads it).
    const headers = { Authorization: `Bearer ${process.env.E2E_TOKEN}` }
    const list = await (await page.request.get('api/conversations', { headers })).json() as { id: string; title: string }[]
    const chat = list.find((c) => c.title === 'Unread thread')!
    try {
      await setBadge(4, chat.id)
      await page.goto('')
      const row = rowOf(page, 'Unread thread')
      await expect(row.getByTestId('chat-badge-unread')).toHaveText('3')
      await expect(row.getByTestId('chat-badge-app')).toHaveText('')
      await expect(row.getByTestId('chat-badge')).toHaveText('3')
    } finally {
      await setBadge(null, chat.id)
    }
  })
})
