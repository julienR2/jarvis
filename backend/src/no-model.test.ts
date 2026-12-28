// Unit tests for an install with no model connected: what first-run setup is
// told, and what a message gets instead of the CLI's "Please run /login".
// Run: npm --prefix backend test
import { test, after, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Fastify from 'fastify'

const root = mkdtempSync(join(tmpdir(), 'jarvis-no-model-'))
Object.assign(process.env, {
  SECRETS_PATH: join(root, 'secrets.json'), DB_PATH: join(root, 'jarvis.db'), WORKSPACE_DIR: root, ENGINE_URL: 'http://engine.invalid',
})

const { setModelAccess, writeSecrets } = await import('./secrets.js')
const { getDb, initDb } = await import('./db.js')
const { authRoutes } = await import('./routes/auth.js')
const { modelRoutes } = await import('./routes/models.js')
const { processMessage } = await import('./routes/conversations.js')
const { getRun, startRun } = await import('./runs.js')

const asked: string[] = []
const realFetch = globalThis.fetch
globalThis.fetch = (async (url: string) => {
  asked.push(url)
  throw new Error('engine down')
}) as typeof fetch

initDb()
getDb().prepare("INSERT INTO users (id, email, password_hash) VALUES (1, 'someone@example.com', 'x')").run()
const app = Fastify()
app.decorate('authenticate', async () => {})
await app.register(authRoutes, { prefix: '/auth' })
await app.register(modelRoutes)
after(async () => { globalThis.fetch = realFetch; await app.close(); rmSync(root, { recursive: true, force: true }) })
beforeEach(() => { writeSecrets({ modelAccess: {} }); asked.length = 0 })

let n = 0
/** Sends a message for a run, and returns what the chat says and how the run ended. */
async function send(model: string) {
  const id = `chat-${++n}`
  getDb().prepare('INSERT INTO conversations (id, title) VALUES (?, ?)').run(id, 'A chat')
  const conv = getDb().prepare('SELECT * FROM conversations WHERE id = ?').get(id) as any
  const run = startRun({ kind: 'cron', sourceId: 'c', sourceName: 'Routine', conversationId: id })
  processMessage(id, conv, 'Hello', [], { model, runId: run.id })
  await new Promise((r) => setTimeout(r, 20))
  const { content } = getDb().prepare("SELECT content FROM messages WHERE conversation_id = ? AND type = 'error'").get(id) as { content: string }
  return { content, run: getRun(run.id)! }
}

test('any connected access counts, whichever its kind', async () => {
  const says = async () => [(await app.inject('/auth/setup-status')).json().hasModel, (await app.inject('/api/models')).json().connected.length > 0]
  assert.deepEqual(await says(), [false, false])
  for (const kind of ['claude-subscription', 'claude-api-key'] as const) {
    setModelAccess(kind, 'fake')
    assert.deepEqual(await says(), [true, true])
    setModelAccess(kind, null)
  }
  setModelAccess('openrouter', 'fake')
  assert.equal((await app.inject('/auth/setup-status')).json().hasModel, true)
})

test('a message says what to do, without starting anything, and its run is closed', async () => {
  const { content, run } = await send('opus')
  assert.match(content, /^No model is connected yet\. Connect one in Settings/)
  assert.deepEqual([run.status, run.error], ['error', content])
  assert.deepEqual(asked, [])

  setModelAccess('claude-api-key', 'fake')
  assert.match((await send('openai/gpt-5.6')).content, /^Nothing connected can run openai\/gpt-5\.6\./)
})

test('a run whose turn could not start is closed too', async () => {
  setModelAccess('claude-subscription', 'fake')
  const { content, run } = await send('opus')
  assert.equal(content, 'Failed to start Claude: engine down')
  assert.deepEqual([run.status, run.error], ['error', content])
})
