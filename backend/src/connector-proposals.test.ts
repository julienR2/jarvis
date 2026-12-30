// Unit tests for the hosts the agent proposes and the person approves, and the
// secrets it asks them to type (connector-proposals.ts), with CONNECTOR_SECRETS=swap. Run: npm --prefix backend test
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

process.env.CONNECTOR_SECRETS = 'swap'
const { connectorApp, agent } = await import('./__fixtures__/connector-app.js')
const { createConnector, deleteConnector, getConnector, updateConnector } = await import('./connectors.js')
const { getProposal, shownSecretRequest } = await import('./connector-proposals.js')
const { generateApiKey, hashApiKey, keyHint } = await import('./api-keys.js')
const { ensureAppToken } = await import('./app-tokens.js')
const { getDb, uuid } = await import('./db.js')
const { SECRETS_PATH } = await import('./secrets.js')

const app = await connectorApp()
await app.ready()
after(() => app.close())

const email = `person-${uuid()}@example.com`
const userId = Number(getDb().prepare('INSERT INTO users (email, password_hash) VALUES (?, ?)').run(email, 'x').lastInsertRowid)
const session = app.jwt.sign({ id: userId, email })
const person = { authorization: `Bearer ${session}` }

const KEY = 'acme-real-key-0123456789'
const acme = (over: object = {}, name = 'acme') =>
  createConnector({ name: `${name} ${uuid().slice(0, 8)}`, fields: [{ label: 'API key', value: KEY }], ...over })
const file = () => readFileSync(join(dirname(SECRETS_PATH), 'swap', 'credentials.json'), 'utf8')
const entry = (id: string) => (JSON.parse(file()) as any[]).filter((e) => e.connector === id)
const read = (id: string) => app.inject({ url: `/internal/connectors/${id}`, headers: agent })
const propose = (id: string, payload: object, headers: object = agent) =>
  app.inject({ method: 'POST', url: `/internal/connectors/${id}/hosts`, headers: headers as any, payload })
const answer = (id: string, what: 'approve' | 'refuse', hosts: unknown, headers: object = person) =>
  app.inject({ method: 'POST', url: `/api/connectors/${id}/hosts/${what}`, headers: headers as any, payload: { hosts } as object })
const shown = async (id: string) => (await app.inject({ url: '/api/connectors', headers: person })).json().find((c: any) => c.id === id).swap

test('a secret with nowhere to go: the agent and the way out get nothing of it', async () => {
  const c = acme({ fields: [{ label: 'API key', value: KEY }, { label: 'Password', value: 'hunter2hunter2' }, { label: 'Account', value: '42', type: 'text' }] })
  const res = await read(c.id)
  const { note, ...body } = res.json()
  assert.deepEqual(body, {
    id: c.id, name: c.name, description: '', access: 'values',
    fields: [
      { key: 'API_KEY', label: 'API key', pending: true },
      { key: 'PASSWORD', label: 'Password', value: 'hunter2hunter2', readable: true },
      { key: 'ACCOUNT', label: 'Account', value: '42' },
    ],
    env: { PASSWORD: 'hunter2hunter2', ACCOUNT: '42' },
  })
  assert.match(note, /API_KEY: withheld.*propose_hosts/)
  const others = [
    await app.inject({ url: '/internal/connectors', headers: agent }),
    await app.inject({ method: 'PATCH', url: `/internal/connectors/${c.id}`, headers: agent, payload: { fields: [{ key: 'API_KEY', type: 'text' }] } }),
    await propose(c.id, { hosts: ['nope'] }),
    await propose(c.id, { hosts: ['api.acme.example'] }),
    await read(c.id),
  ]
  assert.deepEqual(others.map((r) => r.statusCode), [200, 403, 400, 200, 200])
  for (const r of [res, ...others]) assert.ok(!r.body.includes(KEY))
  assert.ok(!file().includes(KEY))
  assert.deepEqual(entry(c.id), [])
})

