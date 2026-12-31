import { test, expect, signIn, newChatButton } from '../helpers'

test.describe('sidebar', () => {
  test.beforeEach(async ({ page }) => {
    await signIn(page)
  })

  test('sections and their conversations are listed', async ({ page }) => {
    for (const section of ['Fixtures', 'Daily', 'Projects']) {
      await expect(page.getByText(section).first()).toBeVisible()
    }
    for (const title of ['Markdown showcase', 'Activity steps', 'Morning brief', 'Fixture app']) {
      await expect(page.getByText(title).first()).toBeVisible()
    }
  })

  test('a topic entry is as tall as a chat row', async ({ page }) => {
    const side = page.getByRole('complementary')
    const topic = side.getByRole('button', { name: /Projects/ }).and(side.locator('[title="Open the category"]')).locator('xpath=..')
    const chat = side.getByText('Markdown showcase', { exact: true }).locator('xpath=..')
    await expect(topic).toBeVisible()
    await expect(chat).toBeVisible()
    // One after the other: two at once wait on each other in listEveryChat's handler.
    const t = await topic.boundingBox()
    const c = await chat.boundingBox()
    expect(t && c).toBeTruthy()
    expect(Math.abs(t!.height - c!.height)).toBeLessThan(0.5)
  })

  test('a chat row\'s ⋯ menu is the short one: move, rename, archive — no sharing', async ({ page }) => {
    const side = page.getByRole('complementary')
    await side.getByText('Markdown showcase').hover()
    await side.locator('button[title*="onversation options"]:visible').first().click()
    await expect(page.getByRole('button', { name: 'Move to category' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Edit name' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Archive' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Share conversation' })).toHaveCount(0)
  })

  test('a topic\'s ⋯ menu starts a chat in it; routines are not there', async ({ page }) => {
    const side = page.getByRole('complementary')
    await side.getByTitle('Open the category').filter({ hasText: 'Projects' }).hover()
    await side.locator('button[title="Category options"]:visible').first().click()
    await expect(page.getByRole('button', { name: 'Routines', exact: true })).toHaveCount(0)
    await page.getByRole('button', { name: 'New chat' }).last().click()
    await expect(page).toHaveURL(/\/c\/[0-9a-f-]{36}$/)
    const id = page.url().match(/\/c\/([0-9a-f-]{36})$/)![1]
    await page.getByTitle('Open the category').filter({ hasText: 'Projects' }).click()
    await expect(page.getByTestId('topic-chats').getByTestId('topic-chat').filter({ hasText: 'New conversation' }).first()).toBeVisible()
    // Leave the instance as found.
    await page.goto(`c/${id}`)
    await page.getByRole('main').locator('button[title*="onversation options"]:visible').first().click()
    await page.getByRole('button', { name: 'Archive' }).click()
  })

  test('new chat is Today with the composer focused — no conversation is created', async ({ page }) => {
    await page.goto('c/00000000-0000-4000-8000-000000000001')
    await expect(page.getByRole('complementary').getByText('Markdown showcase')).toBeVisible()
    // What this page asks for, not what the sidebar counts: other tests,
    // running alongside, add chats of their own.
    const created: string[] = []
    page.on('request', (r) => { if (r.method() === 'POST' && /\/api\/conversations\/?$/.test(new URL(r.url()).pathname)) created.push(r.url()) })
    await newChatButton(page).click()
    await expect(page).toHaveURL(/^https?:\/\/[^/]+\/?$/)
    await expect(page.getByPlaceholder('How can I help you today?')).toBeFocused()
    expect(created).toEqual([])
  })

  test('a chat\'s threads: only the ones with news, or all of them unfolded — marked #, no emoji', async ({ page }) => {
    const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.E2E_TOKEN}` }
    const make = async (title: string) =>
      (await (await page.request.post('api/conversations', { headers, data: { title } })).json()) as { id: string }
    const chat = await make('🧭 Unfold home')
    const quiet = await make('🧵 Quiet thread')
    const deep = await make('Deep thread')
    await page.request.patch(`api/conversations/${quiet.id}`, { headers, data: { parent_id: chat.id } })
    await page.request.patch(`api/conversations/${deep.id}`, { headers, data: { parent_id: quiet.id } })
    await page.goto('')
    const sidebar = page.locator('aside')
    const row = sidebar.locator('div').filter({ has: page.getByText(/^🧭\s+Unfold home$/) }).last()
    await expect(row).toBeVisible()
    // Nothing new in either: folded, neither is listed.
    await expect(sidebar.getByText('Quiet thread', { exact: true })).toHaveCount(0)
    await row.hover()
    await row.getByRole('button', { name: 'Show its threads' }).click()
    // Both, one level under the chat — the one hung under a thread went up
    // to the chat — and the older one without the emoji it was given.
    await expect(sidebar.getByText('Quiet thread', { exact: true })).toBeVisible()
    await expect(sidebar.getByText('Deep thread', { exact: true })).toBeVisible()
    await row.getByRole('button', { name: 'Hide its threads' }).click()
    await expect(sidebar.getByText('Quiet thread', { exact: true })).toHaveCount(0)
    for (const c of [deep, quiet, chat]) await page.request.patch(`api/conversations/${c.id}`, { headers, data: { archived: true } })
  })
})

test.describe('sidebar, the short list', () => {
  test('a category lists its latest chats; "n more" lists them all, and that is remembered', async ({ page }) => {
    await signIn(page, { wholeSidebar: false })
    const side = page.locator('aside')
    const more = side.getByRole('button', { name: /^\d+ more$/ }).first()
    const rows = side.getByTitle('Conversation options')
    await expect(more).toBeVisible()
    const before = await rows.count()
    const hidden = parseInt((await more.textContent())!, 10)
    await more.click()
    await expect(side.getByRole('button', { name: 'Show fewer' })).toHaveCount(1)
    // At least: other specs add chats meanwhile.
    expect(await rows.count()).toBeGreaterThanOrEqual(before + hidden)
    await page.reload()
    await expect(side.getByRole('button', { name: 'Show fewer' })).toHaveCount(1)
  })
})
