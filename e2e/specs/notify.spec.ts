import { test, expect, signIn, openConversation } from '../helpers'

test.describe('notifications', () => {
  test.beforeEach(async ({ page }) => {
    await signIn(page)
  })

  test('four modes in the menu, each explained, and Silent sticks', async ({ page }) => {
    await openConversation(page, '🧾 Invoice watch')
    // What the notify tool sent stays under the answer.
    const lines = page.getByTestId('notify-lines')
    await expect(lines).toContainText('🔔 Pushed · Electricity invoice due Friday')
    await expect(lines).toContainText('● Badged 📊 Finances')

    await page.getByRole('main').getByTitle('Conversation options').locator('visible=true').first().click()
    for (const label of ['Auto', 'Always', 'Badge', 'Silent']) {
      await expect(page.getByTitle(`Notifications: ${label}`)).toBeVisible()
    }
    // The fixture is on Silent: its line says what still gets through.
    await expect(page.getByText('Only failures and runs waiting on you reach you')).toBeVisible()
    await page.screenshot({ path: `${process.env.E2E_SHOT_DIR ?? '/tmp'}/notify-menu.png` })

    const saved = page.waitForResponse((r) => r.request().method() === 'PATCH' && /\/api\/conversations\//.test(r.url()))
    await page.getByTitle('Notifications: Badge').click()
    expect((await saved).status()).toBe(200)
    await expect(page.getByText('A badge for every answer, never a push')).toBeVisible()

    const back = page.waitForResponse((r) => r.request().method() === 'PATCH' && /\/api\/conversations\//.test(r.url()))
    await page.getByTitle('Notifications: Silent').click()
    expect((await back).status()).toBe(200)
    await page.reload()
    await openConversation(page, '🧾 Invoice watch')
    await page.getByRole('main').getByTitle('Conversation options').locator('visible=true').first().click()
    await expect(page.getByText('Only failures and runs waiting on you reach you')).toBeVisible()
  })
})
