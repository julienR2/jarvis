import { test, expect, signIn, openConversation } from '../helpers'

test.describe('chat rendering', () => {
  test.beforeEach(async ({ page }) => {
    await signIn(page)
  })

  test('markdown: headings, table, code, lists', async ({ page }) => {
    await openConversation(page, 'Markdown showcase')
    await expect(page.getByRole('heading', { name: 'Headings, lists, code' })).toBeVisible()
    await expect(page.locator('table')).toBeVisible()
    await expect(page.locator('pre code')).toContainText('const answer = 42')
    await expect(page.getByText('nested')).toBeVisible()
    await expect(page.getByRole('link', { name: 'link' })).toHaveAttribute('href', 'https://example.com')
  })

  test('slash commands: "/" opens the menu, typing filters it, a pick fills the input', async ({ page }) => {
    await openConversation(page, 'Markdown showcase')
    const input = page.getByPlaceholder('How can I help you today?')
    const menu = page.getByTestId('slash-menu')
    await input.fill('/')
    // The instance's skills and the CLI's own commands, one list for every model.
    await expect(menu.getByRole('option')).toHaveCount(4)
    await expect(menu.getByRole('option', { name: /\/gmail/ })).toBeVisible()
    // Two groups, told apart at a glance: skills first, then the CLI's own.
    await expect(menu.getByTestId('slash-group-skills')).toHaveText('Skills')
    await expect(menu.getByTestId('slash-group-builtin')).toHaveText('Claude Code')
    await expect(menu.getByRole('option', { name: /\/compact/ })).toHaveAttribute('data-kind', 'builtin')
    await expect(menu.getByRole('option').first()).toHaveAttribute('data-kind', 'skill')
    await input.fill('/co')
    await expect(menu.getByRole('option')).toHaveCount(2)
    await expect(menu.getByRole('option').first()).toHaveAttribute('aria-selected', 'true')
    await input.press('ArrowDown')
    await input.press('Enter')
    // Picked, not sent: the command's arguments go after it.
    await expect(input).toHaveValue('/context ')
    await expect(menu).toBeHidden()
    // Escape closes it without touching the text.
    await input.fill('/g')
    await expect(menu).toBeVisible()
    await input.press('Escape')
    await expect(menu).toBeHidden()
    await expect(input).toHaveValue('/g')
  })

  test('activity: only the answer — no step line, no trail to unfold', async ({ page }) => {
    const opened = page.waitForResponse((r) => /\/api\/conversations\/[^/?]+(\?|$)/.test(r.url()) && r.request().method() === 'GET')
    await openConversation(page, 'Activity steps')
    await expect(page.getByText('10 photos')).toBeVisible()
    // Prose Jarvis wrote on the way is part of the answer and stays.
    await expect(page.getByText('Found the folder, counting per day now.')).toBeVisible()
    // The steps don't even travel: the page carries the prose, not the log.
    const sent = JSON.stringify((await (await opened).json()).messages)
    expect(sent).toContain('Found the folder')
    expect(sent).not.toMatch(/\[(tool|note)(:\d+)?\] /)
    expect(sent).not.toContain('Counting is done')
    // The machinery leaves no trace once the turn is over: no count, no notes,
    // no tool calls, nothing to click open.
    await expect(page.getByText(/\d+ steps?\b/)).toHaveCount(0)
    await expect(page.getByTitle('Show the steps')).toHaveCount(0)
    await expect(page.getByText('Twelve files, but two are duplicates by hash')).toHaveCount(0)
    await expect(page.getByText('ls /workspace/gallery/2026-09')).toHaveCount(0)
  })

  test('background run: a normal message under one line of provenance', async ({ page }) => {
    await openConversation(page, 'Morning brief')
    const block = page.getByTestId('run-card')
    await expect(block).toHaveCount(1)
    // Provenance: which routine, and its gear always at hand (there is no hover
    // on a phone). A finished run says nothing about its state, and the time
    // is the message's own, underneath — not repeated on the line.
    await expect(block.getByText('morning-brief')).toBeVisible()
    await expect(block.getByTitle('Open this routine')).toBeVisible()
    await expect(block.getByText(/done ·/)).toHaveCount(0)
    await expect(block.locator('div').first().getByText(/\d{1,2}:\d{2}/)).toHaveCount(0)
    // The answer reads like any other; the routine's prompt is behind a click.
    await expect(block.getByText('Three todos due today')).toBeVisible()
    await expect(block.getByRole('button', { name: 'Mark unread from here' })).toHaveCount(1)
    // What the routine sent in the person's name: on their side, marked automatic.
    const prompt = block.getByTestId('auto-prompt')
    await expect(prompt).toContainText('Sent automatically')
    await expect(prompt).toContainText('Write the morning brief.')
    // Its answer has the same # as any message.
    const answer = block.locator('[data-message-id]').filter({ hasText: 'Three todos due today' }).first()
    await answer.hover()
    await expect(answer.getByTestId('thread-message')).toBeVisible()
    // The conversation's own messages stay outside the block.
    await expect(page.getByText('Court booking opens')).toBeVisible()
  })

  test('background runs with nothing to report are not in the chat', async ({ page }) => {
    await openConversation(page, 'Activity steps')
    // The one that had something to say is a normal block…
    await expect(page.getByTestId('run-card').getByText('Filed under Projects.')).toBeVisible()
    await expect(page.getByTestId('run-card')).toHaveCount(1)
    // …the three silent fires leave no card and no line: they are in the routine's log.
    await expect(page.getByTestId('quiet-run')).toHaveCount(0)
    await expect(page.getByText(/nothing to report/)).toHaveCount(0)
    await expect(page.getByText(/JavaScript Weekly/)).toHaveCount(0)
  })

  test('a routine that never had anything to say: an empty chat, its runs behind the chip', async ({ page }) => {
    await openConversation(page, 'backup-check')
    await expect(page.getByTestId('routine-empty')).toBeVisible()
    await expect(page.getByTestId('quiet-run')).toHaveCount(0)
    await page.locator('[data-testid="routine-chip"]:visible').click()
    await page.getByTestId('routine-log').click()
    const run = page.getByTestId('routine-runs').getByRole('button')
    await expect(run).toHaveCount(1)
    await expect(run).toContainText('Backup fine')
    // Nothing to open in a chat: it unfolds where it is.
    await run.click()
    await expect(page.getByTestId('quiet-run-detail')).toContainText('Backup fine — 2.1 GB, 4 min.')
    await expect(page).not.toHaveURL(/run=/)
  })

  test('the model picker lives in the input, not the ⋯ menu', async ({ page }) => {
    await openConversation(page, 'Morning brief')
    await page.getByRole('main').locator('button[title*="onversation options"]:visible').first().click()
    await expect(page.getByRole('switch', { name: 'Think hard' })).toHaveCount(0)
    await expect(page.getByText('Notifications')).toBeVisible()
    await page.keyboard.press('Escape')
    // Opens above the input; think hard is off by default and switches on for
    // the next message (saved only by sending it).
    await page.getByRole('main').getByTitle('Model').click()
    const sw = page.getByRole('switch', { name: 'Think hard' })
    await expect(sw).toHaveAttribute('aria-checked', 'false')
    await sw.click()
    await expect(sw).toHaveAttribute('aria-checked', 'true')
  })

  test('an answer names its model only where it changed', async ({ page }) => {
    await openConversation(page, 'Quoted reply')
    await expect(page.getByText('· Haiku 4.5')).toHaveCount(1)
    await expect(page.getByText(/· Opus/)).toHaveCount(0)
  })

  test('background run: the gear opens the routine\'s settings', async ({ page }) => {
    await openConversation(page, 'Morning brief')
    await page.getByTestId('run-card').getByTitle('Open this routine').click()
    // Under a chat a routine has no conversation of its own: its card opens on the Routines page.
    await expect(page).toHaveURL(/\/routines\?edit=/)
    await expect(page.getByTestId('routine-edit').getByLabel('Prompt')).toHaveValue('Write the morning brief.')
  })

  test('the ⋯ menu: the way to start a thread, and the chat\'s routines a link away', async ({ page }) => {
    await openConversation(page, 'Morning brief')
    // Nothing about routines in the title bar while nothing runs.
    await expect(page.getByRole('main').getByTestId('runs-pill')).toHaveCount(0)
    await page.getByRole('main').locator('[title="Conversation options"]:visible').first().click()
    await expect(page.getByRole('button', { name: 'New thread', exact: true }).filter({ hasText: 'New thread' })).toBeVisible()
    await expect(page.getByTestId('menu-routines')).toContainText('1')
    await page.getByTestId('menu-routines').click()
    await expect(page).toHaveURL(/\/routines\?conversation_id=/)
    await expect(page.getByTestId('routine-row').filter({ hasText: 'morning-brief' })).toBeVisible()
  })

  test('unread: the chat opens at the divider; the arrow leads back down and counts what is below', async ({ page }) => {
    // Three answers landed since the thread was last read: the sidebar says so.
    await expect(page.getByText('Unread thread', { exact: true }).locator('xpath=..').getByText('3', { exact: true })).toBeVisible()
    await openConversation(page, 'Unread thread')
    const divider = page.getByRole('button', { name: 'Unread messages' })
    await expect(divider).toBeInViewport()
    // The first unread answer is right under it, the newest one is off screen.
    await expect(page.getByText('Point 4:')).toBeInViewport()
    await expect(page.getByText('Point 6:')).not.toBeInViewport()
    const arrow = page.getByTestId('jump-to-bottom')
    await expect(arrow).toBeVisible()
    await expect(page.getByTestId('jump-to-bottom-count')).toHaveText('3')
    // Down: at the bottom the arrow has nothing left to say.
    await arrow.click()
    await expect(page.getByText('Point 6:')).toBeInViewport()
    await expect(arrow).toBeHidden()
    // The divider is a bookmark: still there after scrolling, gone on a click.
    await page.getByText('Point 4:').scrollIntoViewIfNeeded()
    await expect(divider).toBeVisible()
    await divider.click()
    await expect(divider).toHaveCount(0)
  })

  test('unread: nothing unread means the bottom, no divider, no arrow', async ({ page }) => {
    await openConversation(page, 'Markdown showcase')
    await expect(page.getByText('a quote, to close.')).toBeInViewport()
    await expect(page.getByRole('button', { name: 'Unread messages' })).toHaveCount(0)
    await expect(page.getByTestId('jump-to-bottom')).toBeHidden()
  })

  test('archive: a chat goes with its routine, paused, to the Archive — and comes back with it, resumed', async ({ page }) => {
    const headers = { Authorization: `Bearer ${process.env.E2E_TOKEN}`, 'Content-Type': 'application/json' }
    const conv = await (await page.request.post('api/conversations', { headers, data: { title: 'Archive me' } })).json() as { id: string }
    await page.request.post('api/crons', { headers, data: { name: 'e2e-archive-cron', schedule: '0 3 * * *', prompt: 'Nothing.', conversation_id: conv.id } })
    const cron = async () => ((await (await page.request.get('api/crons', { headers })).json()) as { name: string; enabled: number }[])
      .find((c) => c.name === 'e2e-archive-cron')!

    await page.goto(`c/${conv.id}`)
    await page.getByRole('main').locator('button[title*="onversation options"]:visible').first().click()
    await page.getByRole('button', { name: 'Archive' }).click()
    // No dialog: it is put away at once, with its routine paused.
    await expect(page).toHaveURL(/^https?:\/\/[^/]+\/?$/)
    await expect(page.getByRole('complementary').getByText('Archive me', { exact: true })).toHaveCount(0)
    expect((await cron()).enabled).toBeFalsy()

    // In the Archive once — its routine's own conversation, a settings
    // holder, goes with it but is no thread to count.
    await page.goto('archive')
    const row = page.getByTestId('archive-row').filter({ hasText: 'Archive me' })
    await expect(row).not.toContainText('thread')
    await expect(row).toContainText('deleted in 7 days')
    // Opened, it says so; Bring back there restores it and resumes the routine.
    await row.getByRole('button', { name: /^Archive me/ }).click()
    const banner = page.getByTestId('archived-banner')
    await expect(banner).toContainText('Archived — deleted for good in 7 days')
    await banner.getByRole('button', { name: 'Bring back' }).click()
    await expect(banner).toHaveCount(0)
    await expect.poll(async () => (await cron()).enabled).toBeTruthy()

    // Leave the instance as found: for good, routine included.
    expect((await page.request.delete(`api/conversations/${conv.id}`, { headers: { Authorization: headers.Authorization } })).ok()).toBe(true)
    expect(await cron()).toBeUndefined()
  })

  test('reply to a passage: selecting text offers a reply button that quotes it into the composer', async ({ page }) => {
    await openConversation(page, 'Markdown showcase')
    await expect(page.getByTestId('reply-selection')).toHaveCount(0)
    // Select the whole paragraph, the way a drag would.
    await page.getByText('A paragraph with', { exact: false }).first().evaluate((el) => {
      const range = document.createRange()
      range.selectNodeContents(el)
      const sel = window.getSelection()!
      sel.removeAllRanges()
      sel.addRange(range)
    })
    const button = page.getByTestId('reply-selection')
    await expect(button).toBeVisible()
    await button.click()
    const quote = page.getByTestId('composer-quote')
    await expect(quote).toContainText('A paragraph with bold, italic, inline code and a link.')
    // The selection is gone with the click, and so is the button.
    await expect(button).toHaveCount(0)
    await expect(page.getByPlaceholder('How can I help you today?')).toBeFocused()
    await quote.getByRole('button', { name: 'Remove quote' }).click()
    await expect(quote).toHaveCount(0)
  })

  test('reply to a passage: a real answer (activity bubble) is selectable too', async ({ page }) => {
    // Prod answers carry [chunk]/[tool] lines and render through ActivityBubble,
    // which is where the button was missing at first.
    await openConversation(page, 'Quoted reply')
    await page.getByText("A 6'2 shortboard if the swell holds").evaluate((el) => {
      const range = document.createRange()
      range.selectNodeContents(el)
      const sel = window.getSelection()!
      sel.removeAllRanges()
      sel.addRange(range)
    })
    const button = page.getByTestId('reply-selection')
    await expect(button).toBeVisible()
    await button.click()
    await expect(page.getByTestId('composer-quote')).toContainText("A 6'2 shortboard")
  })

  test('reply to a passage: the sent message shows the quote, and the quote leads back to its source', async ({ page }) => {
    await openConversation(page, 'Quoted reply')
    const citation = page.getByTestId('reply-citation')
    await expect(citation).toContainText('otherwise the fish, which paddles better in the mush')
    await citation.click()
    await expect(page.getByText("A 6'2 shortboard if the swell holds")).toBeInViewport()
  })

  test('app pane: the fixture app renders beside the chat', async ({ page }) => {
    await openConversation(page, 'Fixture app')
    const frame = page.frameLocator('iframe[title="App preview"]')
    await expect(frame.getByTestId('fixture-app')).toBeVisible()
  })

  test('app pane: switching to another app chat shows that app, with its own token', async ({ page }) => {
    await openConversation(page, 'Fixture app')
    const frame = page.frameLocator('iframe[title="App preview"]')
    await expect(frame.getByTestId('fixture-app')).toBeVisible()
    // The guard fails this test on the 404 the old code provoked here: the
    // second app requested with the first app's token.
    await openConversation(page, 'Second app')
    await expect(frame.getByTestId('fixture-app-two')).toBeVisible()
    await expect(frame.getByTestId('fixture-app')).toHaveCount(0)
    await expect(page.locator('iframe[title="App preview"]')).toHaveAttribute('src', /apps\/fixture-two\//)
    // And back, the same way round.
    await openConversation(page, 'Fixture app')
    await expect(frame.getByTestId('fixture-app')).toBeVisible()
  })

  test('app pane: closed, expanded and brought back as in Claude, and each chat keeps its own choice', async ({ page }) => {
    await openConversation(page, 'Fixture app')
    const main = page.getByRole('main')
    const app = page.locator('iframe[title="App preview"]')
    const composer = page.getByPlaceholder('How can I help you today?')
    await expect(app).toBeVisible()
    await expect(composer).toBeVisible()

    // Both by default, the app a tab of the side pane, its bar with reload,
    // a new thread, expand and close…
    const appTab = main.getByRole('tab', { name: 'App', exact: true })
    await expect(appTab).toBeVisible()
    await expect(main.getByTestId('main-strip-new-thread')).toBeVisible()
    await expect(main.getByTestId('side-strip-new-thread')).toHaveCount(0)
    // …closed: the chat alone, its tab now at the end of the title bar…
    await main.getByRole('button', { name: 'Close the side panel' }).click()
    await expect(app).toBeHidden()
    await expect(composer).toBeVisible()
    await appTab.click()
    await expect(app).toBeVisible()
    // …and expanded: the side panel alone, its strip carrying the chat's ⋯
    // menu and Show chat; the chat's strip is gone with it.
    await main.getByRole('button', { name: 'Expand the side panel' }).click()
    await expect(composer).toBeHidden()
    await expect(app).toBeVisible()
    await expect(appTab).toBeVisible()
    await expect(main.getByTestId('main-strip')).toBeHidden()
    await expect(main.getByRole('button', { name: 'Show chat' })).toBeVisible()
    await main.locator('[title="Conversation options"]:visible').click()
    await expect(page.getByRole('button', { name: 'Refresh preview' })).toBeVisible()
    await page.keyboard.press('Escape')

    // Another app chat is untouched, and coming back finds the app alone.
    await openConversation(page, 'Second app')
    await expect(composer).toBeVisible()
    await expect(app).toBeVisible()
    await openConversation(page, 'Fixture app')
    await expect(composer).toBeHidden()
    await expect(app).toBeVisible()

    // Leave the instance as found.
    await main.getByRole('button', { name: 'Show chat' }).click()
    await expect(composer).toBeVisible()
  })

  test('app pane: on a phone a swipe right on the app opens the sidebar — unless the app can scroll that way', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto('c/00000000-0000-4000-8000-000000000004')
    const frame = (await page.locator('iframe[title="App preview"]').contentFrame())!
    await expect(frame.getByTestId('fixture-app')).toBeVisible()
    const sidebar = page.getByRole('complementary').getByRole('button', { name: 'New chat', exact: true })
    await expect(sidebar).not.toBeInViewport()

    // A finger dragged across the frame, as the browser would report it there.
    const swipe = (selector: string) => frame.locator(selector).evaluate(async (target) => {
      const touch = (x: number) => [new Touch({ identifier: 1, target, clientX: x, clientY: 400 })]
      const fire = (type: string, x: number) => target.dispatchEvent(new TouchEvent(type, {
        bubbles: true, cancelable: true, touches: type === 'touchend' ? [] : touch(x), changedTouches: touch(x),
      }))
      fire('touchstart', 60)
      for (let x = 90; x <= 330; x += 40) {
        fire('touchmove', x)
        await new Promise((r) => setTimeout(r, 16))
      }
      fire('touchend', 330)
    })

    // A scroller of the app's own, scrolled in a bit: the swipe is the app's.
    await frame.locator('body').evaluate((body) => {
      const sc = document.createElement('div')
      sc.id = 'scroller'
      sc.style.cssText = 'position:fixed;inset:0;overflow-x:auto'
      sc.innerHTML = '<div style="width:2000px;height:100%"></div>'
      body.append(sc)
      sc.scrollLeft = 200
    })
    await swipe('#scroller')
    await page.waitForTimeout(400)
    await expect(sidebar).not.toBeInViewport()

    // Nothing of the app's to scroll: the swipe opens the sidebar.
    await frame.locator('#scroller').evaluate((sc) => sc.remove())
    await swipe('main')
    await expect(sidebar).toBeInViewport()
  })

  test('app pane: on a phone it opens on the app, and a chat switched to Chat stays there', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    const app = page.locator('iframe[title="App preview"]')
    const composer = page.getByPlaceholder('How can I help you today?')
    await page.goto('c/00000000-0000-4000-8000-000000000004')
    await expect(app).toBeVisible()
    await expect(composer).toBeHidden()
    // The chat is the strip's first tab.
    await page.getByTestId('phone-strip').locator('[data-primary="true"]').click()
    await expect(composer).toBeVisible()
    await expect(app).toBeHidden()

    await page.goto('c/00000000-0000-4000-8000-000000000008')
    await expect(app).toBeVisible()
    await page.goto('c/00000000-0000-4000-8000-000000000004')
    await expect(composer).toBeVisible()
    await expect(app).toBeHidden()
  })

  test('voice message: "Transcribing…" lasts as long as the transcription, and my bubble lands as it ends', async ({ page }) => {
    // A chat of its own: the message sent here must not show up in the fixtures.
    const res = await page.request.post('api/conversations', {
      headers: { Authorization: `Bearer ${process.env.E2E_TOKEN}` },
      data: {},
    })
    const { id } = await res.json()
    await page.goto(`c/${id}`)
    await page.getByTitle('Tap to record').click()
    await page.waitForTimeout(500)
    await page.getByTitle('Send voice message').click()

    // The stub's speech service takes 1.5 s: all that time the composer says so and
    // the chat has no bubble yet…
    const transcribing = page.getByText('Transcribing…')
    const bubble = page.getByText('Voice note from the e2e microphone')
    await expect(transcribing).toBeVisible()
    await page.waitForTimeout(800)
    await expect(transcribing).toBeVisible()
    await expect(bubble).toHaveCount(0)
    // …then the bubble is there the moment "Transcribing…" goes, not seconds after.
    await expect(transcribing).toBeHidden({ timeout: 5_000 })
    await expect(bubble).toBeVisible({ timeout: 300 })
  })
})