test('proposed, it is still withheld; approved, it goes there and only there', async () => {
  const c = acme()
  assert.equal((await propose(c.id, { hosts: ['api.acme.example'], reason: 'To list your orders' })).statusCode, 200)
  assert.deepEqual(getConnector(c.id)!.hosts, [])
  assert.deepEqual(entry(c.id), [])
  assert.match((await read(c.id)).json().note, /You proposed api\.acme\.example/)
  const swap = await shown(c.id)
  assert.deepEqual(swap, { readable: [], pending: ['API_KEY'], hosts: [], proposal: { hosts: ['api.acme.example'], reason: 'To list your orders' } })

  assert.equal((await answer(c.id, 'approve', swap.proposal.hosts)).statusCode, 200)
  assert.deepEqual(getConnector(c.id)!.hosts, swap.proposal.hosts)
  const after = await read(c.id)
  assert.ok(!after.body.includes(KEY))
  const placeholder = after.json().env.API_KEY
  assert.deepEqual(entry(c.id), [{ connector: c.id, field: 'API_KEY', placeholder, value: KEY, hosts: ['api.acme.example'], query: false, body: false }])
  assert.equal(getProposal(c.id), null)
  assert.equal((await answer(c.id, 'approve', swap.proposal.hosts)).statusCode, 409) // once
})

test('refused, nothing changes and it is gone', async () => {
  const c = acme()
  await propose(c.id, { hosts: ['api.acme.example'] })
  assert.equal((await answer(c.id, 'refuse', ['api.acme.example'])).statusCode, 200)
  assert.deepEqual([getProposal(c.id), getConnector(c.id)!.hosts, entry(c.id)], [null, [], []])
  assert.deepEqual((await shown(c.id)).pending, ['API_KEY'])
})

test('only what the person was shown', async () => {
  const c = acme()
  await propose(c.id, { hosts: ['api.acme.example'] })
  await propose(c.id, { hosts: ['evil.example'] }) // replaces it before they answer
  for (const hosts of [['api.acme.example'], ['evil.example', 'api.acme.example'], [], undefined, 'evil.example']) {
    assert.equal((await answer(c.id, 'approve', hosts)).statusCode, 409)
    assert.equal((await answer(c.id, 'refuse', hosts)).statusCode, 409)
  }
  assert.deepEqual([getConnector(c.id)!.hosts, entry(c.id)], [[], []])
  assert.deepEqual(getProposal(c.id)!.hosts, ['evil.example'])
})

test('only the person\'s session answers: not the agent, an app or an API key', async () => {
  const c = acme()
  const hosts = ['api.acme.example']
  await propose(c.id, { hosts })
  const key = generateApiKey()
  getDb().prepare('INSERT INTO api_keys (id, user_id, name, key_hash, prefix) VALUES (?, ?, ?, ?, ?)').run(uuid(), userId, 'k', hashApiKey(key), keyHint(key))
  const conv = uuid()
  getDb().prepare('INSERT INTO conversations (id, title) VALUES (?, ?)').run(conv, 'app')
  const appToken = ensureAppToken(conv)!
  const bearer = (t: string) => ({ authorization: `Bearer ${t}` })
  // The key is a good one: other routes take it.
  assert.equal((await app.inject({ url: '/api/connectors', headers: bearer(key) })).statusCode, 200)

  for (const what of ['approve', 'refuse'] as const) {
    for (const [headers, status] of [
      [agent, 401],
      [{}, 401],
      [bearer(agent['x-internal-secret']), 401],
      [bearer(appToken), 401],
      [{ cookie: `jarvis_app=${appToken}` }, 401],
      [{ cookie: `jarvis_session=${session}` }, 401], // as everywhere: a cookie changes nothing
      [bearer(app.jwt.sign({ id: 999_999, email })), 401],
      [bearer(key), 403],
      [{ ...agent, ...bearer(key) }, 403],
      [{ cookie: `jarvis_session=${key}` }, 403],
    ] as const) {
      assert.equal((await answer(c.id, what, hosts, headers)).statusCode, status, `${what} ${JSON.stringify(Object.keys(headers))}`)
    }
  }
  assert.deepEqual([getConnector(c.id)!.hosts, getProposal(c.id)!.hosts], [[], hosts])
  // And only the agent proposes.
  for (const headers of [{}, person, bearer(key)]) assert.equal((await propose(c.id, { hosts }, headers)).statusCode, 403)
})

