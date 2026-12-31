/**
 * Shoots the showcase pages of the throwaway stack, in both themes, into
 * <out>/<theme>/<name>.png. Started by run.sh, which has the stack up.
 */
import { mkdirSync, readFileSync } from 'fs'
import { join } from 'path'
import { chromium } from 'playwright'
import { CHATS, WEBHOOK, seed } from './seed.mjs'

const out = process.argv[2]
const api = process.env.E2E_API
// localhost, as an install on your own machine: a webhook's address is in a picture.
const base = `http://localhost:${process.env.E2E_WEB_PORT}`

// The pictures take place on the last Tuesday gone by, at 09:12: the greeting, the
// dates and "2h ago" are then the same whenever this runs.
const now = new Date()
now.setUTCDate(now.getUTCDate() - (((now.getUTCDay() + 4) % 7) + 1))
now.setUTCHours(9, 12, 0, 0)

const login = await fetch(`${api}/api/auth/login`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: readFileSync(process.env.E2E_CREDENTIALS, 'utf8'),
})
if (!login.ok) throw new Error(`login failed: ${login.status}`)
const { token } = await login.json()

// The model list, asked while only Claude is connected: with an OpenRouter key the
// backend would fetch OpenRouter's, over the network and with a key that is not one.
const models = await (await fetch(`${api}/api/models`, { headers: { Authorization: `Bearer ${token}` } })).json()
const gemini = { id: 'google/gemini-3.8-flash', name: 'Google: Gemini 3.8 Flash', desc: '', kind: 'text', inputs: ['text'], outputs: ['text'] }
Object.assign(models, {
  provider: 'both', gateway: [gemini], models: [...models.anthropic, gemini], allowCustom: true,
  connected: ['claude-subscription', 'openrouter'],
})

seed(process.env.SHOWCASE_STATE, now.getTime() / 1000)

/** name, route, and what has to be on screen before the shutter. */
const PAGES = [
  ['home', '/', (p) => p.getByText('Two things need you today')],
  ['chat', `/c/${CHATS.chat}`, (p) => p.getByText('Shall I change that')],
  ['app', `/c/${CHATS.app}`, (p) => p.frameLocator('iframe[title="App preview"]').getByText('Next 7 days')],
  ['image', `/c/${CHATS.image}`, (p) => p.getByAltText('A pixel art desert island at sunset')],
  ['connectors', '/settings/customize?tab=connectors', (p) => p.getByText('PocketBase')],
  ['crons', '/routines', (p) => p.getByText('weekly-digest')],
  ['webhooks', `/routines?edit=${WEBHOOK}`, (p) => p.getByTestId('routine-edit').getByText('/api/hooks/')],
  ['connection', '/settings/customize', (p) => p.getByText('Google: Gemini 3.8 Flash')],
]

const browser = await chromium.launch({
  executablePath: process.env.E2E_CHROMIUM || '/usr/bin/chromium',
  // Without site isolation: an app's frame, on an origin of its own, is otherwise drawn
  // at half the resolution of the page around it.
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-site-isolation-trials'],
})
let failed = false
for (const theme of ['dark', 'light']) {
  mkdirSync(join(out, theme), { recursive: true })
  const context = await browser.newContext({
    viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2,
    colorScheme: theme, locale: 'en-GB', timezoneId: 'UTC',
  })
  await context.clock.setFixedTime(now)
  await context.addInitScript(([t, theme, origin]) => {
    if (location.origin !== origin) return // an app's frame
    localStorage.setItem('token', t)
    localStorage.setItem('jarvis-theme', theme)
  }, [token, theme, base])
  await context.route('**/api/models', (route) => route.fulfill({ json: models }))

  for (const [name, path, ready] of PAGES) {
    const page = await context.newPage()
    page.on('pageerror', (e) => { failed = true; console.error(`  ${theme}/${name}: ${e.message}`) })
    page.on('response', (r) => { if (r.status() >= 400) { failed = true; console.error(`  ${theme}/${name}: ${r.status()} ${new URL(r.url()).pathname}`) } })
    await page.goto(base + path)
    await ready(page).first().waitFor({ timeout: 20_000 })
    await page.waitForLoadState('networkidle')
    await page.waitForTimeout(1000) // the entrance animations
    await page.screenshot({ path: join(out, theme, `${name}.png`) })
    console.log(`  ${theme}/${name}`)
    await page.close()
  }
  await context.close()
}
await browser.close()
if (failed) process.exit(1)
