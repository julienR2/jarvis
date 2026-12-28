import type { Locator, Page } from '@playwright/test'
import { test, expect, signIn } from '../helpers'

/** A connector's card: the innermost element holding both its name and its Edit button. */
const card = (page: Page, name: string) => page.locator('div')
  .filter({ has: page.getByText(name, { exact: true }) })
  .filter({ has: page.getByRole('button', { name: 'Edit' }) })
  .last()
const rows = (form: Locator) => form.getByTestId('connector-row')
async function addRow(form: Locator, label: string, value: string) {
  await form.getByRole('button', { name: 'Add row' }).click()
  await rows(form).last().getByLabel('Label').fill(label)
  await rows(form).last().getByLabel('Value', { exact: true }).fill(value)
}

test.describe('settings', () => {
  test.beforeEach(async ({ page }) => {
    await signIn(page)
  })

  test('the sidebar gear is a menu of places, opened above it and inside the window', async ({ page }) => {
    const gear = page.getByRole('button', { name: 'Settings', exact: true })
    await gear.click()
    const menu = page.getByRole('menu')
    for (const item of ['General', 'Routines', 'Capabilities', 'Browser', 'Archive']) {
      await expect(menu.getByRole('menuitem', { name: new RegExp(`^${item}`) })).toBeVisible()
    }
    // Opened from the bottom edge: it goes up, and every pixel is on screen.
    const [m, g, vp] = [await menu.boundingBox(), await gear.boundingBox(), page.viewportSize()]
    expect(m && g && vp).toBeTruthy()
    expect(m!.y + m!.height).toBeLessThanOrEqual(g!.y)
    expect(m!.y).toBeGreaterThanOrEqual(0)
    expect(m!.x + m!.width).toBeLessThanOrEqual(vp!.width)
    await menu.getByRole('menuitem', { name: /^Capabilities/ }).click()
    await expect(page).toHaveURL(/\/settings\/customize$/)
    await expect(page.getByRole('tab', { name: 'Models' })).toHaveAttribute('aria-selected', 'true')
  })

  test('general: appearance, API keys and the account on one page', async ({ page }) => {
    await page.goto('settings')
    await expect(page.getByText('Appearance & behaviour')).toBeVisible()
    await expect(page.getByText('API keys')).toBeVisible()
    await expect(page.getByText('Signed in on this device')).toBeVisible()
    await expect(page.getByRole('tab')).toHaveCount(0)
  })

  test('theme picks apply to the document and persist', async ({ page }) => {
    await page.goto('settings')
    await page.getByRole('radio', { name: 'Dark' }).click()
    await expect(page.locator('html')).toHaveClass(/dark/)
    await page.reload()
    await expect(page.getByRole('radio', { name: 'Dark' })).toHaveAttribute('aria-checked', 'true')
    await page.getByRole('radio', { name: 'System' }).click()
  })

  test('api keys: create shows the secret once, then lists the key', async ({ page }) => {
    await page.goto('settings')
    await expect(page.getByText('fixture key')).toBeVisible()
    await page.getByPlaceholder(/what is it for/).fill('e2e key')
    await page.getByRole('button', { name: 'Create', exact: true }).click()
    await expect(page.getByRole('button', { name: /^Copy$/ }).first()).toBeVisible()
    await expect(page.getByText('e2e key').first()).toBeVisible()
  })

  test('people: the admin creates an invite link, and it opens sign-up', async ({ page, browser, baseURL }) => {
    await page.goto('settings')
    await page.getByPlaceholder(/Who is it for/).fill('e2e guest')
    await page.getByRole('button', { name: 'Create invite link' }).click()
    const link = await page.locator('code', { hasText: '/login?invite=' }).innerText()
    await page.getByRole('button', { name: 'Done' }).click()
    await expect(page.getByText('e2e guest')).toBeVisible()
    // Someone not signed in opens the link.
    const guest = await browser.newContext({ storageState: { cookies: [], origins: [] } })
    const guestPage = await guest.newPage()
    await guestPage.goto(new URL(link).pathname.replace(/^\//, '') + new URL(link).search, { baseURL } as any)
    await expect(guestPage.getByRole('button', { name: /create (my |an )?account/i })).toBeVisible()
    await guest.close()
    const row = page.locator('div.px-4.py-3', { hasText: 'e2e guest' })
    await row.getByRole('button', { name: 'Revoke' }).click()
    await row.getByRole('button', { name: 'Revoke' }).click() // asks once more
    await expect(page.getByText('e2e guest')).toHaveCount(0)
  })

  test('customize › models: the three provider cards', async ({ page }) => {
    await page.goto('settings/customize')
    await expect(page.getByText('Claude subscription')).toBeVisible()
    await expect(page.getByText('Claude API key', { exact: true })).toBeVisible()
    await expect(page.getByPlaceholder('sk-ant-api03-…')).toBeVisible()
    await expect(page.getByText('OpenRouter', { exact: true })).toBeVisible()
    // One gateway, one URL: no Custom chip, no URL field to fill.
    await expect(page.getByRole('button', { name: 'Custom' })).toHaveCount(0)
    await expect(page.getByPlaceholder('https://…')).toHaveCount(0)
  })

  test('customize › models: with both Claude accesses, the API key is the one not used', async ({ page }) => {
    const access = (configured: boolean, inUse: boolean, defaultModel: string) => ({ configured, inUse, credentialHint: configured ? 'made-up…key' : '', defaultModel })
    const show = (subscription: boolean) => page.route('**/api/auth/connection', (route) => route.fulfill({ json: {
      anthropic: access(subscription, subscription, 'opus'),
      anthropicKey: access(true, !subscription, 'opus'),
      gateway: access(false, false, 'google/gemini-3.8-flash'),
      defaultProvider: 'anthropic',
    } }))
    const unused = page.getByText('Not used while your Claude subscription is connected.')
    await show(true)
    await page.goto('settings/customize')
    await expect(unused).toBeVisible()
    await expect(page.getByLabel('Default model')).toHaveCount(1)
    await show(false)
    await page.reload()
    await expect(page.getByLabel('Default model')).toHaveCount(1)
    await expect(unused).toHaveCount(0)
  })

  test('customize › one, without a key', async ({ page }) => {
    await page.goto('settings/customize?tab=connectors')
    // No key yet: the Connectors tab offers to paste one in place.
    await expect(page.getByText('Have a One key?')).toBeVisible()
    await page.getByRole('tab', { name: 'One' }).click()
    await expect(page).toHaveURL(/tab=one$/)
    await expect(page.getByPlaceholder('sk_live_…')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Save' })).toBeDisabled()
  })

  test('customize › connectors and skills', async ({ page }) => {
    await page.goto('settings/customize?tab=connectors')
    await expect(page.getByText('Add connector')).toBeVisible()
    await page.getByRole('tab', { name: 'Skills' }).click()
    await expect(page).toHaveURL(/tab=skills$/)
    const skill = page.getByTestId('skill-row').filter({ hasText: /^connectors/ })
    await expect(skill).toBeVisible()
    await skill.getByRole('button', { name: 'Open' }).click()
    const dialog = page.getByRole('dialog', { name: 'connectors' })
    await expect(dialog).toBeVisible()
    // Edit shows the raw file, front matter included; Cancel leaves it untouched.
    await dialog.getByRole('button', { name: 'Edit', exact: true }).click()
    await expect(dialog.getByRole('textbox', { name: 'SKILL.md' })).toHaveValue(/^---\nname: connectors/)
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog')).toHaveCount(0)
    // Edit in chat: Today, with the request started in the composer.
    await skill.getByRole('button', { name: 'Edit in chat' }).click()
    await expect(page).toHaveURL(/^https?:\/\/[^/]+\/?$/)
    const composer = page.getByPlaceholder('How can I help you today?')
    await expect(composer).toHaveValue('I want to edit the "connectors" skill: ')
    await expect(composer).toBeFocused()
  })

  test('customize › add a connector: a name, and rows of a label and a value', async ({ page }) => {
    const name = `Weather ${Date.now()}`
    await page.goto('settings/customize?tab=connectors')
    await page.getByRole('button', { name: /Add connector/ }).click()
    const form = page.getByRole('dialog', { name: 'Add connector' })
    // One row, and none of the machinery.
    await expect(rows(form)).toHaveCount(1)
    await expect(form).not.toContainText(/proxy|header|host|secrets may go/i)
    await form.getByLabel('Name').fill(name)

    // Secret unless it reads as an address; a password never does. A tap changes it.
    const row = rows(form).first()
    await row.getByLabel('Value', { exact: true }).fill('fake-key')
    await expect(row.getByLabel('Value', { exact: true })).toHaveAttribute('type', 'password')
    await form.getByRole('button', { name: 'Save' }).click()
    await expect(form.getByRole('alert')).toHaveText('Give every value a label')
    await row.getByLabel('Label').fill('API key')
    await addRow(form, 'Address', 'https://api.weather.example/v1')
    await addRow(form, 'Account', 'me@example.com')
    await addRow(form, 'Password', 'p@ss.word')
    await addRow(form, 'City', 'Paris')
    const kinds = () => form.getByRole('button', { name: /: change to/ }).allInnerTexts().then((all) => all.map((t) => t.trim()))
    expect(await kinds()).toEqual(['Secret', 'Text', 'Text', 'Secret', 'Secret'])
    await rows(form).nth(4).getByRole('button', { name: 'Secret: change to text' }).click()
    await addRow(form, 'Not needed', '')
    await rows(form).nth(5).getByRole('button', { name: 'Remove row' }).click()

    const [request] = await Promise.all([
      page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith('/api/connectors')),
      form.getByRole('button', { name: 'Save' }).click(),
    ])
    expect(request.postDataJSON()).toEqual({
      name, description: '', icon: 'Plug',
      fields: [
        { key: 'API_KEY', label: 'API key', value: 'fake-key', type: 'password' },
        { key: 'ADDRESS', label: 'Address', value: 'https://api.weather.example/v1', type: 'text' },
        { key: 'ACCOUNT', label: 'Account', value: 'me@example.com', type: 'text' },
        { key: 'PASSWORD', label: 'Password', value: 'p@ss.word', type: 'password' },
        { key: 'CITY', label: 'City', value: 'Paris', type: 'text' },
      ],
    })
    await expect(card(page, name)).toBeVisible()
  })

  test('customize › a service we know brings its rows, until something is typed', async ({ page }) => {
    await page.goto('settings/customize?tab=connectors')
    await page.getByRole('button', { name: /Add connector/ }).click()
    const form = page.getByRole('dialog', { name: 'Add connector' })
    const labels = () => form.getByLabel('Label').evaluateAll((all) => all.map((el) => (el as HTMLInputElement).value))
    await form.getByLabel('Name').fill('Gmail')
    await expect.poll(labels).toEqual(['Gmail address', 'Gmail app password'])
    await form.getByLabel('Name').fill('Nothing we know')
    await expect.poll(labels).toEqual([''])
    await form.getByLabel('Name').fill('My GitHub')
    await expect.poll(labels).toEqual(['GitHub token'])
    await rows(form).first().getByLabel('Value', { exact: true }).fill('fake')
    await form.getByLabel('Name').fill('Slack')
    await form.getByRole('button', { name: 'Advanced' }).click()
    await expect(form.getByRole('button', { name: /^Add slack\.com/ })).toBeVisible()
    expect(await labels()).toEqual(['GitHub token'])
  })

  test('customize › saving an existing connector leaves what Advanced holds as it was', async ({ page }) => {
    const headers = { Authorization: `Bearer ${process.env.E2E_TOKEN}` }
    const name = `Stored ${Date.now()}`
    const created = await (await page.request.post('api/connectors', {
      headers,
      data: {
        name, description: 'Kept', icon: 'Database',
        fields: [
          { label: 'Base URL', value: 'https://svc.example/api', type: 'text' },
          { label: 'Login', value: 'me@example.com', type: 'email' },
          { label: 'Token', value: 'one' },
          { label: 'Session', value: 'two' },
        ],
        // Two credentials: more than Advanced can show.
        proxy: {
          baseUrlField: 'BASE_URL',
          authHeader: { name: 'X-Api-Key', valueField: 'TOKEN', prefix: 'Key ' },
          cookieField: { name: 'sid', valueField: 'SESSION' },
        },
        hideValues: true,
        hosts: ['svc.example', 'files.svc.example'],
      },
    })).json() as { id: string }
    const stored = async () => (await page.request.get(`api/connectors/${created.id}`, { headers })).json()
    const kept = (c: any) => JSON.stringify([c.proxy, c.hosts, c.hideValues])
    const before = await stored()

    await page.goto('settings/customize?tab=connectors')
    await card(page, name).getByRole('button', { name: 'Edit' }).click()
    const form = page.getByRole('dialog', { name: `Edit ${name}` })
    await rows(form).nth(2).getByLabel('Value', { exact: true }).fill('changed')
    // Looking at Advanced is not changing it.
    await form.getByRole('button', { name: 'Advanced' }).click()
    await expect(form.getByLabel('Where its secrets may go')).toHaveValue('svc.example, files.svc.example')
    await form.getByRole('button', { name: 'Save' }).click()
    await expect(form).toHaveCount(0)
    const after = await stored()
    expect(kept(after)).toBe(kept(before))
    expect([after.id, after.description, after.icon]).toEqual([before.id, 'Kept', 'Database'])
    expect(after.fields).toEqual(before.fields.map((f: any) => (f.key === 'TOKEN' ? { ...f, value: 'changed' } : f)))

    // Without the row its address is in, Advanced opens to say so.
    await card(page, name).getByRole('button', { name: 'Edit' }).click()
    await rows(form).first().getByRole('button', { name: 'Remove row' }).click()
    await form.getByRole('button', { name: 'Save' }).click()
    await expect(form.getByRole('alert')).toHaveText('Pick the field that holds the service URL')
    await expect(form.getByRole('button', { name: 'URL field' })).toBeVisible()
    expect(await stored()).toEqual(after)
  })

  test('customize › advanced: hide the values from Jarvis', async ({ page }) => {
    const name = `Hidden API ${Date.now()}`
    await page.goto('settings/customize?tab=connectors')
    await page.getByRole('button', { name: /Add connector/ }).click()
    const form = page.getByRole('dialog')
    await form.getByLabel('Name').fill(name)
    await rows(form).first().getByLabel('Label').fill('API key')
    await rows(form).first().getByLabel('Value', { exact: true }).fill('fake-key')
    await addRow(form, 'Base URL', 'https://api.example.com')

    // Hiding needs a proxy: saving without one says what is missing.
    await form.getByRole('button', { name: 'Advanced' }).click()
    await form.getByRole('radio', { name: /Hide secret values/ }).check()
    await form.getByRole('button', { name: 'Save' }).click()
    await expect(form.getByText('Pick the field that holds the service URL')).toBeVisible()

    await form.getByRole('button', { name: 'URL field' }).click()
    await page.getByRole('option', { name: 'Base URL' }).click()
    await form.getByRole('button', { name: 'Credential field' }).click()
    await page.getByRole('option', { name: 'API key' }).click()
    await form.getByRole('button', { name: 'Save' }).click()

    await expect(card(page, name).getByText('Hidden from Jarvis')).toBeVisible()
    // Reopened, it remembers both the choice and the proxy settings.
    await card(page, name).getByRole('button', { name: 'Edit' }).click()
    await form.getByRole('button', { name: 'Advanced' }).click()
    await expect(form.getByRole('radio', { name: /Hide secret values/ })).toBeChecked()
    await expect(form.getByRole('button', { name: 'URL field' })).toContainText('Base URL')
    await expect(form.getByRole('button', { name: 'Credential field' })).toContainText('API key')
  })

  test('customize › a host Jarvis proposes for a key, shown in full and approved as shown', async ({ page }) => {
    // The stack runs without CONNECTOR_SECRETS=swap: the backend's part is
    // connector-proposals.test.ts, this is what the page makes of its answers.
    const hosts = [`${'long-name.'.repeat(8)}acme.example`, 'uploads.acme.example']
    let sentTo: string[] = []
    let proposal: object | null = { hosts, reason: 'To read your orders' }
    const connector = () => ({
      id: 'acme', name: 'Acme', description: '', icon: 'Plug', created_at: 0, updated_at: 0,
      fields: [{ key: 'API_KEY', label: 'API key', type: 'password' }, { key: 'PASSWORD', label: 'Password', type: 'password' }],
      swap: { readable: ['PASSWORD'], pending: sentTo.length ? [] : ['API_KEY'], hosts: sentTo, proposal },
    })
    await page.route('**/api/connectors', (route) => route.fulfill({ json: [connector()] }))
    const answers: unknown[] = []
    await page.route('**/api/connectors/acme/hosts/*', (route) => {
      answers.push([route.request().url().split('/').pop(), route.request().postDataJSON()])
      proposal = null
      return route.fulfill({ json: { ok: true } })
    })
    await page.goto('settings/customize?tab=connectors')
    const request = page.getByTestId('hosts-request')
    await expect(request).toContainText(`Send the key of Acme only to ${hosts.join(', ')}?`)
    await expect(request).toContainText('Jarvis says: “To read your orders”')
    await expect(page.getByText('Password: Jarvis can read this one')).toBeVisible()
    await request.getByRole('button', { name: 'Approve' }).click()
    await expect(request).toHaveCount(0)
    await expect(page.getByText(/^Not usable yet/)).toBeVisible()
    expect(answers).toEqual([['approve', { hosts }]])
    sentTo = ['acme.example']
    await page.reload()
    await expect(page.getByText('Sent only to acme.example')).toBeVisible()
    await expect(page.getByText(/^Not usable yet/)).toHaveCount(0)
  })

  test('customize › advanced: hosts suggested from the name and the address, set by the person', async ({ page }) => {
    const name = `GitHub ${Date.now()}`
    await page.goto('settings/customize?tab=connectors')
    await page.getByRole('button', { name: /Add connector/ }).click()
    const form = page.getByRole('dialog')
    await form.getByLabel('Name').fill(name)
    await expect(rows(form).first().getByLabel('Label')).toHaveValue('GitHub token')
    await rows(form).first().getByLabel('Value', { exact: true }).fill('ghp-test')
    await addRow(form, 'Mirror URL', 'https://git.example.org/api')

    await form.getByRole('button', { name: 'Advanced' }).click()
    const hosts = form.getByLabel('Where its secrets may go')
    await expect(hosts).toHaveValue('')
    await form.getByRole('button', { name: /^Add api\.github\.com/ }).click()
    await expect(hosts).toHaveValue('api.github.com, github.com, uploads.github.com, git.example.org')
    await hosts.fill('https://API.github.com/v3, github.com')
    await form.getByRole('button', { name: 'Save' }).click()

    await card(page, name).getByRole('button', { name: 'Edit' }).click()
    await form.getByRole('button', { name: 'Advanced' }).click()
    await expect(form.getByLabel('Where its secrets may go')).toHaveValue('api.github.com, github.com')
  })

  test('old addresses land where their content went', async ({ page }) => {
    await page.goto('connectors')
    await expect(page).toHaveURL(/\/settings\/customize\?tab=connectors$/)
    await page.goto('settings?tab=models')
    await expect(page).toHaveURL(/\/settings\/customize\?tab=models$/)
    await page.goto('api-keys')
    await expect(page).toHaveURL(/\/settings$/)
    await page.goto('plugins')
    await expect(page).toHaveURL(/\/settings$/)
    await page.goto('connection')
    await expect(page).toHaveURL(/\/settings\/customize$/)
  })
})