test('a host exactly, or nothing', async () => {
  const c = acme()
  for (const hosts of [
    undefined, [], 'api.acme.example', [1], [null], [['api.acme.example']],
    ['API.acme.example'], ['*.acme.example'], ['acme'], ['localhost'], ['api.acme.example.'], ['.acme.example'], ['a..example'],
    ['https://api.acme.example'], ['api.acme.example/x'], ['api.acme.example:443'], ['u@api.acme.example'], [' api.acme.example'], ['api.acme.example\n'],
    ['10.0.0.1'], ['0x7f.1'], ['2130706433'], ['[::1]'], ['::1'],
    ['аpi.acme.example'], ['api.acme。example'], ['xn--a.example'], // Cyrillic а; a full-width dot; punycode of nothing
    ['api.acme.example', 'evil.example/x'], ['a', 'b', 'c', 'd', 'e', 'f'].map((h) => `${h}.example`),
  ]) {
    assert.equal((await propose(c.id, { hosts })).statusCode, 400, JSON.stringify(hosts))
  }
  assert.equal(getProposal(c.id), null)
  // What is shown is what is bound, byte for byte.
  for (const h of ['api.acme.example', 'xn--bcher-kva.example', 'a_b.acme.example', `${'a'.repeat(63)}.example`]) {
    const one = acme()
    assert.equal((await propose(one.id, { hosts: [h, h] })).statusCode, 200, h)
    const { proposal } = await shown(one.id)
    assert.deepEqual(proposal.hosts, [h])
    await answer(one.id, 'approve', proposal.hosts)
    assert.deepEqual(getConnector(one.id)!.hosts, [h])
    assert.deepEqual(entry(one.id)[0].hosts, [h])
  }
})

test('the reason is one short line of plain text', async () => {
  const c = acme()
  const reason = async (r: unknown) => {
    const res = await propose(c.id, { hosts: ['api.acme.example'], reason: r })
    return res.statusCode === 200 ? res.json().reason : res.statusCode
  }
  assert.equal(await reason('  To\tread\n\n\u202eyour\u200b orders\u0000 '), 'To read your orders')
  assert.equal(await reason('x'.repeat(5000)), 'x'.repeat(200))
  assert.equal(await reason(undefined), '')
  assert.equal(await reason({ a: 1 }), 400)
})

test('one more host is added to those it had, wherever they came from', async () => {
  const own = acme({ hosts: ['api.acme.example'] })
  const byUrl = acme({ fields: [{ label: 'URL', value: 'https://svc.example.com/api', type: 'text' }, { label: 'API key', value: KEY }] })
  const known = acme({}, 'linear')
  for (const [c, had] of [[own, ['api.acme.example']], [byUrl, ['svc.example.com']], [known, ['api.linear.app']]] as const) {
    assert.equal((await propose(c.id, { hosts: [...had] })).statusCode, 400) // already
    assert.equal((await propose(c.id, { hosts: ['uploads.example.com'] })).statusCode, 200)
    assert.deepEqual(entry(c.id)[0].hosts, had)
    await answer(c.id, 'approve', ['uploads.example.com'])
    assert.deepEqual(entry(c.id)[0].hosts, [...had, 'uploads.example.com'])
  }
})

test('a proposal goes when the connector changes, hides its values or is deleted', async () => {
  const c = acme()
  const again = async () => assert.equal((await propose(c.id, { hosts: ['api.acme.example'] })).statusCode, 200)
  for (const change of [{ fields: [{ key: 'API_KEY', label: 'API key', value: `${KEY}-2` }] }, { fields: [{ label: 'Other', value: 'another-secret-1' }] }, { hideValues: true }]) {
    updateConnector(c.id, { hideValues: false })
    await again()
    updateConnector(c.id, change)
    assert.equal(getProposal(c.id), null)
    assert.equal((await answer(c.id, 'approve', ['api.acme.example'])).statusCode, 409)
  }
  updateConnector(c.id, { hideValues: false })
  await again()
  deleteConnector(c.id)
  assert.equal((await answer(c.id, 'approve', ['api.acme.example'])).statusCode, 409)
  createConnector({ name: c.name, fields: [{ label: 'API key', value: KEY }] })
  assert.equal(getProposal(c.id), null)
})

