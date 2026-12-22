import { test, expect, signIn, openConversation } from '../helpers'
import type { Page } from '@playwright/test'

/**
 * Threads from a passage, Slack-style: # beside Reply opens a panel next to
 * the chat; the thread exists from its first message, forked from the chat,
 * and is marked under the message it came from.
 */
async function selectParagraph(page: Page, text: string) {
  await page.getByText(text, { exact: false }).first().evaluate((el) => {
    const range = document.createRange()
    range.selectNodeContents(el)
    const sel = window.getSelection()!
    sel.removeAllRanges()
    sel.addRange(range)
  })
}

test.describe('threads from a passage', () => {
  test.beforeEach(async ({ page }) => {
    await signIn(page)
  })

  test('# under a message opens a thread from the whole of it, no selection needed', async ({ page }) => {
    await openConversation(page, 'Markdown showcase')
    const bubble = page.locator('[data-message-id]').filter({ hasText: 'A paragraph with' }).first()
    await bubble.hover()
    await bubble.getByTestId('thread-message').click()
    const panel = page.getByTestId('thread-panel')
    await expect(panel).toBeVisible()
    // Quoted as it reads on screen, like a selection — not its markdown.
    const quote = panel.locator('blockquote')
    await expect(quote).toContainText('A paragraph with bold, italic, inline code and a link.')
    await expect(quote).not.toContainText('**')
    await expect(page.getByRole('tablist', { name: 'Side panel tabs' }).getByRole('tab', { name: 'New thread' })).toHaveAttribute('aria-selected', 'true')
  })

  test('# in a thread beside the chat opens another side chat beside it — the chat\'s, started from that thread', async ({ page }) => {
    await openConversation(page, 'Side chat home')
    const chatId = page.url().split('/c/')[1].split('?')[0]
    const bubble = page.locator('[data-message-id]').filter({ hasText: 'A sleeping bag liner' }).first()
    await bubble.hover()
    await bubble.getByTestId('thread-message').click()
    const panel = page.getByTestId('thread-panel')
    await panel.getByPlaceholder('Write in the side chat…').fill('First side chat')
    await panel.getByPlaceholder('Write in the side chat…').press('Enter')
    await expect(page).toHaveURL(/\?thread=[0-9a-f-]+/)
    const firstId = new URL(page.url()).searchParams.get('thread')!

    // From the side chat's own message: a new tab of the same pane, not a page of its own.
    const inThread = panel.locator('[data-message-id]').filter({ hasText: 'First side chat' }).first()
    await inThread.hover()
    await inThread.getByTestId('thread-message').click()
    await expect(page.getByRole('tablist', { name: 'Side panel tabs' }).getByRole('tab', { name: 'New thread' })).toHaveAttribute('aria-selected', 'true')
    await panel.getByPlaceholder('Write in the side chat…').fill('Second, from the first')
    await panel.getByPlaceholder('Write in the side chat…').press('Enter')
    await expect.poll(() => new URL(page.url()).searchParams.get('thread')).not.toBe(firstId)
    const secondId = new URL(page.url()).searchParams.get('thread')!
    expect(page.url()).toContain(`/c/${chatId}`)

    // One level deep: it hangs under the chat, and says where it came from.
    const headers = { Authorization: `Bearer ${process.env.E2E_TOKEN}` }
    const second = await (await page.request.get(`api/conversations/${secondId}`, { headers })).json() as { parent_id: string; from_id: string }
    expect(second.parent_id).toBe(chatId)
    expect(second.from_id).toBe(firstId)
    await expect(page.getByTestId('thread-panel').getByTestId('started-from')).toBeVisible()
    for (const id of [secondId, firstId]) await page.request.patch(`api/conversations/${id}`, { headers: { ...headers, 'Content-Type': 'application/json' }, data: { archived: true } })
  })

  test('# opens a thread beside the chat; its first message creates it, marked under the message', async ({ page }) => {
    await openConversation(page, 'Markdown showcase')
    const chatUrl = page.url()
    await selectParagraph(page, 'A paragraph with')
    await page.getByTestId('thread-selection').click()
    const panel = page.getByTestId('thread-panel')
    await expect(panel).toBeVisible()
    await expect(panel.getByText('A paragraph with bold, italic, inline code and a link.')).toBeVisible()
    // Nothing exists yet: no mark, no address.
    await expect(page.getByTestId('thread-marks')).toHaveCount(0)
    expect(page.url()).toBe(chatUrl)

    const box = panel.getByPlaceholder('Write in the side chat…')
    await box.fill('Can you shorten that?')
    await box.press('Enter')
    // Created: the panel shows the thread, the address names it, the chat marks it.
    await expect(page).toHaveURL(/\?thread=[0-9a-f-]+/)
    await expect(panel.getByText('Can you shorten that?')).toBeVisible()
    const mark = page.getByTestId('thread-marks').getByRole('button')
    await expect(mark).toContainText('A paragraph with bold')

    // Closed (its tab), then reopened from its mark.
    const strip = page.getByRole('tablist', { name: 'Side panel tabs' })
    await strip.getByRole('tab', { name: /A paragraph with/ }).hover()
    await strip.getByRole('button', { name: /^Close A paragraph with/ }).click()
    await expect(panel).toHaveCount(0)
    await expect(page).not.toHaveURL(/thread=/)
    await mark.click()
    await expect(page.getByTestId('thread-panel').getByText('Can you shorten that?')).toBeVisible()
  })

  test('in a chat with an app, a thread opens as a tab beside it, and both stay a click away', async ({ page }) => {
    await openConversation(page, 'Fixture app')
    const app = page.frameLocator('iframe').first()
    await expect(app.getByTestId('fixture-app')).toBeVisible()
    await selectParagraph(page, 'Done — it is in the preview pane.')
    await page.getByTestId('thread-selection').click()
    const tabs = page.getByRole('tablist', { name: 'Side panel tabs' })
    await expect(page.getByTestId('thread-panel')).toBeVisible()
    await expect(tabs.getByRole('tab', { name: 'New thread' })).toHaveAttribute('aria-selected', 'true')
    // The app is still there, one tab away — and the draft thread goes when you leave it.
    await tabs.getByRole('tab', { name: 'App' }).click()
    await expect(app.getByTestId('fixture-app')).toBeVisible()
    await expect(tabs.getByRole('tab', { name: 'New thread' })).toHaveCount(0)
  })
})
