// Unit tests for what is left of local models (private.ts, db.ts): rows set to
// one go back to the default once, and the chats one answered in stay closed
// to the agent.
// Run: npm --prefix backend test
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const root = mkdtempSync(join(tmpdir(), 'jarvis-private-'))
Object.assign(process.env, {
  WORKSPACE_DIR: join(root, 'workspace'), DB_PATH: join(root, 'data/jarvis.db'), SECRETS_PATH: join(root, 'data/secrets.json'), ENGINE_URL: 'http://127.0.0.1:1',
})

const { connectorApp, agent } = await import('./__fixtures__/connector-app.js')
const { getDb, initDb } = await import('./db.js')
const { readSecrets, writeSecrets } = await import('./secrets.js')
const { defaultModel, resolveModel } = await import('./models.js')
const { isPrivateConversation } = await import('./private.js')
const { generateTitle } = await import('./titles.js')
const app = await connectorApp()
after(async () => { await app.close(); rmSync(root, { recursive: true, force: true }) })

const chat = (id: string, model: string | null) =>
  getDb().prepare(`INSERT INTO conversations (id, title, model, last_read_at, notify) VALUES (?, ?, ?, unixepoch(), 'auto')`).run(id, `Chat ${id}`, model)
const say = (id: string, conv: string, role: string, model: string, text: string) =>
  getDb().prepare('INSERT INTO messages (id, conversation_id, role, content, result, model) VALUES (?, ?, ?, ?, ?, ?)')
    .run(id, conv, role, text, role === 'assistant' ? text : null, model)
const modelOf = (table: string, id: string) => getDb().prepare(`SELECT model FROM ${table} WHERE id = ?`).pluck().get(id)
const get = async (url: string) => app.inject({ method: 'GET', url: `/internal${url}`, headers: agent })

test('what was set to a local model goes back to the default, once', () => {
  chat('old', 'local:hf.co/org/gemma')
  say('m1', 'old', 'user', 'local:hf.co/org/gemma', 'a heron on the pond')
  say('m2', 'old', 'assistant', 'local:hf.co/org/gemma', 'the heron answers')
  chat('claude', 'opus')
  chat('gateway', 'openai/gpt-5.6')
  getDb().prepare(`INSERT INTO crons (id, name, schedule, prompt, model) VALUES ('c', 'c', '0 0 * * *', 'x', 'local:gemma')`).run()
  getDb().prepare(`INSERT INTO webhooks (id, name, token, prompt, model) VALUES ('w', 'w', 't', 'x', 'local:gemma')`).run()
  writeSecrets({ ...readSecrets(), defaultModelAnthropic: 'local:gemma', defaultModelGateway: 'openai/gpt-5.6' })
  getDb().pragma('user_version = 7')

  initDb()
  assert.equal(modelOf('conversations', 'old'), null)
  assert.equal(modelOf('crons', 'c'), null)
  assert.equal(modelOf('webhooks', 'w'), null)
  assert.equal(modelOf('conversations', 'claude'), 'opus')
  assert.equal(modelOf('conversations', 'gateway'), 'openai/gpt-5.6')
  assert.equal(readSecrets().defaultModelAnthropic, undefined)
  assert.equal(readSecrets().defaultModelGateway, 'openai/gpt-5.6')
  assert.equal(defaultModel(), 'opus')
  assert.match(resolveModel(null), /^claude-opus-/)
  // The messages are as they were.
  assert.equal(modelOf('messages', 'm2'), 'local:hf.co/org/gemma')

  const before = getDb().prepare('SELECT * FROM conversations ORDER BY id').all()
  initDb()
  assert.deepEqual(getDb().prepare('SELECT * FROM conversations ORDER BY id').all(), before)
})

test('a chat a local model answered in stays closed to the agent', async () => {
  assert.ok(isPrivateConversation('old'))
  assert.ok(!isPrivateConversation('claude'))
  const listed = (await get('/conversations?limit=200')).json().map((c: { id: string }) => c.id)
  assert.ok(listed.includes('claude') && !listed.includes('old'))
  assert.equal((await get('/conversations/old')).statusCode, 404)
  assert.equal((await get('/conversations/old/messages')).statusCode, 404)
  const found = (await get('/search?q=heron')).json()
  assert.deepEqual(found.messages, [])
  // Nor is its transcript sent anywhere to name it.
  assert.equal(await generateTitle('old', 'opus'), null)

  // Going on in it with Claude does not open it.
  say('m3', 'old', 'user', 'claude-opus-5-6', 'and now?')
  assert.equal((await get('/conversations/old/messages')).statusCode, 404)
})
