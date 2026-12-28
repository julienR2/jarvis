import type { Page } from '@playwright/test'
import { test, expect, signIn } from '../helpers'

/**
 * The first-run flow's "Connect a model" step, at phone width, on a server that
 * has nothing connected yet. What the backend answers is played here, key test
 * included; accounts.spec.ts goes through the real one.
 *
 * E2E_SHOTS=<dir> also writes a picture of each state.
 */
const NAMES = { anthropic: 'Claude subscription', anthropicKey: 'Claude API key', gateway: 'OpenRouter' }
type Mode = keyof typeof NAMES
const REFUSED = 'Anthropic refused this key (401 invalid x-api-key).'

/** Plays the connection routes, and returns what was sent to them. */
async function freshServer(page: Page) {
  const connected = new Set<Mode>()
  const sent: Array<{ mode: Mode; credential: string }> = []
  await page.route('**/api/auth/setup-status', (route) => route.fulfill({ json: { needsSetup: false, hasModel: connected.size > 0 } }))
  await page.route('**/api/auth/connection', (route) => {
    if (route.request().method() === 'POST') {
      const body = route.request().postDataJSON()
      sent.push(body)
      if (body.credential.includes('refused')) return route.fulfill({ status: 400, json: { error: REFUSED, verificationFailed: true } })
      connected.add(body.mode)
      return route.fulfill({ json: { ok: true, busy: [] } })
    }
    const status = (mode: Mode) => ({
      configured: connected.has(mode),
      credentialHint: connected.has(mode) ? 'made-up…-key' : '',
      defaultModel: mode === 'gateway' ? 'google/gemini-3.8-flash' : 'opus',
      inUse: connected.has(mode) && !(mode === 'anthropicKey' && connected.has('anthropic')),
    })
    return route.fulfill({ json: { anthropic: status('anthropic'), anthropicKey: status('anthropicKey'), gateway: status('gateway'), defaultProvider: 'anthropic' } })
  })
  return sent
}

const tile = (page: Page, mode: Mode) => page.getByTestId(`access-${mode}`)
const shot = async (page: Page, name: string) => {
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/${name}.png`, animations: 'disabled' })
}

async function openStep(page: Page) {
  await page.goto('onboarding')
  await page.getByRole('button', { name: 'Get started' }).click()
  await expect(page.getByRole('heading', { name: 'Connect a model' })).toBeVisible()
  await expect(tile(page, 'anthropic')).toBeVisible()
}

async function connect(page: Page, mode: Mode, credential: string) {
  await tile(page, mode).getByRole('button', { name: NAMES[mode] }).click()
  await tile(page, mode).getByRole('textbox', { name: NAMES[mode] }).fill(credential)
  await tile(page, mode).getByRole('button', { name: 'Verify and save' }).click()
}

test.describe('onboarding › connect a model', () => {
  let sent: Awaited<ReturnType<typeof freshServer>>
  test.beforeEach(async ({ page }) => {
    await signIn(page)
    await page.setViewportSize({ width: 390, height: 844 })
    sent = await freshServer(page)
    await openStep(page)
  })

  test('three tiles, closed, in order; one opens on its field and where to get the value', async ({ page }) => {
    await expect(page.locator('[data-testid^=access-]')).toHaveText([/^Claude subscription/, /^Claude API key/, /^OpenRouter/])
    await expect(page.getByRole('textbox')).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Continue' })).toHaveCount(0)
    await shot(page, '1-tiles')
    await tile(page, 'anthropic').getByRole('button').click()
    await expect(page.getByRole('textbox')).toHaveCount(1)
    await expect(tile(page, 'anthropic')).toContainText('claude setup-token')
    await shot(page, '2-tile-open')
  })

  for (const mode of Object.keys(NAMES) as Mode[]) {
    test(`${NAMES[mode]}: connects, and the flow can go on`, async ({ page }) => {
      await connect(page, mode, 'made-up-key')
      await expect(tile(page, mode)).toContainText('Connected · made-up…-key')
      expect(sent).toEqual([{ mode, credential: 'made-up-key' }])
      await expect(page.getByRole('textbox')).toHaveCount(0)
      await expect(page.getByRole('button', { name: 'Continue' })).toBeVisible()
      await expect(page.getByRole('button', { name: 'Skip for now' })).toHaveCount(0)
      await shot(page, `4-connected-${mode}`)
    })
  }

  test('several can be connected, then a first chat opens', async ({ page }) => {
    await connect(page, 'anthropic', 'made-up-token')
    await expect(tile(page, 'anthropic')).toContainText('Connected')
    await connect(page, 'gateway', 'made-up-key')
    await expect(tile(page, 'gateway')).toContainText('Connected')
    expect(sent.map((s) => s.mode)).toEqual(['anthropic', 'gateway'])
    await page.getByRole('button', { name: 'Continue' }).click()
    await expect(page).toHaveURL(/\/c\/[0-9a-f-]{36}$/)
  })

  test('a refused key says why, stays in its field, and connects nothing', async ({ page }) => {
    await connect(page, 'anthropicKey', 'refused-key')
    await expect(tile(page, 'anthropicKey').getByRole('alert')).toHaveText(REFUSED)
    await expect(page.getByRole('textbox')).toHaveValue('refused-key')
    await expect(page.getByRole('button', { name: 'Continue' })).toHaveCount(0)
    await shot(page, '3-refused')
  })

  test('on a short screen the whole step can be scrolled to', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 420 })
    for (const mode of ['anthropic', 'gateway'] as const) await tile(page, mode).getByRole('button').click()
    const heading = page.getByRole('heading', { name: 'Connect a model' })
    await heading.scrollIntoViewIfNeeded()
    expect((await heading.boundingBox())!.y).toBeGreaterThanOrEqual(0)
    await page.getByRole('button', { name: 'Skip for now' }).scrollIntoViewIfNeeded()
    await expect(page.getByRole('button', { name: 'Skip for now' })).toBeInViewport()
  })

  test('skipped: the composer says no model is connected and leads to Settings', async ({ page }) => {
    await page.route('**/api/models', (route) => route.fulfill({ json: { provider: 'anthropic', models: [], anthropic: [], gateway: [], default: 'opus', connected: false } }))
    await page.getByRole('button', { name: 'Skip for now' }).click()
    await expect(page.getByTestId('no-model')).toBeVisible()
    await expect(page.getByTitle('Model', { exact: true })).toHaveCount(0)
    await shot(page, '5-skipped-composer')
    await page.getByRole('link', { name: 'Connect one in Settings' }).click()
    await expect(page).toHaveURL(/\/settings\/customize$/)
    await expect(tile(page, 'anthropic')).toBeVisible()
    await shot(page, '6-settings')
  })
})
