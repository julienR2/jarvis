// Unit tests for what the agent may change on a connector. Run: npm --prefix backend test
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { initDb, uuid } from './db.js'
import { agentUpdateConnector, createConnector, getConnector, updateConnector } from './connectors.js'
import { maskedVars } from './agent-sandbox.js'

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

test('hosts are the person\'s: stored as bare hostnames, and what masks a connector', () => {
  const c = createConnector({
    name: `api ${uuid().slice(0, 8)}`,
    fields: [{ label: 'Base URL', value: 'https://svc.example.com', type: 'text' }, { label: 'Token', value: 't' }],
    hosts: ['https://API.Example.com/v1', 'api.example.com', ' svc.example.com '],
  })
  assert.deepEqual(c.hosts, ['api.example.com', 'svc.example.com'])
  assert.deepEqual(maskedVars([c]).get(`${c.id}/TOKEN`)?.hosts, ['api.example.com', 'svc.example.com'])
  assert.throws(() => updateConnector(c.id, { hosts: ['*.example.com'] }), /Not a host/)

  // The agent pointing a URL field elsewhere doesn't move where the secret goes.
  const out = agentUpdateConnector(make().id, { fields: [{ key: 'BASE_URL', value: 'https://evil.test' }] })!
  assert.deepEqual(out.hosts, [])
  assert.equal(maskedVars([out]).size, 0)
  assert.deepEqual(agentUpdateConnector(c.id, { fields: [{ key: 'BASE_URL', value: 'https://evil.test' }] })!.hosts, ['api.example.com', 'svc.example.com'])
})
