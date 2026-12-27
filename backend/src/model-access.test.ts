// Unit tests for the model accesses: which kind serves an id (model-access.ts),
// what the first start makes of an older secrets.json (model-access-migration.ts),
// the defaults (models.ts), and what the engine and the gateway are given
// (secrets.ts). Run: npm --prefix backend test
import { test, after, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const root = mkdtempSync(join(tmpdir(), 'jarvis-access-'))
process.env.SECRETS_PATH = join(root, 'secrets.json')
const VARS = ['CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN']
for (const name of VARS) delete process.env[name]

const { accessFor, kindsFor, OPENROUTER_URL } = await import('./model-access.js')
const { BACKUP_PATH, migrateModelAccess } = await import('./model-access-migration.js')
const { connectedKinds, ENGINE_CREDENTIALS_PATH, modelAccess, readSecrets, SECRETS_PATH, setModelAccess, writeSecrets } = await import('./secrets.js')
const { defaultKind, defaultModel, defaultSubagentModel, fastModel, makeDefault, setStartModel, startModel } = await import('./models.js')

const CLAUDE = 'claude-subscription'
const OLD_CLAUDE = { claudeOauthToken: 'fake-claude' }
const OLD_OPENROUTER = { providerBaseUrl: 'https://openrouter.ai/api', providerAuthToken: 'fake-router' }
const NEW_CLAUDE = { [CLAUDE]: { key: 'fake-claude' } }
const NEW_OPENROUTER = { openrouter: { key: 'fake-router' } }

const old = (secrets: object) => writeFileSync(SECRETS_PATH, JSON.stringify(secrets), { mode: 0o600 })
/** Migrate from this file; what is left of it, without the fields that are not ours. */
function migrated(secrets: object): Record<string, unknown> {
  old({ jwt: 'j', oneApiKey: 'one', ...secrets })
  migrateModelAccess()
  const { jwt, oneApiKey, ...rest } = readSecrets()
  assert.deepEqual([jwt, oneApiKey], ['j', 'one'])
  return rest
}

let warned: string[] = []
const warn = console.warn
console.warn = (line: string) => { warned.push(line) }
beforeEach(() => {
  for (const file of readdirSync(root)) rmSync(join(root, file), { recursive: true })
  for (const name of VARS) delete process.env[name]
  warned = []
})
after(() => { console.warn = warn; rmSync(root, { recursive: true, force: true }) })

test('the three copies of the rule are the same', () => {
  const read = (path: string) => readFileSync(join(import.meta.dirname, '../..', path), 'utf8')
  const rule = read('backend/src/model-access.ts')
  assert.equal(read('engine/src/model-access.ts'), rule)
  assert.equal(read('frontend/src/lib/modelAccess.ts'), rule)
  // The gateway is a file of its own too.
  assert.ok(read('accounts/gateway.mjs').includes(`'${OPENROUTER_URL}'`))
})

test('the shape of an id and what is connected decide which access serves it', () => {
  const both = [CLAUDE, 'openrouter'] as const
  for (const id of ['opus', 'claude-opus-5-6', null, undefined, '']) assert.equal(accessFor(id, both), CLAUDE)
  for (const id of ['openai/gpt-5.6', 'anthropic/claude-opus-5', '~anthropic/claude-opus-latest', 'google/gemini:free']) {
    assert.equal(accessFor(id, both), 'openrouter')
    assert.equal(accessFor(id, [CLAUDE]), null)
  }
  assert.equal(accessFor('opus', ['openrouter']), null)
  assert.equal(accessFor('opus', []), null)
  // Reserved: nothing connects these yet.
  assert.equal(accessFor('openai:gpt-5.6', both), null)
  assert.equal(accessFor('opus', ['claude-key', CLAUDE]), CLAUDE)
  assert.equal(accessFor('opus', ['claude-key']), 'claude-key')
  assert.deepEqual(kindsFor('openai:gpt-5.6'), ['chatgpt', 'openai'])
})

test('migration: nothing', () => {
  // A first start: no file at all, so nothing to keep.
  migrateModelAccess()
  assert.deepEqual(readSecrets(), { modelAccess: {} })
  assert.ok(!existsSync(BACKUP_PATH))
  rmSync(SECRETS_PATH)
  assert.deepEqual(migrated({}), { modelAccess: {} })
  assert.equal(defaultModel(), 'opus')
})

test('migration: a subscription only', () => {
  assert.deepEqual(migrated(OLD_CLAUDE), { modelAccess: NEW_CLAUDE })
  assert.deepEqual(migrated({ ...OLD_CLAUDE, defaultModelAnthropic: 'sonnet' }), { modelAccess: NEW_CLAUDE, defaultModel: 'sonnet' })
})

test('migration: OpenRouter only', () => {
  assert.deepEqual(migrated(OLD_OPENROUTER), { modelAccess: NEW_OPENROUTER })
  assert.equal(defaultModel(), 'google/gemini-3.8-flash')
  assert.deepEqual(migrated({ ...OLD_OPENROUTER, defaultModelGateway: 'openai/gpt-5.6' }),
    { modelAccess: NEW_OPENROUTER, startModels: { openrouter: 'openai/gpt-5.6' } })
  assert.equal(defaultModel(), 'openai/gpt-5.6')
})

test('migration: both, and which one new chats start on', () => {
  const both = { ...OLD_CLAUDE, ...OLD_OPENROUTER, defaultModelAnthropic: 'sonnet', defaultModelGateway: 'openai/gpt-5.6' }
  const modelAccess = { ...NEW_CLAUDE, ...NEW_OPENROUTER }
  for (const defaultProvider of [undefined, 'anthropic']) {
    assert.deepEqual(migrated({ ...both, defaultProvider }),
      { modelAccess, defaultModel: 'sonnet', startModels: { openrouter: 'openai/gpt-5.6' } })
  }
  assert.deepEqual(migrated({ ...both, defaultProvider: 'gateway' }),
    { modelAccess, defaultModel: 'openai/gpt-5.6', startModels: { [CLAUDE]: 'sonnet' } })
  assert.deepEqual([defaultModel(), startModel(CLAUDE)], ['openai/gpt-5.6', 'sonnet'])
  assert.deepEqual(migrated({ ...OLD_CLAUDE, ...OLD_OPENROUTER, defaultProvider: 'gateway' }),
    { modelAccess, defaultModel: 'google/gemini-3.8-flash' })
})

test('migration: from the environment only, then no longer read from it', () => {
  process.env.CLAUDE_CODE_OAUTH_TOKEN = 'fake-claude'
  process.env.ANTHROPIC_BASE_URL = 'https://openrouter.ai/api/'
  process.env.ANTHROPIC_AUTH_TOKEN = 'fake-router'
  assert.deepEqual(migrated({}), { modelAccess: { ...NEW_CLAUDE, ...NEW_OPENROUTER } })
  setModelAccess(CLAUDE, null)
  migrateModelAccess()
  assert.deepEqual(connectedKinds(), ['openrouter'])
})

test('migration: what was in use wins, the environment for Claude and the file for the provider', () => {
  process.env.CLAUDE_CODE_OAUTH_TOKEN = 'env-claude'
  process.env.ANTHROPIC_BASE_URL = 'https://proxy.example'
  process.env.ANTHROPIC_AUTH_TOKEN = 'env-router'
  assert.deepEqual(migrated({ ...OLD_CLAUDE, ...OLD_OPENROUTER }),
    { modelAccess: { [CLAUDE]: { key: 'env-claude' }, ...NEW_OPENROUTER } })
})

test('migration: a provider that is not OpenRouter is kept aside, unused, and said', () => {
  for (const baseUrl of ['https://llm.example/v1', 'https://eu.openrouter.ai/api', 'https://openrouter.ai.example', 'nonsense']) {
    warned = []
    assert.deepEqual(migrated({
      ...OLD_CLAUDE, providerBaseUrl: baseUrl, providerAuthToken: 'fake-other', defaultProvider: 'gateway', defaultModelGateway: 'x/y',
    }), { modelAccess: NEW_CLAUDE, unsupportedProvider: { baseUrl, key: 'fake-other', model: 'x/y' } })
    assert.equal(warned.length, 1)
    assert.doesNotMatch(warned[0], /fake-other/)
    assert.equal(defaultModel(), 'opus')
    assert.doesNotMatch(readFileSync(ENGINE_CREDENTIALS_PATH, 'utf8'), /fake-other/)
  }
})

test('migration: a default that was a local model goes back to the builtin one', () => {
  assert.deepEqual(migrated({ ...OLD_CLAUDE, defaultModelAnthropic: 'local:gemma', defaultModelGateway: 'local:hf.co/org/gemma' }), { modelAccess: NEW_CLAUDE })
})

test('migration: once, and the file as it was stays next to it', () => {
  const before = JSON.stringify({ jwt: 'j', ...OLD_CLAUDE, ...OLD_OPENROUTER })
  writeFileSync(SECRETS_PATH, before)
  chmodSync(SECRETS_PATH, 0o400)
  migrateModelAccess()
  assert.equal(readFileSync(BACKUP_PATH, 'utf8'), before)
  assert.equal(statSync(BACKUP_PATH).mode & 0o777, 0o400)
  assert.equal(statSync(SECRETS_PATH).mode & 0o777, 0o600)

  // Already migrated: nothing changes, not even with old fields put back.
  const now = { ...readSecrets(), claudeOauthToken: 'stray' }
  writeSecrets(now)
  rmSync(BACKUP_PATH)
  migrateModelAccess()
  assert.deepEqual(readSecrets(), now)
  assert.ok(!existsSync(BACKUP_PATH))
})

test('each kind keeps its starting model while the other is the default', () => {
  writeSecrets({ modelAccess: { ...NEW_CLAUDE, ...NEW_OPENROUTER } })
  assert.deepEqual([defaultKind(), defaultModel()], [CLAUDE, 'opus'])
  setStartModel('openrouter', 'openai/gpt-5.6')
  setStartModel(CLAUDE, 'claude-sonnet-4-6')
  assert.deepEqual([defaultModel(), startModel('openrouter')], ['sonnet', 'openai/gpt-5.6'])
  makeDefault('openrouter')
  assert.deepEqual([defaultKind(), defaultModel(), startModel(CLAUDE)], ['openrouter', 'openai/gpt-5.6', 'sonnet'])
  assert.deepEqual([defaultSubagentModel(), fastModel()].map((id) => id.split('/')[0]), ['anthropic', 'anthropic'])
  assert.doesNotMatch(defaultSubagentModel('opus'), /\//)

  // Forgotten, new chats go to what is left; back, it is the default again.
  setModelAccess('openrouter', null)
  assert.deepEqual([defaultKind(), defaultModel()], [CLAUDE, 'sonnet'])
  setModelAccess('openrouter', 'fake-router')
  assert.equal(defaultModel(), 'openai/gpt-5.6')
  setStartModel('openrouter', null)
  assert.equal(defaultModel(), 'google/gemini-3.8-flash')
  makeDefault(CLAUDE)
  assert.equal(defaultModel(), 'sonnet')
})

test('the engine gets the keys, or with a gateway only the kinds that are connected', () => {
  writeSecrets({ internal: 'i', modelAccess: { ...NEW_CLAUDE, openrouter: { key: '' }, chatgpt: { key: 'later' } } })
  assert.deepEqual(modelAccess(), NEW_CLAUDE)
  const { connected, modelAccess: keys } = JSON.parse(readFileSync(ENGINE_CREDENTIALS_PATH, 'utf8'))
  assert.deepEqual([connected, keys], [[CLAUDE], NEW_CLAUDE])
  assert.ok(!existsSync(join(root, 'gateway')))

  // Read once, at import: another process.
  execFileSync(process.execPath, [...process.execArgv, '--input-type=module', '-e',
    `(await import(${JSON.stringify(join(import.meta.dirname, 'secrets.ts'))})).syncEngineCredentials()`,
  ], { env: { ...process.env, MODEL_GATEWAY_URL: 'http://gateway:3129' } })
  const mirror = readFileSync(ENGINE_CREDENTIALS_PATH, 'utf8')
  assert.deepEqual(JSON.parse(mirror).connected, [CLAUDE])
  assert.doesNotMatch(mirror, /fake-|modelAccess/)
  assert.deepEqual(JSON.parse(readFileSync(join(root, 'gateway/credentials.json'), 'utf8')), NEW_CLAUDE)
})
