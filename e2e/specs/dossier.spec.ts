import { test, expect, signIn, openConversation } from '../helpers'

/**
 * Dossiers: a chat with a purpose and a memory of its own. Made from the
 * chat's menu; its memory sits beside it as a tab, editable, with every
 * change listed under History and each one undoable.
 */
test.describe('dossiers', () => {
  // Two of these change the House sale's memory and put it back.
  test.describe.configure({ mode: 'serial' })
  test.beforeEach(async ({ page }) => signIn(page))

  test('a chat becomes a dossier from its menu: marked in the sidebar, its memory beside it', async ({ page }) => {
    await openConversation(page, 'Garden shed')
    await page.getByRole('main').getByTitle('Conversation options').locator('visible=true').first().click()
    await page.getByRole('button', { name: 'Make it a dossier' }).click()
    const dialog = page.getByRole('dialog', { name: 'Make it a dossier' })
    await dialog.getByLabel('Purpose').fill('Build the garden shed before spring.')
    await dialog.getByRole('button', { name: 'Make it a dossier' }).click()
    await expect(dialog).toHaveCount(0)

    const row = page.getByText('Garden shed').first().locator('xpath=ancestor::div[contains(@class,"group")][1]')
    await expect(row.getByTestId('dossier-mark')).toBeVisible()

    await page.getByRole('button', { name: 'Open the side panel' }).click()
    await expect(page.getByRole('tab', { name: /Memory/ })).toHaveAttribute('aria-selected', 'true')
    const memory = page.getByTestId('dossier-memory')
    await expect(memory.getByText('Build the garden shed before spring.')).toBeVisible()
    await expect(memory.getByRole('heading', { name: 'Open' })).toBeVisible()
  })

  test('the memory is edited in place; History lists the change, and Undo takes it back', async ({ page }) => {
    await openConversation(page, 'House sale')
    await page.getByRole('button', { name: 'Open the side panel' }).click()
    const memory = page.getByTestId('dossier-memory')
    await expect(memory.getByText('Offer accepted at 412,000 €')).toBeVisible()

    await memory.getByRole('button', { name: 'Edit' }).click()
    const editor = memory.getByLabel('Memory')
    await editor.fill((await editor.inputValue()).replace('## Facts\n', '## Facts\n- 2026-11-22 — Keys handed over at the deed\n'))
    await memory.getByRole('button', { name: 'Save' }).click()
    await expect(memory.getByText('Keys handed over at the deed')).toBeVisible()

    await memory.getByRole('button', { name: 'History' }).click()
    const latest = memory.getByTestId('dossier-change').first()
    await expect(latest).toContainText('You, here')
    await expect(latest).toContainText('Keys handed over at the deed')
    await latest.getByRole('button', { name: 'Undo' }).click()
    await expect(memory.getByTestId('dossier-change').first()).toContainText('Undo')

    await memory.getByRole('button', { name: 'Memory', exact: true }).click()
    await expect(memory.getByText('Keys handed over at the deed')).toHaveCount(0)
    await expect(memory.getByText('Offer accepted at 412,000 €')).toBeVisible()
  })

  test('Tidy runs the tidy-up: nothing in the chat, one change under History, and one Undo takes it all back', async ({ page }) => {
    await openConversation(page, 'House sale')
    await page.getByRole('button', { name: 'Open the side panel' }).click()
    const memory = page.getByTestId('dossier-memory')
    await expect(memory.getByText('Notary to send the draft deed')).toBeVisible()

    await memory.getByRole('button', { name: 'Tidy' }).click()
    await expect(memory.getByText("Deed to be signed at the notary's office")).toBeVisible()
    await expect(memory.getByText('Notary to send the draft deed')).toHaveCount(0)
    await expect(page.getByRole('main').getByText('Memory tidied')).toHaveCount(0)

    await memory.getByRole('button', { name: 'History' }).click()
    const change = memory.getByTestId('dossier-change').first()
    await expect(change).toContainText('Tidy-up')
    await expect(change).toContainText('Notary to send the draft deed')
    await expect(change).toContainText("Deed to be signed at the notary's office")
    await change.getByRole('button', { name: 'Undo' }).click()
    // The undo is a change of its own, on top; the tidy-up below it, marked.
    await expect(memory.getByTestId('dossier-change').first()).toContainText('Undo')
    await expect(memory.getByTestId('dossier-change').nth(1)).toContainText('undone')

    await memory.getByRole('button', { name: 'Memory', exact: true }).click()
    await expect(memory.getByText('Notary to send the draft deed')).toBeVisible()
    await expect(memory.getByText("Deed to be signed at the notary's office")).toHaveCount(0)
  })
})
