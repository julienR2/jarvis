import { test, expect, signIn, openConversation } from '../helpers'

/**
 * A chat's threads, without scrolling for them: under it in the sidebar, a
 * chip above the composer when one answered, the archived ones a tab of the
 * side pane from the ⋯ menu; each opens as a tab of the side pane, and "+" at
 * the end of the strip (or New thread in a ⋯ menu) starts one.
 * Fixture "🗂️ Trip planning": "Wine cellars" answered after it was last read;
 * "Coast road" was put away (Done).
 */
test.describe('the threads of a chat', () => {
  test.describe.configure({ mode: 'serial' })
  test.beforeEach(async ({ page }) => {
    await signIn(page)
  })

  test('a side chat with a reply you have not seen shows under its chat in the sidebar', async ({ page }) => {
    await page.goto('')
    const sidebar = page.locator('aside')
    const nested = sidebar.getByText('Wine cellars', { exact: true })
    await expect(nested).toBeVisible()
    // Nothing new in the other one: it stays in the chat's list.
    await expect(sidebar.getByText('Coast road', { exact: true })).toHaveCount(0)
    // (Opening it is left to the tests below, which need its news unread.)
  })

  test('the ⋯ menu opens the archived threads as a tab; news shows above the composer', async ({ page }) => {
    await openConversation(page, 'Trip planning')
    const news = page.getByTestId('thread-news')
    await expect(news).toContainText('Wine cellars')
    await expect(news.getByText('1', { exact: true })).toBeVisible()

    await page.getByRole('main').locator('[title="Conversation options"]:visible').first().click()
    await expect(page.getByTestId('menu-archived-threads')).toContainText('1')
    await page.getByTestId('menu-archived-threads').click()
    await expect(page.getByRole('tablist').getByRole('tab', { name: /Archived threads/ })).toHaveAttribute('aria-selected', 'true')
    const list = page.getByTestId('archived-threads')
    await expect(list.getByTestId('thread-row')).toHaveCount(1)
    await expect(list.getByTestId('thread-row').filter({ has: page.getByText('Coast road', { exact: true }) })).toBeVisible()
  })

  test('the chip opens the thread as a tab; Archive puts it away, and Bring back brings it back', async ({ page }) => {
    await openConversation(page, 'Trip planning')
    await page.getByTestId('thread-news').click()
    await expect(page).toHaveURL(/\?thread=00000000-0000-4000-8000-00000000001a/)
    const tabs = page.getByRole('tablist')
    await expect(tabs.getByRole('tab', { name: /Wine cellars/ })).toHaveAttribute('aria-selected', 'true')
    await expect(page.getByTestId('thread-panel').getByText('Graham’s and Taylor’s.')).toBeVisible()
    await expect(page.getByTestId('thread-news')).toHaveCount(0)

    // The thread's own menu, in its strip: its notifications, and Archive.
    await page.getByTestId('thread-menu').getByTitle('Conversation options').click()
    await expect(page.getByTitle(/^Notifications:/).first()).toBeVisible()
    await page.getByRole('button', { name: 'Archive', exact: true }).click()
    await expect(tabs).toHaveCount(0)
    await page.getByRole('main').locator('[title="Conversation options"]:visible').first().click()
    await page.getByTestId('menu-archived-threads').click()
    const list = page.getByTestId('archived-threads')
    await expect(list.getByTestId('thread-row')).toHaveCount(2)
    await list.getByRole('button', { name: 'Bring back Wine cellars' }).click()
    await expect(list.getByTestId('thread-row')).toHaveCount(1)
    await expect(list.getByTestId('thread-row').filter({ has: page.getByText('Wine cellars', { exact: true }) })).toHaveCount(0)
  })

  test('a thread is renamed from its tab, and a blank one is started with + in the strip', async ({ page }) => {
    await openConversation(page, 'Trip planning')
    await page.goto(`${page.url()}?thread=00000000-0000-4000-8000-00000000001a`)
    const strip = page.getByRole('tablist')
    await strip.getByRole('tab', { name: /Wine cellars/ }).dblclick()
    const name = strip.getByRole('textbox', { name: 'Side chat name' })
    await name.fill('Port cellars')
    await name.press('Enter')
    await expect(page.getByRole('tablist').getByRole('tab', { name: /Port cellars/ })).toBeVisible()

    await page.getByTestId('panel-new-thread').click()
    const tabs = page.getByRole('tablist')
    await expect(tabs.getByRole('tab', { name: 'New thread' })).toHaveAttribute('aria-selected', 'true')
    // The thread it replaced stays open as a tab.
    await expect(tabs.getByRole('tab', { name: /Port cellars/ })).toBeVisible()
    const box = page.getByTestId('thread-panel').getByPlaceholder('Write in the side chat…')
    await box.fill('Restaurants near Ribeira?')
    await box.press('Enter')
    await expect(page).toHaveURL(/\?thread=/)
    await expect(page.getByTestId('thread-panel').getByText('Restaurants near Ribeira?')).toBeVisible()
  })

  test("the sidebar's ⋯ on a chat starts a thread beside it", async ({ page }) => {
    await page.goto('')
    const row = page.locator('aside').getByText('Trip planning').first().locator('xpath=ancestor::div[contains(@class,"group")][1]')
    await row.hover()
    await row.getByTitle('Conversation options').click()
    await page.getByRole('button', { name: 'New thread', exact: true }).click()
    await expect(page).not.toHaveURL(/thread=new/)
    await expect(page.getByRole('tablist').getByRole('tab', { name: 'New thread' })).toHaveAttribute('aria-selected', 'true')
    await expect(page.getByTestId('thread-panel').getByPlaceholder('Write in the side chat…')).toBeVisible()
  })
})
