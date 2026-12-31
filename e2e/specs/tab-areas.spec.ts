import type { Page } from '@playwright/test'
import { test, expect, signIn } from '../helpers'

/**
 * A chat's tabs in two areas: the main one — the chat's own tab first, fixed —
 * and the side panel, the app and a dossier's memory fixed there. Threads and
 * documents drag from one strip to the other; the side panel, put away, comes
 * back as a place to drop one. A phone has one strip, under the title.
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
    await expect(side).toBeHidden()
    // The thread's archive is in the strip it is in.
    await expect(page.getByTestId('main-strip').getByTestId('thread-archive')).toBeVisible()

    // The chat is a tab away, and the thread keeps its place across a reload.
    await main.getByRole('tab').first().click()
    await expect(page.getByPlaceholder('How can I help you today?')).toBeVisible()
    await page.reload()
    await expect(tab(main)).toBeVisible()

    // Dragged to the right edge, the closed panel opens with it.
    const box = (await tab(main).boundingBox())!
    await page.mouse.move(box.x + 10, box.y + 10)
    await page.mouse.down()
    await page.mouse.move(box.x + 120, box.y + 200, { steps: 5 })
    const zone = page.getByTestId('side-drop')
    await expect(zone).toBeVisible()
    const target = (await zone.boundingBox())!
    await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2, { steps: 5 })
    await page.mouse.up()
    await expect(tab(side)).toHaveAttribute('aria-selected', 'true')
    await expect(main.getByRole('tab')).toHaveCount(1)
  })

  test('the panel put away: its tabs wait in the title bar, and one brings it back', async ({ page }) => {
    const { chat, thread } = await chatWithThread(page, 'Areas away')
    await page.goto(`c/${chat}?thread=${thread}`)
    const main = page.getByRole('tablist', { name: 'Chat tabs' })
    const side = page.getByRole('tablist', { name: 'Side panel tabs' })
    // The title bar's + starts a thread in the panel.
    await page.getByTestId('main-strip-new-thread').click()
    await expect(side.getByRole('tab', { name: /^New thread/ })).toHaveAttribute('aria-selected', 'true')
    await expect(page.getByTestId('thread-panel').getByPlaceholder('Write in the side chat…')).toBeVisible()
    await side.getByRole('tab', { name: /Areas away thread/ }).click()
    await page.getByRole('button', { name: 'Close the side panel' }).click()
    await expect(side).toBeHidden()
    await main.getByRole('tab', { name: /Areas away thread/ }).click()
    await expect(side.getByRole('tab', { name: /Areas away thread/ })).toHaveAttribute('aria-selected', 'true')
    await expect(main.getByRole('tab')).toHaveCount(1)
  })

  test('on a phone: the title, then one strip — the chat and the side panel’s tabs', async ({ page }) => {
    const { chat, thread } = await chatWithThread(page, 'Areas phone')
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(`c/${chat}?thread=${thread}`)
    const strip = page.getByTestId('phone-strip')
    const tab = strip.getByRole('tab', { name: /Areas phone thread/ })
    await expect(tab).toHaveAttribute('aria-selected', 'true')
    const composer = page.getByPlaceholder('How can I help you today?')
    await expect(composer).toBeHidden()
    await strip.locator('[data-primary="true"]').click()
    await expect(composer).toBeVisible()
    // Tabs don't drag on a phone.
    await expect(tab).not.toHaveAttribute('draggable', 'true')
  })
})
