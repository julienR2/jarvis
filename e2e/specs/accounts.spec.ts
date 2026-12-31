import { test, expect, openConversation, newChatButton, listEveryChat } from '../helpers'
import type { APIRequestContext, Page } from '@playwright/test'

/**
 * Accounts through the router (router/): a sign-up gets a backend of its own
 * and sees nothing of the fixtures' account, on the same browser or through the
 * API.
 *
 * "The fixtures' account" is the e2e user, whose backend has the fixtures. The
 * stack has ONE spare backend, so one sign-up succeeds per run: the tests run in
 * order in one worker, and any of them can get the account again by logging in
 * (`newAccountToken`), so a failure in one does not take the others with it.
 *
 * Sign-ins go through the form: `signIn` plants the token before every page
 * load, which would undo a logout.
 */
test.describe.configure({ mode: 'default' })

const EMAIL = 'newcomer@accounts.test'
const PASSWORD = 'a-long-enough-password'
const OWN_CHAT = 'Newcomer only chat'
const DRAFT = 'a half-written thought from the first account'

const FIXTURE_CHAT = 'Markdown showcase'
const FIXTURE_CHAT_ID = '00000000-0000-4000-8000-000000000001'
const FIXTURE_CHATS = [FIXTURE_CHAT, 'Activity steps', 'Morning brief', 'Fixture app', 'Trip idea', 'House sale']
// As the sidebar draws them: without their emoji.
const FIXTURE_SECTIONS = ['Fixtures', 'Daily', 'Projects']

let signedUpToken: string | undefined

const api = (path: string) => `${process.env.E2E_API}${path}`
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` })
const composer = (page: Page) => page.getByPlaceholder('How can I help you today?')

async function newAccountToken(request: APIRequestContext): Promise<string> {
  if (signedUpToken) return signedUpToken
  const data = { email: EMAIL, password: PASSWORD }
  let res = await request.post(api('/api/auth/login'), { data })
  if (!res.ok()) res = await request.post(api('/api/auth/signup'), { data })
  expect(res.status(), 'the new account can be reached').toBe(200)
  const { token } = await res.json()
  expect((await request.post(api('/api/auth/complete-onboarding'), { headers: bearer(token) })).ok()).toBe(true)
  return (signedUpToken = token)
}

async function conversations(request: APIRequestContext, token: string, base = process.env.E2E_API): Promise<Array<{ id: string; title: string }>> {
  const res = await request.get(`${base}/api/conversations`, { headers: bearer(token) })
  expect(res.status()).toBe(200)
  return res.json()
}

/** The new account's own chat, made once, with the call the UI makes. */
async function ownChat(request: APIRequestContext, token: string): Promise<string> {
  const found = (await conversations(request, token)).find((c) => c.title === OWN_CHAT)
  if (found) return found.id
  const res = await request.post(api('/api/conversations'), { headers: bearer(token), data: { title: OWN_CHAT } })
  expect(res.ok()).toBe(true)
  return (await res.json()).id
}

async function logIn(page: Page, email: string, password: string): Promise<void> {
  await page.getByPlaceholder('Email').fill(email)
  await page.getByPlaceholder('Password', { exact: true }).fill(password)
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page).not.toHaveURL(/\/login/)
}

async function logOut(page: Page): Promise<void> {
  await page.goto('settings')
  await page.getByRole('button', { name: 'Log out' }).click()
  await expect(page).toHaveURL(/\/login$/)
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible()
  expect(await page.evaluate(() => localStorage.getItem('token'))).toBeNull()
}

async function expectNoFixtures(page: Page): Promise<void> {
  for (const text of [...FIXTURE_CHATS, ...FIXTURE_SECTIONS]) {
    await expect(page.getByText(text), `"${text}" belongs to the fixtures' account`).toHaveCount(0)
  }
}

