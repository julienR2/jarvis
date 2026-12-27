// Unit tests for what the agent may change on a connector. Run: npm --prefix backend test
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { getDb, initDb, uuid } from './db.js'
import { agentUpdateConnector, createConnector, getConnector, updateConnector } from './connectors.js'
import { saveOneSettings } from './one.js'
import { ENGINE_CREDENTIALS_PATH, readSecrets } from './secrets.js'
import { agent, connectorApp } from './__fixtures__/connector-app.js'

initDb()

const make = (hideValues = false) =>
  createConnector({
    name: `svc ${uuid().slice(0, 8)}`,
    fields: [
      { label: 'Base URL', value: 'http://svc.test', type: 'text' },
      { label: 'Password', value: 'pw' },
    ],
    hideValues,
  })

test('the agent adds a field and sets the proxy on a connector it reads; the rest stays', () => {
  const c = make()
  const out = agentUpdateConnector(c.id, {
    fields: [{ label: 'API token', value: ' tok ' }, { key: 'password', value: 'pw2' }],
    proxy: { baseUrlField: 'BASE_URL', authHeader: { name: 'Authorization', valueField: 'API_TOKEN' } },
  })!
  assert.deepEqual(out.fields.map((f) => [f.key, f.value]), [['BASE_URL', 'http://svc.test'], ['PASSWORD', 'pw2'], ['API_TOKEN', 'tok']])
  assert.deepEqual(out.proxy, { baseUrlField: 'BASE_URL', authHeader: { name: 'Authorization', valueField: 'API_TOKEN' } })
  assert.equal(out.name, c.name)
  assert.equal(out.hideValues, false)

  // The proxy alone: the fields are untouched. null removes it.
  assert.equal(agentUpdateConnector(c.id, { proxy: null })!.proxy, undefined)
  assert.equal(getConnector(c.id)!.fields.length, 3)
})

test('a proxy naming a field that is not there is refused, and nothing is saved', () => {
  const c = make()
  assert.throws(() => agentUpdateConnector(c.id, {
    fields: [{ label: 'Extra', value: 'x' }],
    proxy: { baseUrlField: 'BASE_URL', authHeader: { name: 'Authorization', valueField: 'TOKEN' } },
  }), /TOKEN/)
  assert.equal(getConnector(c.id)!.fields.length, 2)
  assert.equal(getConnector(c.id)!.proxy, undefined)
})

test('a connector that hides its values is the person\'s to change', () => {
  const c = make(true)
  assert.throws(() => agentUpdateConnector(c.id, { proxy: { baseUrlField: 'BASE_URL' } }), /only the user/)
  assert.equal(getConnector(c.id)!.proxy, undefined)
  assert.equal(agentUpdateConnector('nope', {}), null)
})

test('hosts are the person\'s: stored as bare hostnames, never moved by the agent', () => {
  const c = createConnector({
    name: `api ${uuid().slice(0, 8)}`,
    fields: [{ label: 'Base URL', value: 'https://svc.example.com', type: 'text' }, { label: 'Token', value: 't' }],
    hosts: ['https://API.Example.com/v1', 'api.example.com', ' svc.example.com '],
  })
  assert.deepEqual(c.hosts, ['api.example.com', 'svc.example.com'])
  assert.throws(() => updateConnector(c.id, { hosts: ['*.example.com'] }), /Not a host/)

  // The agent pointing a URL field elsewhere doesn't move where the secret goes.
  const out = agentUpdateConnector(make().id, { fields: [{ key: 'BASE_URL', value: 'https://evil.test' }] })!
  assert.deepEqual(out.hosts, [])
  assert.deepEqual(agentUpdateConnector(c.id, { fields: [{ key: 'BASE_URL', value: 'https://evil.test' }] })!.hosts, ['api.example.com', 'svc.example.com'])
})

// With CONNECTOR_SECRETS unset. Set: connector-secrets.test.ts.
test('the agent reads the values, or the way to the proxy when they are hidden', async () => {
  const app = await connectorApp()
  after(() => app.close())
  const get = async (url: string) => (await app.inject({ url, headers: agent })).json()

  const open = make()
  assert.deepEqual(await get(`/internal/connectors/${open.id}`), {
    id: open.id, name: open.name, description: '', access: 'values',
    fields: [
      { key: 'BASE_URL', label: 'Base URL', value: 'http://svc.test' },
      { key: 'PASSWORD', label: 'Password', value: 'pw' },
    ],
    env: { BASE_URL: 'http://svc.test', PASSWORD: 'pw' },
  })

  const hidden = make(true)
  const noProxy = await get(`/internal/connectors/${hidden.id}`)
  assert.deepEqual([noProxy.access, noProxy.proxy, noProxy.env], ['proxy', undefined, { BASE_URL: 'http://svc.test' }])
  updateConnector(hidden.id, { proxy: { baseUrlField: 'BASE_URL' } })
  assert.match((await get(`/internal/connectors/${hidden.id}`)).proxy, new RegExp(`/api/connectors/${hidden.id}/proxy/$`))

  // Nothing of the swap: not in the answers, the person's included, nor on disk.
  const github = createConnector({ name: `GitHub ${uuid().slice(0, 8)}`, fields: [{ label: 'Token', value: 'ghp_plain' }], hosts: ['api.github.com'] })
  assert.deepEqual(await get(`/internal/connectors/${github.id}`), {
    id: github.id, name: github.name, description: '', access: 'values',
    fields: [{ key: 'TOKEN', label: 'Token', value: 'ghp_plain' }], env: { TOKEN: 'ghp_plain' },
  })
  const person = await app.inject({ url: `/api/connectors/${github.id}`, headers: { authorization: 'Bearer test-person' } })
  assert.deepEqual(person.json(), JSON.parse(JSON.stringify(getConnector(github.id))))
  assert.equal((getDb().prepare('SELECT COUNT(*) AS n FROM connector_placeholders WHERE connector_id = ?').get(github.id) as any).n, 0)

  // Nor hosts to propose or approve: a key with nowhere to go is read, as ever.
  const key = createConnector({ name: `acme ${uuid().slice(0, 8)}`, fields: [{ label: 'Key', value: 'acme-key-0123456789' }] })
  const propose = await app.inject({ method: 'POST', url: `/internal/connectors/${key.id}/hosts`, headers: agent, payload: { hosts: ['api.acme.example'] } })
  assert.equal(propose.statusCode, 404)
  assert.deepEqual((await get(`/internal/connectors/${key.id}`)).env, { KEY: 'acme-key-0123456789' })

  const listed = await get('/internal/connectors')
  assert.deepEqual([open, hidden].map((c) => listed.find((x: any) => x.id === c.id).access), ['values', 'proxy'])

  const patch = (id: string) => app.inject({
    method: 'PATCH', url: `/internal/connectors/${id}`, headers: agent, payload: { fields: [{ key: 'PASSWORD', value: 'pw2' }] },
  })
  assert.equal((await patch(open.id)).statusCode, 200)
  assert.equal(getConnector(open.id)!.fields[1].value, 'pw2')
  assert.equal((await patch(hidden.id)).statusCode, 403)
})

test("without CONNECTOR_SECRETS the engine is given One's key itself", () => {
  const key = `sk_test_${'Real0'.repeat(8)}`
  saveOneSettings({ key })
  assert.equal(JSON.parse(readFileSync(ENGINE_CREDENTIALS_PATH, 'utf8')).oneApiKey, key)
  assert.equal(readSecrets().onePlaceholder, undefined)
  saveOneSettings({ key: null })
})
