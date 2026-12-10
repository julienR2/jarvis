import type { Page } from '@playwright/test'
import { test, expect, signIn } from '../helpers'

/**
 * A chat's tabs in two areas: the main one — the chat's own tab first, fixed —
 * and the side panel, the app and a dossier's memory fixed there. Threads and
 * documents drag from one strip to the other; the side panel, put away, comes
 * back as a place to drop one. A phone has one strip, a rule between the two.
 *
 * Each test makes its own chat and thread: opening a fixture's thread would
 * read the news other specs count on.
 */
async function chatWithThread(page: Page, name: string) {
  const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.E2E_TOKEN}` }
  const chat = (await (await page.request.post('api/conversations', { headers, data: { title: name } })).json()) as { id: string }
  const thread = (await (await page.request.post('api/conversations', { headers, data: { title: `${name} thread` } })).json()) as { id: string }
  await page.request.patch(`api/conversations/${thread.id}`, { headers, data: { parent_id: chat.id } })
  return { chat: chat.id, thread: thread.id }
}

test.describe('tab areas', () => {
  test.beforeEach(async ({ page }) => {
    await signIn(page)
  })

  test('a thread dragged onto the chat strip opens there, stays there, and drags back', async ({ page }) => {
    const { chat, thread } = await chatWithThread(page, 'Areas drag')
    await page.goto(`c/${chat}?thread=${thread}`)
    const main = page.getByRole('tablist', { name: 'Chat tabs' })
    const side = page.getByRole('tablist', { name: 'Side panel tabs' })
    const tab = (strip: typeof main) => strip.getByRole('tab', { name: /Areas drag thread/ })
    await expect(tab(side)).toHaveAttribute('aria-selected', 'true')
    // The chat's own tab: first, and nothing closes it.
    await expect(main.getByRole('tab').first()).toHaveAttribute('data-primary', 'true')
    await expect(main.getByRole('button', { name: /^Close/ })).toHaveCount(0)

    await tab(side).dragTo(main)
    await expect(tab(main)).toHaveAttribute('aria-selected', 'true')
    // The side panel had nothing else: it is put away, its toggle left.
    await expect(side).toBeHidden()
    await expect(page.getByRole('button', { name: 'Open the side panel' })).toBeVisible()
    // The thread's archive is in the strip it is in.
    await expect(page.getByTestId('main-strip').getByTestId('thread-archive')).toBeVisible()

    // The chat is a tab away, and the thread keeps its place across a reload.
    await main.getByRole('tab').first().click()
    await expect(page.getByPlaceholder('How can I help you today?')).toBeVisible()
    await page.reload()
    await expect(tab(main)).toBeVisible()

    // Opened, the empty panel says what it is for; the tab drags back into it.
    await page.getByRole('button', { name: 'Open the side panel' }).click()
    await expect(page.getByTestId('side-empty')).toBeVisible()
    await tab(main).dragTo(side)
    await expect(tab(side)).toHaveAttribute('aria-selected', 'true')
    await expect(main.getByRole('tab')).toHaveCount(1)
  })

  test("the chat strip's + starts a thread there; dragged to the right edge, the closed panel opens with it", async ({ page }) => {
    const { chat } = await chatWithThread(page, 'Areas new')
    await page.goto(`c/${chat}`)
    const main = page.getByRole('tablist', { name: 'Chat tabs' })
    await expect(page.getByTestId('side-strip')).toBeHidden()
    await page.getByTestId('main-strip-new-thread').click()
    await expect(main.getByRole('tab', { name: 'New thread' })).toHaveAttribute('aria-selected', 'true')
    await expect(page.getByTestId('thread-panel').getByPlaceholder('Write in the side chat…')).toBeVisible()
    await expect(page.getByTestId('side-strip')).toBeHidden()

    // Dragging shows the drop zone at the right edge.
    const box = (await main.getByRole('tab', { name: 'New thread' }).boundingBox())!
    await page.mouse.move(box.x + 10, box.y + 10)
    await page.mouse.down()
    await page.mouse.move(box.x + 120, box.y + 200, { steps: 5 })
    const zone = page.getByTestId('side-drop')
    await expect(zone).toBeVisible()
    const target = (await zone.boundingBox())!
    await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2, { steps: 5 })
    await page.mouse.up()
    const side = page.getByRole('tablist', { name: 'Side panel tabs' })
    await expect(side.getByRole('tab', { name: 'New thread' })).toHaveAttribute('aria-selected', 'true')
    await expect(main.getByRole('tab')).toHaveCount(1)
  })

  test('on a phone: one strip — the chat, a rule, then the side panel’s tabs', async ({ page }) => {
    const { chat, thread } = await chatWithThread(page, 'Areas phone')
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(`c/${chat}?thread=${thread}`)
    const strip = page.getByTestId('phone-strip')
    const tab = strip.getByRole('tab', { name: /Areas phone thread/ })
    await expect(tab).toHaveAttribute('aria-selected', 'true')
    await expect(strip.getByTestId('strip-divider')).toHaveCount(1)
    const composer = page.getByPlaceholder('How can I help you today?')
    await expect(composer).toBeHidden()
    await strip.locator('[data-primary="true"]').click()
    await expect(composer).toBeVisible()
    // Tabs don't drag on a phone.
    await expect(tab).not.toHaveAttribute('draggable', 'true')
  })
})
