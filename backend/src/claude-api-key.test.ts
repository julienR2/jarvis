// Unit tests for the Claude API key as a model access: it comes second to the
// subscription, everywhere (models, engine environment, Settings), and it is
// tested before it is saved. Anthropic is a stub. Run: npm --prefix backend test
import { test, after, afterEach, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Fastify from 'fastify'

const root = mkdtempSync(join(tmpdir(), 'jarvis-claude-key-'))
Object.assign(process.env, {
  SECRETS_PATH: join(root, 'secrets.json'), DB_PATH: join(root, 'jarvis.db'), ENGINE_URL: 'http://engine.invalid',
})

const { accessFor } = await import('./model-access.js')
const { ENGINE_CREDENTIALS_PATH, modelAccess, setModelAccess, writeSecrets } = await import('./secrets.js')
const { defaultKind, defaultModel, makeDefault, setStartModel, startModel } = await import('./models.js')
const { initDb } = await import('./db.js')
const { authRoutes } = await import('./routes/auth.js')
const { modelRoutes } = await import('./routes/models.js')

const SUBSCRIPTION = 'claude-subscription'
const API_KEY = 'claude-api-key'
// In two parts: whole, GitHub takes it for a real one.
const KEY = 'sk-ant-' + 'api03-made-up_key'
const TOKEN = 'sk-ant-' + 'oat01-made-up_token'

// Anthropic, and the engine's /recycle, which any change calls.
let asked: { url: string; headers: Record<string, string> }[] = []
let anthropic: () => Response = () => Response.json({ data: [] })
const realFetch = globalThis.fetch
globalThis.fetch = (async (url: string, init: { headers: Record<string, string> }) => {
  if (url.startsWith('http://engine.invalid/')) return Response.json({ recycled: [], busy: [] })
  asked.push({ url, headers: init.headers })
  return anthropic()
}) as typeof fetch

initDb()
const app = Fastify()
app.decorate('authenticate', async () => {})
await app.register(authRoutes, { prefix: '/auth' })
await app.register(modelRoutes)

const save = (credential: string) => app.inject({ method: 'POST', url: '/auth/connection', payload: { mode: 'anthropicKey', credential } })
const connection = async () => (await app.inject('/auth/connection')).json()

beforeEach(() => { writeSecrets({ modelAccess: {} }) })
afterEach(() => { asked = []; anthropic = () => Response.json({ data: [] }) })
after(async () => { globalThis.fetch = realFetch; await app.close(); rmSync(root, { recursive: true, force: true }) })

/** What the engine gives the CLI for a model, from the file the backend wrote for it. */
function cliEnv(model: string, gateway = ''): Record<string, string> {
  const shared = join(import.meta.dirname, '../../engine/src/shared.ts')
  const out = execFileSync(process.execPath, [...process.execArgv, '--input-type=module', '-e',
    `console.log(JSON.stringify((await import(${JSON.stringify(shared)})).providerEnv(${JSON.stringify(model)})))`,
  ], { env: { ...process.env, SECRETS_PATH: ENGINE_CREDENTIALS_PATH, MODEL_GATEWAY_URL: gateway } })
  return JSON.parse(String(out))
}

test('subscription first, API key second', () => {
  for (const connected of [[SUBSCRIPTION, API_KEY], [API_KEY, SUBSCRIPTION]] as const) {
    assert.equal(accessFor('opus', connected), SUBSCRIPTION)
    assert.equal(accessFor(null, connected), SUBSCRIPTION)
  }
  assert.equal(accessFor('opus', [API_KEY, 'openrouter']), API_KEY)
  assert.equal(accessFor('openai/gpt-5.6', [API_KEY]), null)

  setModelAccess(API_KEY, KEY)
  assert.equal(defaultKind(), API_KEY)
  setModelAccess(SUBSCRIPTION, TOKEN)
  assert.equal(defaultKind(), SUBSCRIPTION)
  setModelAccess(SUBSCRIPTION, null)
  assert.equal(defaultKind(), API_KEY)
})

test('new chats fall back to Claude, by the same rule, when the default is no longer connected', () => {
  writeSecrets({ modelAccess: { [API_KEY]: { key: KEY }, [SUBSCRIPTION]: { key: TOKEN } }, defaultModel: 'openai/gpt-5.6' })
  assert.equal(defaultKind(), SUBSCRIPTION)
})

test('both Claude accesses share one starting model', () => {
  writeSecrets({ modelAccess: { [API_KEY]: { key: KEY }, openrouter: { key: 'fake-router' } } })
  setStartModel(API_KEY, 'sonnet')
  assert.deepEqual([defaultModel(), startModel(SUBSCRIPTION)], ['sonnet', 'sonnet'])
  // Already on Claude: nothing to change.
  makeDefault(API_KEY)
  assert.equal(defaultModel(), 'sonnet')
  makeDefault('openrouter')
  setStartModel(API_KEY, 'haiku')
  assert.deepEqual([startModel(SUBSCRIPTION), startModel(API_KEY)], ['haiku', 'haiku'])
  makeDefault(API_KEY)
  assert.deepEqual([defaultKind(), defaultModel()], [API_KEY, 'haiku'])
})

test('the CLI gets one credential, in the variable of its kind', () => {
  const credentials = (env: Record<string, string>) =>
    [env.CLAUDE_CODE_OAUTH_TOKEN, env.ANTHROPIC_API_KEY, env.ANTHROPIC_AUTH_TOKEN, env.ANTHROPIC_BASE_URL]
  setModelAccess(API_KEY, KEY)
  assert.deepEqual(credentials(cliEnv('opus')), ['', KEY, '', ''])
  setModelAccess(SUBSCRIPTION, TOKEN)
  assert.deepEqual(credentials(cliEnv('opus')), [TOKEN, '', '', ''])
  setModelAccess('openrouter', 'fake-router')
  assert.deepEqual(credentials(cliEnv('openai/gpt-5.6')), ['', '', 'fake-router', 'https://openrouter.ai/api'])
})

test('with a gateway the CLI gets a placeholder, and the route of its kind', () => {
  const gateway = 'http://gateway:3129'
  setModelAccess(API_KEY, KEY)
  const alone = cliEnv('opus', gateway)
  assert.deepEqual([alone.CLAUDE_CODE_OAUTH_TOKEN, alone.ANTHROPIC_BASE_URL], ['', `${gateway}/claude-api-key`])
  assert.ok(alone.ANTHROPIC_API_KEY)
  assert.doesNotMatch(JSON.stringify(alone), /made-up/)
  setModelAccess(SUBSCRIPTION, TOKEN)
  const both = cliEnv('opus', gateway)
  assert.deepEqual([both.ANTHROPIC_API_KEY, both.ANTHROPIC_BASE_URL], ['', `${gateway}/claude-subscription`])
  assert.ok(both.CLAUDE_CODE_OAUTH_TOKEN)
  assert.doesNotMatch(JSON.stringify(both), /made-up/)
})

test("the agent's own tools get the OpenRouter key, or with a gateway a placeholder and its route", () => {
  const tools = (gateway?: string) => {
    const env = cliEnv('opus', gateway)
    return [env.OPENROUTER_API_KEY, env.OPENROUTER_BASE_URL]
  }
  const gateway = 'http://gateway:3129'
  setModelAccess(SUBSCRIPTION, TOKEN)
  assert.deepEqual(tools(), ['', ''])
  assert.deepEqual(tools(gateway), ['', ''])
  setModelAccess('openrouter', 'fake-router')
  assert.deepEqual(tools(), ['fake-router', ''])
  assert.deepEqual(tools(gateway), ['held-by-the-gateway', `${gateway}/openrouter/v1`])
  assert.doesNotMatch(JSON.stringify(cliEnv('opus', gateway)), /fake-router/)
})

test('Settings: a key that works is saved, shown shortened, and can be removed', async () => {
  assert.equal((await save(` ${KEY} `)).statusCode, 200)
  assert.deepEqual(asked.map((r) => r.url), ['https://api.anthropic.com/v1/models?limit=1'])
  assert.equal(asked[0].headers['x-api-key'], KEY)
  assert.equal(asked[0].headers.Authorization, undefined)
  assert.deepEqual(modelAccess(), { [API_KEY]: { key: KEY } })

  const alone = await connection()
  assert.ok(!JSON.stringify(alone).includes(KEY))
  assert.deepEqual([alone.anthropicKey.configured, alone.anthropicKey.inUse, alone.anthropic.inUse, alone.defaultProvider], [true, true, false, 'anthropic'])
  assert.ok((await app.inject('/api/models')).json().anthropic.length > 0)

  setModelAccess(SUBSCRIPTION, TOKEN)
  const both = await connection()
  assert.deepEqual([both.anthropicKey.configured, both.anthropicKey.inUse, both.anthropic.inUse], [true, false, true])

  assert.equal((await app.inject({ method: 'DELETE', url: '/auth/connection/anthropicKey' })).statusCode, 200)
  assert.deepEqual(modelAccess(), { [SUBSCRIPTION]: { key: TOKEN } })
})

test('Settings: a wrong key, and a key nobody could check, are not saved and not confused', async () => {
  const refused = async (credential: string) => {
    const res = await save(credential)
    assert.equal(res.statusCode, 400)
    assert.deepEqual(modelAccess(), {})
    assert.ok(!res.body.includes(credential))
    return res.json().error as string
  }
  // Another kind of key, or a cut paste: Anthropic is not even asked.
  for (const other of [TOKEN, 'sk-ant-' + 'admin01-made-up', 'sk-or-made-up', `${KEY}…`]) {
    assert.match(await refused(other), /not a Claude API key/)
  }
  assert.deepEqual(asked, [])

  anthropic = () => Response.json({ type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } }, { status: 401 })
  assert.equal(await refused(KEY), 'Anthropic refused this key (401 invalid x-api-key).')
  anthropic = () => new Response('<html>', { status: 503 })
  assert.equal(await refused(KEY), 'Anthropic could not check the key (503). Try again later.')
  anthropic = () => { throw new TypeError('fetch failed', { cause: new Error('getaddrinfo ENOTFOUND api.anthropic.com') }) }
  assert.match(await refused(KEY), /^Could not reach api\.anthropic\.com, so the key was not checked: getaddrinfo/)
})
