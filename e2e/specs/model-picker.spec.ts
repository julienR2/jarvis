import type { Page } from '@playwright/test'
import { test, expect, signIn } from '../helpers'

/**
 * The model picker, at phone width: what it offers is what the connected
 * accesses can run. The catalogue is played here, but for the chat whose access
 * is gone: the throwaway stack has a Claude subscription only, so that one is
 * the real answer.
 *
 * E2E_SHOTS=<dir> also writes a picture of each state.
 */
const CHAT = 'c/00000000-0000-4000-8000-000000000001'
const CLAUDE = [
  { id: 'opus', name: 'Opus', version: '5.6', desc: 'Most capable' },
  { id: 'sonnet', name: 'Sonnet', version: '5.6', desc: 'Best mix of speed and intelligence' },
]
const ROUTED = [
  { id: 'google/gemini-3.8-flash', name: 'Gemini 3.8 Flash', desc: '1000k context', kind: 'text', effort: false },
  { id: 'openai/gpt-5.6', name: 'GPT-5.6', desc: '400k context', kind: 'text', effort: false },
]

async function catalogue(page: Page, connected: string[], { listed = true } = {}) {
  const anthropic = connected.some((k) => k.startsWith('claude')) ? CLAUDE : []
  const gateway = connected.includes('openrouter') && listed ? ROUTED : []
  await page.route('**/api/models', (route) => route.fulfill({ json: {
    anthropic, gateway, models: [...anthropic, ...gateway], connected,
    default: anthropic.length ? 'opus' : 'google/gemini-3.8-flash',
  } }))
}

const trigger = (page: Page) => page.getByRole('main').getByTitle('Model', { exact: true })
const menu = (page: Page) => page.locator('[data-popover]')
const more = (page: Page) => menu(page).getByText(/^More models/)
const shot = async (page: Page, name: string) => {
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/${name}.png`, animations: 'disabled' })
}

test.describe('model picker', () => {
  test.beforeEach(async ({ page }) => {
    await signIn(page)
    await page.setViewportSize({ width: 390, height: 844 })
  })

  test('with Claude and OpenRouter: one group each, nothing left to connect', async ({ page }) => {
    await catalogue(page, ['claude-subscription', 'openrouter'])
    await page.goto(CHAT)
    await trigger(page).click()
    await expect(menu(page).getByText('Claude', { exact: true })).toBeVisible()
    await expect(menu(page).getByText('OpenRouter', { exact: true })).toBeVisible()
    await expect(more(page)).toHaveCount(0)
    await shot(page, '1-both')
    await menu(page).getByRole('button', { name: /2 models on OpenRouter/ }).click()
    await page.getByRole('button', { name: /GPT-5\.6/ }).click()
    await expect(trigger(page)).toHaveText('GPT-5.6')
    await expect(trigger(page)).toHaveAttribute('aria-invalid', 'false')
  })

  for (const kind of ['claude-subscription', 'claude-api-key']) {
    test(`with ${kind} only: Claude's models, flat, and OpenRouter to connect`, async ({ page }) => {
      await catalogue(page, [kind])
      await page.goto(CHAT)
      await trigger(page).click()
      await expect(menu(page).getByRole('button')).toHaveText([/^Opus/, /^Sonnet/])
      await expect(menu(page).getByText('Claude', { exact: true })).toHaveCount(0)
      await expect(more(page)).toHaveText('More models: connect OpenRouter in Settings')
      await shot(page, `2-${kind}`)
      await more(page).getByRole('link').click()
      await expect(page).toHaveURL(/\/settings\/customize$/)
      await expect(menu(page)).toHaveCount(0)
    })
  }

  test('with OpenRouter only: no Claude model, and Claude to connect', async ({ page }) => {
    await catalogue(page, ['openrouter'])
    await page.goto(CHAT)
    await trigger(page).click()
    await expect(menu(page).getByRole('button')).toHaveText([/^Gemini 3\.8 Flash/])
    await expect(more(page)).toHaveText('More models: connect Claude in Settings')
    await shot(page, '3-openrouter')
  })

  test("when OpenRouter's list can't be had, a chat on it is not called unrunnable", async ({ page }) => {
    await catalogue(page, ['openrouter'], { listed: false })
    await page.goto(CHAT)
    await expect(trigger(page)).toHaveText('gemini-3.8-flash')
    await trigger(page).click()
    await expect(menu(page)).toContainText("OpenRouter's models can't be listed right now.")
    await expect(page.getByTestId('model-stranded')).toHaveCount(0)
  })

  test('a chat whose model lost its access says so, keeps it, and takes another', async ({ page, request }) => {
    const headers = { Authorization: `Bearer ${process.env.E2E_TOKEN}` }
    const api = `${process.env.E2E_API}/api/conversations`
    const { id } = await (await request.post(api, { headers, data: { title: 'e2e stranded model' } })).json()
    await request.post(`${api}/${id}/messages`, { headers, data: { content: 'Hello', model: 'openai/gpt-5.6' } })

    await page.goto(`c/${id}`)
    await expect(page.getByText(/^Nothing connected can run openai\/gpt-5\.6\./)).toBeVisible()
    await expect(trigger(page)).toHaveText('gpt-5.6')
    await expect(trigger(page)).toHaveAttribute('aria-invalid', 'true')
    await trigger(page).click()
    await expect(page.getByTestId('model-stranded')).toHaveText('Nothing connected can run gpt-5.6. Pick another model.')
    await shot(page, '4-no-access')
    await menu(page).getByRole('button', { name: /^Sonnet/ }).click()
    await expect(trigger(page)).toHaveText(/^Sonnet/)
    await expect(trigger(page)).toHaveAttribute('aria-invalid', 'false')
    await request.delete(`${api}/${id}`, { headers })
  })

  test("a routine's picker is the same one", async ({ page }) => {
    await catalogue(page, ['claude-api-key'])
    await page.goto('routines')
    await page.getByTestId('routine-row').getByText('fixture-hook', { exact: true }).click()
    await page.getByTestId('routine-edit').getByTitle('Model', { exact: true }).click()
    await expect(more(page)).toHaveText('More models: connect OpenRouter in Settings')
    await expect(menu(page).getByRole('button', { name: /^Sonnet/ })).toBeVisible()
  })
})