test.describe('accounts', () => {
  test('signing up from the login page opens an empty account', async ({ page }) => {
    await page.goto('login')
    await page.getByRole('button', { name: 'Create an account' }).click()
    await page.getByPlaceholder('Email').fill(EMAIL)
    await page.getByPlaceholder('Password (min 8 characters)').fill(PASSWORD)
    await page.getByPlaceholder('Confirm password').fill(PASSWORD)
    const setupStatus = page.waitForResponse((r) => r.url().endsWith('/api/auth/setup-status') && /\/onboarding$/.test(page.url()))
    await page.getByRole('button', { name: 'Create account' }).click()

    await expect(page).toHaveURL(/\/onboarding$/)
    expect(await (await setupStatus).json()).toEqual({ needsSetup: false, hasModel: false })
    signedUpToken = (await page.evaluate(() => localStorage.getItem('token'))) ?? undefined
    expect(signedUpToken).toBeTruthy()

    await page.getByRole('button', { name: /get started/i }).click()
    await expect(page.getByText('Connect a model')).toBeVisible()
    const list = page.waitForResponse((r) => new URL(r.url()).pathname.endsWith('/api/conversations') && r.request().method() === 'GET')
    await page.getByRole('button', { name: 'Skip for now' }).click()

    expect(await (await list).json()).toEqual([])
    await expect(newChatButton(page)).toBeVisible()
    await expect(page).not.toHaveURL(/\/(onboarding|login)/)
    await expect(page.getByTestId('no-model')).toBeVisible()
    // Let the sidebar draw what it fetched before looking for what it must not.
    await page.waitForLoadState('networkidle', { timeout: 3_000 }).catch(() => {})
    await expectNoFixtures(page)
  })

  test('through the API, neither account reaches the other', async ({ request }) => {
    const mine = await newAccountToken(request)
    const theirs = process.env.E2E_TOKEN!

    const before = await conversations(request, mine)
    expect(before.filter((c) => FIXTURE_CHATS.some((t) => c.title.includes(t)) || c.id === FIXTURE_CHAT_ID)).toEqual([])
    expect((await request.get(api(`/api/conversations/${FIXTURE_CHAT_ID}`), { headers: bearer(mine) })).status()).toBe(404)
    expect((await conversations(request, theirs)).map((c) => c.id)).toContain(FIXTURE_CHAT_ID)

    const id = await ownChat(request, mine)
    expect((await conversations(request, mine)).map((c) => c.id)).toContain(id)
    for (const base of [process.env.E2E_API, process.env.E2E_DEFAULT_BACKEND]) {
      const list = await conversations(request, theirs, base)
      expect(list.map((c) => c.id)).toContain(FIXTURE_CHAT_ID)
      expect(list.filter((c) => c.id === id || c.title === OWN_CHAT)).toEqual([])
    }
    expect((await request.get(api(`/api/conversations/${id}`), { headers: bearer(theirs) })).status()).toBe(404)

    const direct = await request.get(`${process.env.E2E_DEFAULT_BACKEND}/api/conversations`, { headers: bearer(mine) })
    expect(direct.status()).toBe(401)
  })

  test('a taken email is refused with the reason shown', async ({ browser, baseURL, request }) => {
    await newAccountToken(request)
    // A page of its own: the shared guard fails a test on any 4xx, and here
    // the 409s are the point. Same checks, with those allowed.
    const context = await browser.newContext({ baseURL })
    const page = await context.newPage()
    const problems: string[] = []
    const refusals: number[] = []
    page.on('pageerror', (e) => problems.push(`uncaught: ${e.message}`))
    page.on('console', (m) => {
      if (m.type() === 'error' && !/Failed to load resource|Cross-Origin-Opener-Policy|\[vite\]/.test(m.text())) problems.push(m.text())
    })
    page.on('response', (r) => {
      const path = new URL(r.url()).pathname
      if (r.status() === 409 && path.endsWith('/api/auth/signup')) refusals.push(r.status())
      else if (r.status() >= 400) problems.push(`${r.status()} ${path}`)
    })

    for (const email of [EMAIL, process.env.E2E_EMAIL!]) {
      await page.goto('login')
      await page.getByRole('button', { name: 'Create an account' }).click()
      await page.getByPlaceholder('Email').fill(email)
      await page.getByPlaceholder('Password (min 8 characters)').fill('another-password-1')
      await page.getByPlaceholder('Confirm password').fill('another-password-1')
      await page.getByRole('button', { name: 'Create account' }).click()
      await expect(page.locator('.text-danger')).toHaveText('This email cannot be used to sign up')
      await expect(page).toHaveURL(/\/login$/)
      expect(await page.evaluate(() => localStorage.getItem('token'))).toBeNull()
    }
    expect(refusals).toEqual([409, 409])
    expect(problems).toEqual([])
    await context.close()
  })

  test('switching accounts in one browser carries nothing across', async ({ page, request }) => {
    const mine = await newAccountToken(request)
    await ownChat(request, mine)

    await listEveryChat(page)
    await page.goto('login')
    await logIn(page, process.env.E2E_EMAIL!, process.env.E2E_PASSWORD!)
    for (const section of FIXTURE_SECTIONS) await expect(page.locator('aside').getByText(section).first()).toBeVisible()
    await openConversation(page, FIXTURE_CHAT)
    await composer(page).fill(DRAFT)
    await expect.poll(() => page.evaluate(() => localStorage.getItem('composer-drafts'))).toContain(DRAFT)
    await logOut(page)

    await logIn(page, EMAIL, PASSWORD)
    await expect(page.locator('aside').getByText(OWN_CHAT)).toBeVisible()
    await expectNoFixtures(page)
    await openConversation(page, OWN_CHAT)
    await expect(composer(page)).toHaveValue('')
    await expect(page.getByText(DRAFT)).toHaveCount(0)
    expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain(DRAFT)
    await logOut(page)

    await logIn(page, process.env.E2E_EMAIL!, process.env.E2E_PASSWORD!)
    await expect(page.locator('aside').getByText(FIXTURE_CHAT)).toBeVisible()
    await expect(page.getByText(OWN_CHAT)).toHaveCount(0)
    await openConversation(page, FIXTURE_CHAT)
    // Logging out dropped the draft, by design (lib/accountState).
    await expect(composer(page)).toHaveValue('')
  })

  test('the same account can log out and back in; /internal is closed', async ({ page, request }) => {
    const mine = await newAccountToken(request)
    await ownChat(request, mine)

    await page.goto('login')
    for (let round = 0; round < 2; round++) {
      await logIn(page, EMAIL, PASSWORD)
      await expect(page.locator('aside').getByText(OWN_CHAT)).toBeVisible()
      await expectNoFixtures(page)
      await logOut(page)
    }

    for (const path of ['/internal/anything', '/%69nternal/anything']) {
      expect((await request.get(api(path), { headers: bearer(mine) })).status(), path).toBe(404)
      expect((await request.post(api(path), { data: {} })).status(), path).toBe(404)
    }
  })

  test('connecting a model from onboarding, after skipping it', async ({ page, request }) => {
    const mine = await newAccountToken(request)
    const id = await ownChat(request, mine)
    await page.goto('login')
    await logIn(page, EMAIL, PASSWORD)

    // Without one, a message gets an answer that says what to do.
    await page.goto(`c/${id}`)
    await expect(page.getByTestId('no-model')).toBeVisible()
    await composer(page).fill('Anyone there?')
    await composer(page).press('Enter')
    await expect(page.getByText('No model is connected yet.')).toBeVisible()

    await page.goto('onboarding')
    await page.getByRole('button', { name: /get started/i }).click()
    const tile = page.getByTestId('access-anthropic')
    await tile.getByRole('button').click()
    const connect = async (token: string) => {
      await tile.getByRole('textbox').fill(token)
      await tile.getByRole('button', { name: 'Verify and save' }).click()
    }
    await connect('refused-token')
    await expect(tile.getByRole('alert')).toHaveText('Invalid bearer token')
    await connect('made-up-token')
    await expect(tile).toContainText('Connected')
    await page.goto(`c/${id}`)
    await expect(composer(page)).toBeVisible()
    await expect(page.getByTitle('Model', { exact: true })).toBeVisible()
    await expect(page.getByTestId('no-model')).toHaveCount(0)

    // Connected: the step is not asked again.
    expect(await (await request.get(api('/api/auth/setup-status'), { headers: bearer(mine) })).json()).toEqual({ needsSetup: false, hasModel: true })
  })

  // Here for the account: other specs sign in as the fixtures' user meanwhile.
  test('changing the password from Settings', async ({ page, request }) => {
    const mine = await newAccountToken(request)
    const changed = 'another-long-password'
    const change = async (current: string) => {
      await page.getByPlaceholder('Current password').fill(current)
      await page.getByPlaceholder('New password (min 8 characters)').fill(changed)
      await page.getByPlaceholder('Confirm new password').fill(changed)
      await page.getByRole('button', { name: 'Change', exact: true }).click()
    }
    await page.goto('login')
    await logIn(page, EMAIL, PASSWORD)
    await page.goto('settings')
    try {
      await change('definitely-not-it')
      await expect(page.getByText('Current password is incorrect')).toBeVisible()
      await change(PASSWORD)
      await expect(page.getByText('Password changed.')).toBeVisible()
      await logOut(page)
      await logIn(page, EMAIL, changed)
      await expect(newChatButton(page)).toBeVisible()
    } finally {
      await request.post(api('/api/auth/password'), { headers: bearer(mine), data: { currentPassword: changed, newPassword: PASSWORD } })
    }
    expect((await request.post(api('/api/auth/login'), { data: { email: EMAIL, password: PASSWORD } })).status()).toBe(200)
  })
})
