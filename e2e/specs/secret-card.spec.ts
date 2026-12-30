import { readFileSync } from 'fs'
import { dirname, join } from 'path'
import { test, expect, signIn } from '../helpers'

/**
 * A secret Jarvis asks for (its request_secrets tool), typed in the chat's card.
 * The request and what is typed go through the real backend. Only the parked
 * prompt is made up, and its answer intercepted: no engine holds one here.
 */
const API = process.env.E2E_DEFAULT_BACKEND!
const CHAT = '00000000-0000-4000-8000-000000000001'
const VALUE = 'typed-in-the-card-0123456789'

test('a secret is typed in the card, and nothing the agent gets holds it', async ({ page }) => {
  const person = { authorization: `Bearer ${process.env.E2E_TOKEN}` }
  const { internal } = JSON.parse(readFileSync(join(dirname(process.env.E2E_CREDENTIALS!), 'secrets.json'), 'utf8'))
  const agent = { 'x-internal-secret': internal }
  // Hidden from Jarvis: here, without CONNECTOR_SECRETS=swap, it reads the others.
  const made = await page.request.post(`${API}/api/connectors`, { headers: person, data: {
    name: `Weather API ${Date.now()}`, hideValues: true,
    fields: [{ label: 'Service URL', value: 'https://api.example.org', type: 'text' }, { label: 'API key', value: '', type: 'password' }],
    proxy: { baseUrlField: 'SERVICE_URL', authHeader: { name: 'Authorization', valueField: 'API_KEY', prefix: 'Bearer ' } },
  } })
  const { id, name } = await made.json()
  const ask = () => page.request.post(`${API}/internal/connectors/${id}/secrets`, { headers: agent, data: { fields: ['API_KEY'], reason: 'To read the forecast' } })
  expect((await ask()).ok()).toBe(true)

  await signIn(page)
  const question = {
    request_id: 'ask_secret', session_key: CHAT, run_id: null, tool_name: 'mcp__jarvis__request_secrets',
    input: { connector: id, fields: ['API_KEY'], reason: 'To read the forecast' }, asked_at: Math.floor(Date.now() / 1000),
  }
  // Both ways the page learns of the chat: alone, and in the list, which a refetch
  // (another test's event) would otherwise put back without the question.
  const pending_question = JSON.stringify(question)
  await page.route(new RegExp(`/api/conversations(/${CHAT})?(\\?.*)?$`), async (route) => {
    if (route.request().method() !== 'GET') return route.fallback()
    const response = await route.fetch()
    const body = await response.json()
    const json = Array.isArray(body)
      ? body.map((c) => (c.id === CHAT ? { ...c, pending_question } : c))
      : { ...body, pending_question }
    await route.fulfill({ response, json })
  })
  const answers: unknown[] = []
  await page.route('**/conversations/*/answer', (route) => {
    answers.push(route.request().postDataJSON())
    return route.fulfill({ json: { answered: true } })
  })
  await page.goto(`c/${CHAT}`)

  const card = page.getByTestId('secrets-request')
  await expect(card).toContainText(`For ${name}.`)
  await expect(card).toContainText('Jarvis says: “To read the forecast”')
  await expect(card).toContainText("Jarvis won't see it. Sent only to api.example.org.")
  await expect(page.getByPlaceholder(/never the secret itself/)).toBeVisible()
  const field = card.getByLabel('API key')
  await expect(field).toHaveAttribute('type', 'password')
  await expect(card.getByRole('button', { name: 'Save' })).toBeDisabled()
  await field.fill(VALUE)
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT })
  await card.getByRole('button', { name: 'Save' }).click()

  // The answer that goes to the engine, and is kept, says only that it is done.
  await expect.poll(() => answers).toEqual([{ request_id: 'ask_secret', behavior: 'allow' }])
  const saved = await (await page.request.get(`${API}/api/connectors/${id}`, { headers: person })).json()
  expect(saved.fields[1].value).toBe(VALUE)
  const seen = [
    await page.request.get(`${API}/internal/connectors/${id}`, { headers: agent }),
    await page.request.get(`${API}/internal/connectors`, { headers: agent }),
    await page.request.get(`${API}/api/conversations/${CHAT}`, { headers: person }),
    await ask(), // filled: refused
  ]
  expect(seen.map((r) => r.status())).toEqual([200, 200, 200, 400])
  for (const r of seen) expect(await r.text()).not.toContain(VALUE)
})
