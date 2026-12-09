import { test, expect, signIn, appFrame } from '../helpers'

/**
 * The app link, Jarvis's only share: the app alone, on the apps origin, with
 * no bridge to the chat. The app's ⋯ menu copies it and makes a new one;
 * a new one is the only way to turn an old one off. The link can also change
 * the app's saved state (its own only), and the menu says so.
 */
const API = process.env.E2E_API || 'http://127.0.0.1:3105'
const LINKED = '00000000-0000-4000-8000-000000000022'

test.describe('the app link', () => {
  test('opens the app alone, without the bridge; a new link turns the old one off', async ({ page, browser }) => {
    await signIn(page)
    const headers = { Authorization: `Bearer ${process.env.E2E_TOKEN}` }
    const { token: before } = await (await page.request.get(`api/conversations/${LINKED}/app-token`, { headers })).json()
    const link = (token: string) => `${API}/api/apps/fixture-linked/index.html?token=${token}`

    // Someone with the link and no account: the app, and nothing of the chat.
    const visitor = await browser.newContext()
    const tab = await visitor.newPage()
    await tab.goto(link(before))
    await expect(tab.getByText('bridge: off')).toBeVisible()
    // The token opens the app only, never the conversation behind it.
    expect((await tab.request.get(`${API}/api/conversations/${LINKED}`, { headers: { Authorization: `Bearer ${before}` } })).status()).toBe(401)
    expect((await tab.request.get(`${API}/api/conversations/${LINKED}/app-token`, { headers: { Authorization: `Bearer ${before}` } })).status()).toBe(401)
    // It may save this app's state, and no other app's.
    const asVisitor = { Authorization: `Bearer ${before}` }
    expect((await tab.request.put(`${API}/api/apps/fixture-linked/state`, { headers: asVisitor, data: { state: { n: 1 } } })).status()).toBe(200)
    expect((await tab.request.put(`${API}/api/apps/fixture-bridge/state`, { headers: asVisitor, data: { state: { n: 1 } } })).status()).toBe(404)

    // The owner's menu: copy it, or make a new one.
    await page.goto(`c/${LINKED}`)
    await appFrame(page)
    await page.getByRole('main').getByTitle('Conversation options').locator('visible=true').first().click()
    await expect(page.getByRole('button', { name: 'Copy app link' })).toBeVisible()
    await expect(page.getByTestId('app-link-note')).toHaveText('Anyone with the link can use the app and change what it saves.')
    await expect(page.getByRole('button', { name: 'Share conversation' })).toHaveCount(0)
    page.once('dialog', (d) => d.accept())
    await page.getByRole('button', { name: 'New link (the old one stops working)' }).click()
    await expect(page.getByText('New app link made.')).toBeVisible()

    const { token: after } = await (await page.request.get(`api/conversations/${LINKED}/app-token`, { headers })).json()
    expect(after).not.toBe(before)
    const fresh = await browser.newContext()
    expect((await fresh.request.get(link(before))).status()).toBe(404)
    expect((await fresh.request.get(link(after))).status()).toBe(200)
    // The owner's own pane follows the new token.
    await appFrame(page)
    await visitor.close()
    await fresh.close()
  })
})
