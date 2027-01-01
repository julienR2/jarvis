import { test, expect, signIn } from '../helpers'

/**
 * The home page: a greeting, then the unreads — one row per chat with
 * something new, ordered by what it asks of you — and the composer at the bottom. Fixtures: two runs
 * and one chat waiting on the person, the yearly cron's run failed with nothing
 * succeeding since (all "action"), "📣 Gallery sync" notified and unread,
 * "💬 Pasta water" merely unread (one exchange read, one new), "💬 Bike tyre
 * pressure" unread and consumed by the mark-read test, "💬 Sourdough starter"
 * read, marked unread, then read again by the mark-unread test. No other spec opens those four,
 * so their read state survives whatever order the workers run in.
 */
test.describe('today', () => {
  test.beforeEach(async ({ page }) => {
    await signIn(page)
  })

  test('the greeting is one line, the news follows, the composer is at the bottom, not focused', async ({ page }) => {
    const greeting = page.getByRole('heading', { name: /^Good (morning|afternoon|evening|night)$/ })
    await expect(greeting).toBeVisible()
    await expect(page.getByTestId('today-summary')).toContainText(/things? needs? you/)
    const composer = page.getByRole('region', { name: 'New chat' }).getByPlaceholder('How can I help you today?')
    await expect(composer).toBeInViewport()
    await expect(composer).not.toBeFocused()
    const row = page.getByTestId('today-inbox').getByTestId('today-row').first()
    const [g, r, c] = await Promise.all([greeting.boundingBox(), row.boundingBox(), composer.boundingBox()])
    expect(g!.y < r!.y && r!.y < c!.y).toBeTruthy()
    // The header of a row is one line: the chat's name and its topic.
    const head = await row.getByTestId('today-row-head').boundingBox()
    expect(head!.height).toBeLessThan(44)
    await expect(page.getByText(/had nothing to report/)).toBeHidden()
    await expect(page.getByText('Setup wizard')).toBeHidden()
  })

  test('Coming up lists the routines of the next day', async ({ page }) => {
    const soon = Math.floor(Date.now() / 1000) + 3600
    await page.route('**/api/crons/upcoming', (route) => route.fulfill({ json: [
      { id: 'a', name: 'water-the-plants', schedule: '0 0 * * *', conversation_id: null, next_run: soon },
      { id: 'b', name: 'next-week', schedule: '0 0 * * 1', conversation_id: null, next_run: soon + 5 * 86_400 },
    ] }))
    await page.reload()
    const upcoming = page.getByTestId('today-upcoming')
    await expect(upcoming.getByText('water-the-plants')).toBeVisible()
    await expect(upcoming.getByText('next-week')).toHaveCount(0)
  })

  test('order: what waits on you, then what was worth a notification, then the merely unread', async ({ page }) => {
    const cards = page.getByTestId('today-inbox').getByTestId('today-row')
    // Reply to Marta: the one waiting chat no spec ever answers.
    const action = cards.filter({ hasText: 'Reply to Marta' })
    const failed = cards.filter({ hasText: 'greetings API answered 503' })
    const notified = cards.filter({ hasText: 'Gallery sync' })
    const unread = cards.filter({ hasText: 'Pasta water' })
    await expect(action).toHaveAttribute('data-reason', 'action')
    await expect(failed).toHaveAttribute('data-reason', 'action')
    await expect(notified).toHaveAttribute('data-reason', 'notified')
    await expect(unread).toHaveAttribute('data-reason', 'unread')
    const [a, f, n, u] = await Promise.all([action.boundingBox(), failed.boundingBox(), notified.boundingBox(), unread.boundingBox()])
    expect(a!.y).toBeLessThan(n!.y)
    expect(f!.y).toBeLessThan(n!.y)
    expect(n!.y).toBeLessThan(u!.y)
    await expect(page.getByRole('heading', { name: 'Needs you' })).toBeVisible()
    await expect(page.getByRole('heading', { name: 'New', exact: true })).toBeVisible()
  })

  test('a row previews the news; unfolded, it is drawn like the chat, with earlier messages a click away', async ({ page }) => {
    const card = page.getByTestId('today-inbox').getByTestId('today-row').filter({ hasText: 'Pasta water' })
    await expect(card).toHaveAttribute('data-status', 'unread')
    await expect(card.getByTestId('today-row-preview')).toContainText('Two to three minutes once it floats')
    await expect(card.getByPlaceholder('Reply…')).toHaveCount(0)
    await card.getByRole('button', { name: 'Read here' }).click()
    // The new exchange, not the one already read.
    await expect(card.getByText('Two to three minutes once it floats')).toBeVisible()
    await expect(card.getByText('And how long for fresh tagliatelle?')).toBeVisible()
    await expect(card.getByText('a tablespoon of salt per litre')).toHaveCount(0)
    await card.getByRole('button', { name: 'Show earlier' }).click()
    await expect(card.getByText('a tablespoon of salt per litre')).toBeVisible()
    // The chat's own composer, compact, to reply from here.
    await expect(card.getByPlaceholder('Reply…')).toBeVisible()
    await expect(card.getByRole('button', { name: /^Open / })).toBeVisible()
  })

  test('scrolling through a long card, its header sticks to the top with Open and ✓ in reach', async ({ page }) => {
    // Short enough that the card, earlier messages shown, is taller than the view.
    await page.setViewportSize({ width: 1000, height: 420 })
    const card = page.getByTestId('today-inbox').getByTestId('today-row').filter({ hasText: 'Pasta water' })
    await card.getByRole('button', { name: 'Read here' }).click()
    await card.getByRole('button', { name: 'Show earlier' }).click()
    await expect(card.getByText('a tablespoon of salt per litre')).toBeVisible()
    // Scroll the page until the card's top is 120px above the top of the view.
    const scrollerTop = await card.evaluate((el) => {
      const sc = el.closest('.overflow-y-auto')!
      sc.scrollTop += el.getBoundingClientRect().top - sc.getBoundingClientRect().top + 120
      return sc.getBoundingClientRect().top
    })
    const [box, head] = await Promise.all([card.boundingBox(), card.getByTestId('today-row-head').boundingBox()])
    expect(box!.y).toBeLessThan(scrollerTop - 100)
    expect(box!.y + box!.height).toBeGreaterThan(head!.y + head!.height)
    expect(Math.abs(head!.y - scrollerTop)).toBeLessThan(2)
    await expect(card.getByRole('button', { name: /^Open / })).toBeInViewport()
    await expect(card.getByRole('button', { name: 'Mark 💬 Pasta water as read' })).toBeInViewport()
  })

  test('reading a row here and folding it marks nothing: the chat stays unread', async ({ page }) => {
    const card = page.getByTestId('today-inbox').getByTestId('today-row').filter({ hasText: 'Gallery sync' })
    await card.getByRole('button', { name: 'Read here' }).click()
    await expect(card.getByPlaceholder('Reply…')).toBeVisible()
    // Unfolded, the row's whole width is used.
    const [whole, answer] = await Promise.all([card.boundingBox(), card.getByTestId('inbox-messages').boundingBox()])
    expect(Math.abs(answer!.x - whole!.x) < 1 && Math.abs(answer!.width - whole!.width) < 1).toBeTruthy()
    await card.getByRole('button', { name: 'Fold' }).click()
    await expect(card.getByPlaceholder('Reply…')).toHaveCount(0)
    await page.reload()
    await expect(page.getByTestId('today-inbox').getByTestId('today-row').filter({ hasText: 'Gallery sync' })).toHaveCount(1)
  })

  test('✓ marks the chat read: the card leaves, the badge too, and it stays that way', async ({ page }) => {
    const card = page.getByTestId('today-inbox').getByTestId('today-row').filter({ hasText: 'Bike tyre pressure' })
    await expect(card).toHaveCount(1)
    const sidebarRow = page.getByRole('complementary').getByText(/^💬\s+Bike tyre pressure$/).locator('xpath=..')
    await expect(sidebarRow.getByText('1', { exact: true })).toBeVisible()
    await card.getByRole('button', { name: 'Mark 💬 Bike tyre pressure as read' }).click()
    await expect(card).toHaveCount(0)
    await expect(sidebarRow.getByText('1', { exact: true })).toHaveCount(0)
    await page.reload()
    await expect(page.getByTestId('today-inbox')).toBeVisible()
    await expect(page.getByTestId('today-inbox').getByTestId('today-row').filter({ hasText: 'Bike tyre pressure' })).toHaveCount(0)
  })

  test('mark unread from an answer: the chat stays open, it is on Today after leaving, and opening it reads it', async ({ page }) => {
    const rows = page.getByTestId('today-inbox').getByTestId('today-row')
    await expect(rows.first()).toBeVisible()
    await expect(rows.filter({ hasText: 'Sourdough starter' })).toHaveCount(0)
    const sidebarRow = page.getByRole('complementary').getByText(/^💬\s+Sourdough starter$/)
    await sidebarRow.click()
    const answer = page.locator('[data-message-id]').filter({ hasText: '1:1:1 by weight' })
    await answer.hover()
    await answer.getByRole('button', { name: 'Mark unread from here' }).click()
    // Still here, the divider above the answer (the open chat has no badge).
    await expect(page).toHaveURL(/\/c\//)
    const divider = page.getByRole('button', { name: 'Unread messages' })
    await expect(divider).toBeVisible()
    const [d, a] = await Promise.all([divider.boundingBox(), answer.boundingBox()])
    expect(d!.y).toBeLessThan(a!.y)
    // Leaving closes the chat's stream, which marks read — not while held.
    await page.goto('')
    const card = rows.filter({ hasText: 'Sourdough starter' })
    await expect(card).toHaveAttribute('data-reason', 'unread')
    await expect(card.getByText('1:1:1 by weight')).toBeVisible()
    await expect(sidebarRow.locator('xpath=..').getByText('1', { exact: true })).toBeVisible()
    // Opening it again is reading it. Landing sends the read without waiting
    // on it; leaving at once could cancel it, so the test waits for it first.
    const read = page.waitForResponse((r) => r.request().method() === 'POST' && /\/api\/conversations\/[^/]+\/read$/.test(r.url()))
    await card.getByRole('button', { name: /^Open / }).click()
    await expect(page).toHaveURL(/\/c\//)
    await read
    await page.goto('')
    await expect(rows.first()).toBeVisible()
    await expect(rows.filter({ hasText: 'Sourdough starter' })).toHaveCount(0)
  })

  test('a failed run: its error and a Retry; its name opens the chat', async ({ page }) => {
    // The only failure in the fixtures.
    const card = page.getByTestId('today-inbox').locator('[data-testid="today-row"][data-status="error"]')
    await expect(card).toHaveCount(1)
    await expect(card.getByRole('button', { name: /Retry/ })).toBeVisible()
    await expect(card.getByTestId('inbox-error')).toContainText('greetings API answered 503')
    await card.getByRole('button', { name: /^Open / }).click()
    await expect(page).toHaveURL(/\/c\/00000000-0000-4000-8000-000000000004$/)
  })

  test('the sidebar entry shows one dot, the most urgent — amber while something waits on you', async ({ page }) => {
    await expect(page.getByTestId('activity-waiting')).toHaveCount(1)
    await expect(page.getByTestId('activity-failed')).toHaveCount(0)
    await expect(page.getByTestId('activity-running')).toHaveCount(0)
  })

  test('on a phone the cards keep their actions and nothing overflows', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    const card = page.getByTestId('today-inbox').getByTestId('today-row').filter({ hasText: 'greetings API answered 503' })
    await expect(card.getByRole('button', { name: /^Open / })).toBeVisible()
    await expect(card.getByRole('button', { name: /Retry/ })).toBeVisible()
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)
    expect(overflow).toBeFalsy()
  })

  test('a voice message opens the new chat at once, "Transcribing…" there, then my bubble', async ({ page }) => {
    // The landing's composer, not a card's.
    const landing = page.getByRole('region', { name: 'New chat' })
    await landing.getByTitle('Tap to record').click()
    await page.waitForTimeout(500)
    await landing.getByTitle('Send voice message').click()

    // The stub's speech service takes 1.5 s; the chat is open well before it ends,
    // its own composer saying what is going on, no bubble yet.
    await expect(page).toHaveURL(/\/c\/[0-9a-f-]{36}$/, { timeout: 1_000 })
    const transcribing = page.getByTestId('composer-transcribing')
    const bubble = page.getByText('Voice note from the e2e microphone')
    await expect(transcribing).toBeVisible()
    await expect(bubble).toHaveCount(0)
    await expect(transcribing).toBeHidden({ timeout: 5_000 })
    await expect(bubble).toBeVisible({ timeout: 300 })
  })

  test('a message with a file still uploading opens the new chat at once, the upload finishing there', async ({ page }) => {
    // Hold the upload until the chat has been seen with it in flight.
    let release!: () => void
    const held = new Promise<void>((r) => { release = r })
    await page.route('**/api/uploads*', async (route) => {
      await held
      await route.continue()
    })
    const landing = page.getByRole('region', { name: 'New chat' })
    await landing.locator('input[type="file"]').setInputFiles({
      name: 'wave.png',
      mimeType: 'image/png',
      // A 1×1 transparent PNG.
      buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64'),
    })
    await landing.getByPlaceholder('How can I help you today?').fill('What is this wave?')
    await landing.getByTitle('Send', { exact: true }).click()

    await expect(page).toHaveURL(/\/c\/[0-9a-f-]{36}$/, { timeout: 1_000 })
    const outgoing = page.getByTestId('outgoing-message')
    await expect(outgoing).toContainText('What is this wave?')
    await expect(outgoing.getByTestId('outgoing-uploading')).toBeVisible()

    release()
    await expect(outgoing).toHaveCount(0, { timeout: 5_000 })
    const sent = page.locator('[data-message-id]').filter({ hasText: 'What is this wave?' })
    await expect(sent).toBeVisible()
    await expect(sent.getByRole('img', { name: 'wave.png' })).toBeVisible()
  })
})