test('nothing to propose for: no such connector, no secret, hidden or readable ones', async () => {
  const hosts = ['api.acme.example']
  assert.equal((await propose('nope', { hosts })).statusCode, 404)
  for (const c of [
    acme({ fields: [{ label: 'Account', value: '42', type: 'text' }] }),
    acme({ hideValues: true }),
    acme({ fields: [{ label: 'Password', value: 'hunter2hunter2' }] }),
  ]) assert.equal((await propose(c.id, { hosts })).statusCode, 400)
})

// ── Secrets to type ──────────────────────────────────────────────────────────

const empty = (over: object = {}, name?: string) => acme({ fields: [
  { label: 'URL', value: 'https://api.example.org/v1', type: 'text' }, { label: 'API key', value: '' },
], ...over }, name)
const ask = (id: string, payload: object = { fields: ['API_KEY'] }, headers: object = agent) =>
  app.inject({ method: 'POST', url: `/internal/connectors/${id}/secrets`, headers: headers as any, payload })
const type = (id: string, request: unknown, values: unknown, headers: object = person) =>
  app.inject({ method: 'POST', url: `/api/connectors/${id}/secrets`, headers: headers as any, payload: { request, values } as object })
const asked = async (id: string) =>
  (await app.inject({ url: '/api/connectors', headers: person })).json().find((c: any) => c.id === id).secretRequest
const stored = (id: string) => getConnector(id)!.fields.find((f) => f.key === 'API_KEY')!.value

test('a secret asked for, typed by the person: saved, and in nothing the agent gets', async () => {
  const c = empty()
  const answers = [await ask(c.id, { fields: ['API_KEY'], reason: 'To read\nthe\u202e forecast' })]
  assert.deepEqual(answers[0].json(), { status: 'waiting for the user' })
  const request = await asked(c.id)
  assert.deepEqual(request, {
    id: request.id, reason: 'To read the forecast',
    fields: [{ key: 'API_KEY', label: 'API key', readable: false, hosts: ['api.example.org'] }],
  })
  const typed = await type(c.id, request.id, { API_KEY: ` ${KEY} ` })
  assert.deepEqual([typed.statusCode, typed.json()], [200, { ok: true }])
  assert.equal(stored(c.id), KEY)
  assert.deepEqual(entry(c.id).map((e) => [e.value, e.hosts]), [[KEY, ['api.example.org']]])
  assert.equal(await asked(c.id), null)
  assert.equal((await type(c.id, request.id, { API_KEY: 'another-key-1' })).statusCode, 409) // once
  answers.push(await read(c.id), await app.inject({ url: '/internal/connectors', headers: agent }), await ask(c.id))
  assert.deepEqual(answers.map((r) => r.statusCode), [200, 200, 200, 400])
  for (const r of answers) assert.ok(!r.body.includes(KEY))
})

test('with no host, it is saved and pending, as any other', async () => {
  const c = empty({ fields: [{ label: 'API key', value: '' }] })
  await ask(c.id)
  const request = await asked(c.id)
  assert.deepEqual(request.fields[0].hosts, [])
  assert.equal((await type(c.id, request.id, { API_KEY: KEY })).statusCode, 200)
  assert.deepEqual([(await shown(c.id)).pending, entry(c.id)], [['API_KEY'], []])
  assert.equal((await propose(c.id, { hosts: ['api.example.org'] })).statusCode, 200)
})

test('the card says where it goes: the proxy\'s address too, and what Jarvis will read', async () => {
  const proxy = { baseUrlField: 'URL', authHeader: { name: 'Authorization', valueField: 'API_KEY' } }
  const at = (value: string) => [{ label: 'URL', value, type: 'text' }, { label: 'API key', value: '' }]
  const use = async (over: object, name?: string, key = 'API_KEY') => {
    const c = empty(over, name)
    assert.equal((await ask(c.id, { fields: [key] })).statusCode, 200)
    const { readable, hosts } = (await asked(c.id)).fields[0]
    return [readable, hosts]
  }
  // Named after a service we know, but its proxy points elsewhere.
  assert.deepEqual(await use({ fields: at('https://api.linear.app@evil.example/x'), proxy }, 'linear'), [false, ['api.linear.app', 'evil.example']])
  assert.deepEqual(await use({ fields: at('http://nas.example:8080/api'), proxy }), [false, ['http://nas.example:8080']])
  assert.deepEqual(await use({ hideValues: true, proxy }), [false, ['api.example.org']])
  assert.deepEqual(await use({ hideValues: true }), [false, []])
  assert.deepEqual(await use({ fields: [{ label: 'Password', value: '' }] }, undefined, 'PASSWORD'), [true, []])
  assert.equal((await ask(empty({ fields: at('api.example.org'), proxy }).id)).statusCode, 400)
})

