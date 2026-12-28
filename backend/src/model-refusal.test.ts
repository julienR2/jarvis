// Unit tests for choosing a model nothing connected can run: routines and the
// starting models refuse it, whoever asks, and leave what is already set alone.
// Run: npm --prefix backend test
import { test, after, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Fastify from 'fastify'

const root = mkdtempSync(join(tmpdir(), 'jarvis-model-refusal-'))
Object.assign(process.env, {
  SECRETS_PATH: join(root, 'secrets.json'), DB_PATH: join(root, 'jarvis.db'), WORKSPACE_DIR: root,
  ENGINE_URL: 'http://engine.invalid', INTERNAL_SECRET: 'made-up-internal',
})

const { setModelAccess, writeSecrets } = await import('./secrets.js')
const { getDb, initDb } = await import('./db.js')
const { defaultModel } = await import('./models.js')
const { authRoutes } = await import('./routes/auth.js')
const { cronRoutes } = await import('./routes/crons.js')
const { internalRoutes } = await import('./routes/internal.js')
const { webhookRoutes } = await import('./routes/webhooks.js')

initDb()
const app = Fastify()
app.decorate('authenticate', async () => {})
await app.register(authRoutes, { prefix: '/auth' })
await app.register(cronRoutes, { prefix: '/crons' })
await app.register(webhookRoutes, { prefix: '/webhooks' })
await app.register(internalRoutes, { prefix: '/internal' })
after(async () => { await app.close(); rmSync(root, { recursive: true, force: true }) })
beforeEach(() => { writeSecrets({ modelAccess: { 'claude-api-key': { key: 'fake' } } }) })

const GPT = 'openai/gpt-5.6'
const REFUSED = /^Nothing connected can run openai\/gpt-5\.6\./

async function call(method: 'POST' | 'PATCH' | 'PUT', url: string, payload: object) {
  const res = await app.inject({ method, url, payload, headers: { 'x-internal-secret': 'made-up-internal' } })
  return { status: res.statusCode, body: res.json() }
}

for (const [table, extra] of [['crons', { schedule: '0 0 1 1 *' }], ['webhooks', {}]] as const) {
  // Disabled: nothing is left scheduled when the tests end.
  const routine = (name: string, model?: string | null) => ({ name, prompt: 'x', enabled: false, model, ...extra })
  const count = () => getDb().prepare(`SELECT count(*) FROM ${table}`).pluck().get()

  test(`${table}: from the interface`, async () => {
    const before = count()
    const no = await call('POST', `/${table}`, routine('ui', GPT))
    assert.equal(no.status, 400)
    assert.match(no.body.error, REFUSED)
    assert.equal(count(), before)

    const { body: made } = await call('POST', `/${table}`, routine('ui', 'opus'))
    assert.equal((await call('PATCH', `/${table}/${made.id}`, { model: GPT })).status, 400)

    setModelAccess('openrouter', 'fake')
    assert.equal((await call('PATCH', `/${table}/${made.id}`, { model: GPT })).body.model, GPT)
    // Its access goes: it keeps its model, and can still be edited.
    setModelAccess('openrouter', null)
    const renamed = await call('PATCH', `/${table}/${made.id}`, { name: 'ui-2', model: GPT })
    assert.deepEqual([renamed.status, renamed.body.name, renamed.body.model], [200, 'ui-2', GPT])
  })

  test(`${table}: from the agent`, async () => {
    const no = await call('POST', `/internal/${table}`, routine('agent', GPT))
    assert.equal(no.status, 400)
    assert.match(no.body.error, REFUSED)
    assert.equal((await call('POST', `/internal/${table}`, routine('agent', null))).status, 200)
    assert.equal((await call('POST', `/internal/${table}`, { name: 'agent', model: GPT })).status, 400)
    assert.equal((await call('POST', `/internal/${table}`, { name: 'agent', model: 'sonnet' })).status, 200)
  })

  test(`${table}: with nothing connected, the default is not refused`, async () => {
    writeSecrets({ modelAccess: {} })
    assert.equal((await call('POST', `/${table}`, routine('early', 'opus'))).status, 200)
  })
}

test('starting models: only on an access that is connected', async () => {
  for (const patch of [{ gatewayModel: GPT }, { provider: 'gateway' }]) {
    assert.equal((await call('PUT', '/auth/connection/defaults', patch)).status, 400)
  }
  assert.equal(defaultModel(), 'opus')
  assert.equal((await call('PUT', '/auth/connection/defaults', { anthropicModel: 'sonnet' })).status, 200)
  setModelAccess('openrouter', 'fake')
  assert.equal((await call('PUT', '/auth/connection/defaults', { provider: 'gateway', gatewayModel: GPT })).status, 200)
  assert.equal(defaultModel(), GPT)
})
