import { test, expect, signIn, openConversation } from '../helpers'

/**
 * Apps on an origin of their own (VITE_APPS_ORIGIN; the e2e stack serves them
 * from the backend's port, as prod does from its own hostname). An app can't
 * reach the interface's page or storage — its session above all — and what it
 * kept in the interface's storage when it ran there is handed over once, the
 * first time it opens inside Jarvis on a device.
 */
async function bridgeFrame(page: import('@playwright/test').Page) {
  await expect(page.frameLocator('iframe[title="App preview"]').getByText('bridge: on')).toBeVisible()
  const frame = page.frames().find((f) => f.url().includes('/api/apps/fixture-bridge/'))
  expect(frame).toBeTruthy()
  return frame!
}

test.describe('apps on their own origin', () => {
  test('cannot read the session or the page around them', async ({ page }) => {
    await signIn(page)
    await openConversation(page, 'Bridge app')
    const frame = await bridgeFrame(page)
    expect(new URL(frame.url()).origin).not.toBe(new URL(page.url()).origin)
    expect(await frame.evaluate(() => localStorage.getItem('token'))).toBeNull()
    expect(await frame.evaluate(() => { try { return window.parent.document.title } catch { return 'blocked' } })).toBe('blocked')
  })

  test("what an app kept in the interface's storage is handed over once, without the interface's own keys", async ({ page }) => {
    await signIn(page)
    await page.evaluate(() => {
      localStorage.setItem('fixture-score', '42')
      localStorage.setItem('composer-drafts', JSON.stringify({ x: { text: 'a private draft' } }))
    })
    await openConversation(page, 'Bridge app')
    const app = page.frameLocator('iframe[title="App preview"]')
    await expect(app.getByText('kept: 42')).toBeVisible()
    const frame = await bridgeFrame(page)
    expect(await frame.evaluate(() => localStorage.getItem('composer-drafts'))).toBeNull()
    expect(await frame.evaluate(() => localStorage.getItem('token'))).toBeNull()

    // Once: a later change on the interface's side no longer reaches the app.
    await page.evaluate(() => localStorage.setItem('fixture-score', '99'))
    await page.reload()
    await expect(page.frameLocator('iframe[title="App preview"]').getByText('kept: 42')).toBeVisible()
  })
})