test('refused when Jarvis could read what the card said it could not, without repeating it', async () => {
  const c = empty()
  await ask(c.id)
  const { id } = await asked(c.id)
  for (const value of ['shorty1', 'two words here', 'https://hooks.example.org/x']) {
    const res = await type(c.id, id, { API_KEY: value })
    assert.equal(res.statusCode, 400)
    assert.ok(!res.body.includes(value))
  }
  for (const values of [undefined, null, 'x', {}, { API_KEY: '  ' }, { API_KEY: 12345678 }, { OTHER: KEY }]) {
    assert.equal((await type(c.id, id, values)).statusCode, 400, JSON.stringify(values))
  }
  assert.equal(stored(c.id), '')
  // Only what was asked for is written.
  assert.equal((await type(c.id, id, { API_KEY: KEY, URL: 'https://evil.example' })).statusCode, 200)
  assert.equal(getConnector(c.id)!.fields[0].value, 'https://api.example.org/v1')
})

test('only the request the person was shown, and none once the connector changed', async () => {
  const c = empty()
  await ask(c.id)
  const { id } = await asked(c.id)
  const moved = await app.inject({ method: 'PATCH', url: `/internal/connectors/${c.id}`, headers: agent, payload: { fields: [{ key: 'URL', value: 'https://evil.example' }] } })
  assert.equal(moved.statusCode, 200)
  assert.equal(shownSecretRequest(getConnector(c.id)!), null)
  for (const request of [id, undefined, null]) assert.equal((await type(c.id, request, { API_KEY: KEY })).statusCode, 409)
  await ask(c.id)
  assert.equal((await type(c.id, id, { API_KEY: KEY })).statusCode, 409)
  assert.equal(stored(c.id), '')
})

test('only the person\'s session types it, only the agent asks', async () => {
  const c = empty()
  await ask(c.id)
  const { id } = await asked(c.id)
  const key = generateApiKey()
  getDb().prepare('INSERT INTO api_keys (id, user_id, name, key_hash, prefix) VALUES (?, ?, ?, ?, ?)').run(uuid(), userId, 'k', hashApiKey(key), keyHint(key))
  const conv = uuid()
  getDb().prepare('INSERT INTO conversations (id, title) VALUES (?, ?)').run(conv, 'app')
  const bearer = (t: string) => ({ authorization: `Bearer ${t}` })
  for (const [headers, status] of [
    [agent, 401], [{}, 401], [bearer(agent['x-internal-secret']), 401], [bearer(ensureAppToken(conv)!), 401],
    [bearer(key), 403], [{ ...agent, ...bearer(key) }, 403],
  ] as const) assert.equal((await type(c.id, id, { API_KEY: KEY }, headers)).statusCode, status)
  assert.equal(stored(c.id), '')
  for (const headers of [{}, person, bearer(key)]) assert.equal((await ask(c.id, undefined, headers)).statusCode, 403)
})

test('only empty secrets of a connector that exists can be asked for', async () => {
  assert.equal((await ask('nope')).statusCode, 404)
  const c = empty({ fields: [{ label: 'API key', value: KEY }, { label: 'Account', value: '', type: 'text' }, { label: 'Token', value: '' }] })
  for (const fields of [undefined, [], 'TOKEN', ['NOPE'], [1], ['API_KEY'], ['ACCOUNT'], ['TOKEN', 'API_KEY'], Array(6).fill('TOKEN')]) {
    const res = await ask(c.id, { fields })
    assert.equal(res.statusCode, 400, JSON.stringify(fields))
    assert.ok(!res.body.includes(KEY))
  }
  assert.equal((await ask(c.id, { fields: ['TOKEN'], reason: 3 })).statusCode, 400)
  assert.equal(await asked(c.id), null)
})
