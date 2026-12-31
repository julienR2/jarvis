import { test, expect, signIn } from '../helpers'

/** Ctrl K: any chat, thread or document by name, and what was said. */
test.describe('search', () => {
  test.beforeEach(async ({ page }) => {
    await signIn(page)
  })

  test('Ctrl K finds a chat by name, and Enter opens it', async ({ page }) => {
    await page.keyboard.press('Control+k')
    const box = page.getByTestId('search')
    await box.getByRole('combobox').fill('markdown show')
    await expect(box.getByRole('option').first()).toContainText('Markdown showcase')
    await page.keyboard.press('Enter')
    await expect(page).toHaveURL(/\/c\/00000000-0000-4000-8000-000000000001$/)
    await expect(box).toHaveCount(0)
  })

  test('a document opens in its chat; a message is found by its words; Escape closes', async ({ page }) => {
    await page.locator('aside').getByRole('button', { name: 'Search' }).click()
    const box = page.getByTestId('search')
    await box.getByRole('combobox').fill('tablespoon of salt')
    await expect(box.getByRole('option').filter({ hasText: 'Pasta water' })).toContainText('tablespoon of salt per litre')
    await page.keyboard.press('Escape')
    await expect(box).toHaveCount(0)

    await page.keyboard.press('Control+k')
    await box.getByRole('combobox').fill('spec.md')
    await box.getByRole('option').filter({ hasText: 'spec.md', hasNotText: 'New chat' }).first().click()
    await expect(page).toHaveURL(/\/c\/00000000-0000-4000-8000-000000000014$/)
    await expect(page.getByRole('tab', { name: /spec\.md/ })).toHaveAttribute('aria-selected', 'true')
  })

  test('nothing found: the words start a new chat', async ({ page }) => {
    await page.keyboard.press('Control+k')
    const box = page.getByTestId('search')
    await box.getByRole('combobox').fill('zebra crossing plan')
    await box.getByRole('option', { name: /New chat/ }).click()
    await expect(page.getByPlaceholder('How can I help you today?')).toHaveValue('zebra crossing plan')
  })
})
