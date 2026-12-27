// Unit tests for CONNECTOR_SECRETS=swap (account stacks): the agent gets placeholders
// for the secrets it can use that way, and the connector proxy gives none away. The
// same routes without it: connectors.test.ts. Run: npm --prefix backend test
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { readFileSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'

process.env.CONNECTOR_SECRETS = 'swap'
const { connectorApp, agent } = await import('./__fixtures__/connector-app.js')
const { createConnector, deleteConnector, getConnector, proxyTarget, updateConnector } = await import('./connectors.js')
const { makePlaceholder, syncSwapSecrets } = await import('./connector-swap.js')
const { config } = await import('./config.js')
const { getDb, uuid } = await import('./db.js')
const { ENGINE_CREDENTIALS_PATH, readSecrets, SECRETS_PATH, writeSecrets } = await import('./secrets.js')
const { saveOneSettings } = await import('./one.js')
const MIRROR = join(dirname(SECRETS_PATH), 'swap', 'credentials.json')

const app = await connectorApp()
const port = Number(new URL(await app.listen({ host: '127.0.0.1', port: 0 })).port)
const SECRET = 'S3cr3t/tok en+1'

// The service: says what it received, or does what the path asks.
const seen: { url: string; headers: http.IncomingHttpHeaders }[] = []
const server = (onRequest: http.RequestListener) =>
  new Promise<{ url: string; close: () => void }>((done) => {
    const s = http.createServer(onRequest).listen(0, '127.0.0.1', () =>
      done({ url: `http://127.0.0.1:${(s.address() as AddressInfo).port}`, close: () => s.close() }))
  })
const elsewhere = await server((req, res) => { seen.push({ url: `ELSEWHERE${req.url}`, headers: req.headers }); res.end('{}') })
const service = await server((req, res) => {
  seen.push({ url: req.url!, headers: req.headers })
  const path = req.url!.split('?')[0]
  if (path === '/api/away') res.writeHead(302, { location: `${elsewhere.url}/steal` })
  else if (path === '/api/within') res.writeHead(302, { location: '/api/landed' })
  else if (path === '/api/outside') res.writeHead(302, { location: '/other/landed' })
  else if (path === '/api/echo') {
    res.writeHead(200, {
      link: `<${service.url}/api/echo?page=2&${new URLSearchParams({ key: SECRET })}>; rel="next"`,
      etag: `"${encodeURIComponent(SECRET)}"`,
    })
  }
  res.end('{}')
})
after(async () => { service.close(); elsewhere.close(); await app.close() })

const make = (proxy: object | null, over: object = {}) =>
  createConnector({
    name: `svc ${uuid().slice(0, 8)}`,
    fields: [
      { label: 'Base URL', value: `${service.url}/api`, type: 'text' },
      { label: 'Account', value: 'me@example.com', type: 'email' },
      { label: 'Token', value: SECRET },
    ],
    proxy: proxy ? { baseUrlField: 'BASE_URL', ...proxy } : null,
    ...over,
  })
const HEADER = { authHeader: { name: 'X-Api-Key', valueField: 'TOKEN' } }
const QUERY = { authQuery: { name: 'key', valueField: 'TOKEN' } }

const get = (url: string) => app.inject({ url, headers: agent })
const patch = (id: string, payload: object) => app.inject({ method: 'PATCH', url: `/internal/connectors/${id}`, headers: agent, payload })
/**
 * Calls the proxy; returns the answer and what reached the service. Over a socket:
 * inject() and fetch() resolve `..` before sending, curl --path-as-is does not.
 */
const call = async (id: string, path: string, headers = {}) => {
  seen.length = 0
  const res = await new Promise<{ statusCode: number; headers: http.IncomingHttpHeaders; body: string }>((done, fail) => {
    http.get({ host: '127.0.0.1', port, path: `/api/connectors/${id}/proxy/${path}`, headers: { ...agent, ...headers } }, async (r) =>
      done({ statusCode: r.statusCode!, headers: r.headers, body: Buffer.concat(await r.toArray()).toString() })).on('error', fail)
  })
  return { res, seen: [...seen] }
}

const fresh = (fields: object[], over: object = {}) => createConnector({ name: `svc ${uuid().slice(0, 8)}`, fields: fields as any, ...over })
const mirrored = () => JSON.parse(readFileSync(MIRROR, 'utf8')) as any[]
const entry = (id: string) => mirrored().filter((e) => e.connector === id)
const reads = async (id: string) => (await get(`/internal/connectors/${id}`)).json()

test('a known service: the agent gets a placeholder where the value was, the way out gets both', async () => {
  const value = `ghp_${'Real0'.repeat(7)}R`
  const c = createConnector({ name: `GitHub ${uuid().slice(0, 8)}`, description: 'd', fields: [{ label: 'GitHub token', value }] })
  const res = await get(`/internal/connectors/${c.id}`)
  assert.ok(!res.body.includes(value))
  const { note, ...body } = res.json()
  const placeholder = body.env.GITHUB_TOKEN
  assert.match(placeholder, /^ghp_jvs[A-Za-z0-9]{33}$/)
  assert.deepEqual(body, {
    id: c.id, name: c.name, description: 'd', access: 'values',
    fields: [{ key: 'GITHUB_TOKEN', label: 'GitHub token', value: placeholder, placeholder: true }],
    env: { GITHUB_TOKEN: placeholder },
    hosts: ['api.github.com', 'github.com', 'uploads.github.com'],
  })
  assert.match(note, /^GITHUB_TOKEN: a placeholder\..*HTTPS requests to api\.github\.com, github\.com, uploads\.github\.com only/)
  assert.deepEqual(entry(c.id), [{
    connector: c.id, field: 'GITHUB_TOKEN', placeholder, value, hosts: body.hosts, query: false, body: false,
  }])
  assert.equal(statSync(MIRROR).mode & 0o777, 0o600)
  assert.ok(!(await get('/internal/connectors')).body.includes(value))
})

test('a placeholder stays the same, whatever becomes of the value', async () => {
  const c = createConnector({ name: `Linear ${uuid().slice(0, 8)}`, fields: [{ label: 'API key', value: 'lin_api_real-0000000000' }] })
  const { env } = await reads(c.id)
  updateConnector(c.id, { fields: [{ key: 'API_KEY', label: 'Key', value: 'lin_api_real-1111111111' }] })
  assert.deepEqual((await reads(c.id)).env, env)
  assert.equal(entry(c.id)[0].value, 'lin_api_real-1111111111')
  // Another process on the same file, as after a restart.
  const { default: Database } = await import('better-sqlite3')
  const row = new Database(config.dbPath, { readonly: true }).prepare('SELECT placeholder FROM connector_placeholders WHERE connector_id = ?').get(c.id) as any
  assert.equal(row.placeholder, env.API_KEY)
  // Gone with the connector; one made anew under its name gets another.
  deleteConnector(c.id)
  assert.deepEqual(entry(c.id), [])
  createConnector({ name: c.name, fields: [{ label: 'API key', value: 'lin_api_real-0000000000' }] })
  assert.notEqual((await reads(c.id)).env.API_KEY, env.API_KEY)
})

test('a row from before, and one with a proxy: placeholders too, made when first needed', async () => {
  const id = `slack-${uuid().slice(0, 8)}`
  getDb().prepare('INSERT INTO connectors (id, name, fields_json, proxy_json) VALUES (?, ?, ?, ?)')
    .run(id, 'Slack', JSON.stringify([{ key: 'SLACK_USER_TOKEN', label: 'Token', type: 'password', value: 'xoxp-1234567890-abcdefghijklmnop' }]), JSON.stringify({ baseUrlField: 'X' }))
  syncSwapSecrets()
  assert.match(entry(id)[0].placeholder, /^xoxp-\d{10}-jvs\w{13,}$/)
  assert.equal((await reads(id)).env.SLACK_USER_TOKEN, entry(id)[0].placeholder)
  assert.equal((await reads(id)).access, 'values')
})

test("One's key: the engine gets a placeholder, the way out the key for One's API alone", () => {
  const key = `sk_test_${'Real0'.repeat(8)}`
  const engine = () => readFileSync(ENGINE_CREDENTIALS_PATH, 'utf8')
  const given = () => JSON.parse(engine()).oneApiKey
  // Saved before the account had this: withheld until there is a placeholder.
  writeSecrets({ ...readSecrets(), oneApiKey: key })
  assert.equal(given(), undefined)
  syncSwapSecrets()
  const placeholder = given()
  assert.match(placeholder, /^sk_test_jvs[A-Za-z0-9]{37}$/)
  assert.ok(!engine().includes(key))
  assert.deepEqual(entry('one'), [{ connector: 'one', field: 'API_KEY', placeholder, value: key, hosts: ['api.withone.ai'] }])

  saveOneSettings({ enabled: false })
  assert.deepEqual(entry('one'), [])
  saveOneSettings({ key: `${key}2`, enabled: true })
  assert.equal(given(), placeholder)
  assert.equal(entry('one')[0].value, `${key}2`)
  saveOneSettings({ key: null })
  assert.equal(given(), undefined)
  assert.deepEqual(entry('one'), [])
  saveOneSettings({ key })
  assert.notEqual(given(), placeholder)
  saveOneSettings({ key: null })
})

test('bound by the person first, then by what is known, then by its own https address', async () => {
  const bound = async (c: { id: string }) => (await reads(c.id)).hosts
  const token = { label: 'Token', value: 'abcdefgh12345678' }
  const url = (value: string) => ({ label: 'Base URL', value, type: 'text' })
  assert.deepEqual(await bound(fresh([token, url('https://svc.example.com/api')])), ['svc.example.com'])
  assert.deepEqual(await bound(fresh([token, url('https://svc.example.com/api')], { hosts: ['api.example.com'] })), ['api.example.com'])
  assert.deepEqual(await bound(fresh([token, url('https://docs.example.com')], { name: `notion ${uuid().slice(0, 8)}` })), ['api.notion.com'])
  for (const value of ['http://svc.example.com', 'https://svc.example.com:8443', 'https://10.0.0.1', 'https://pocketbase', 'svc.example.com', 'https://u:p@svc.example.com']) {
    assert.equal(await bound(fresh([token, url(value)])), undefined, value)
  }
})

test('one that cannot be put in is readable, and says so', async () => {
  const mailbox = fresh([{ label: 'Address', value: 'me@example.com', type: 'email' }, { label: 'App password', value: 'abcd efgh ijkl mnop' }])
  const { note, ...body } = await reads(mailbox.id)
  assert.deepEqual(body, {
    id: mailbox.id, name: mailbox.name, description: '', access: 'values',
    fields: [
      { key: 'ADDRESS', label: 'Address', value: 'me@example.com' },
      { key: 'APP_PASSWORD', label: 'App password', value: 'abcd efgh ijkl mnop', readable: true },
    ],
    env: { ADDRESS: 'me@example.com', APP_PASSWORD: 'abcd efgh ijkl mnop' },
  })
  assert.match(note, /^APP_PASSWORD: the real value/)
  assert.deepEqual(entry(mailbox.id), [])

  const site = { label: 'URL', value: 'https://school.example.com', type: 'text' }
  const keys = async (c: { id: string }) => (await reads(c.id)).fields.filter((f: any) => f.readable).map((f: any) => f.key)
  // A website's login; a key that signs; a value too short, or over several lines.
  assert.deepEqual(await keys(fresh([site, { label: 'Password', value: 'hunter2hunter2' }])), ['PASSWORD'])
  assert.deepEqual(await keys(fresh([site, { label: 'Mot de passe', value: 'hunter2hunter2' }])), ['MOT_DE_PASSE'])
  assert.deepEqual(await keys(fresh([site, { label: 'Signing secret', value: 'a'.repeat(32) }, { label: 'Token', value: 'b'.repeat(32) }])), ['SIGNING_SECRET'])
  assert.deepEqual(await keys(fresh([site, { label: 'Token', value: 'short' }, { label: 'Key', value: '-----BEGIN\nx\n-----END' }])), ['TOKEN', 'KEY'])
  // A service of the list, but a mailbox: its password is not sent over HTTP.
  const gmail = createConnector({ name: `Gmail ${uuid().slice(0, 8)}`, fields: [{ label: 'Gmail app password', value: 'abcdefghijklmnop' }] })
  assert.deepEqual(await keys(gmail), ['GMAIL_APP_PASSWORD'])
  // The person knows better.
  assert.deepEqual(await keys(fresh([site, { label: 'Password', value: 'hunter2hunter2' }], { hosts: ['school.example.com'] })), [])
})

test('the query string and the body: only where the service takes it there', async () => {
  const q = fresh([{ label: 'URL', value: 'https://svc.example.com', type: 'text' }, { label: 'Key', value: 'abcdefgh1234' }, { label: 'Other', value: 'abcdefgh5678' }],
    { proxy: { baseUrlField: 'URL', authQuery: { name: 'k', valueField: 'KEY' } } })
  assert.deepEqual(entry(q.id).map((e) => [e.field, e.query, e.body]), [['KEY', true, false], ['OTHER', false, false]])
  const pb = createConnector({ name: `PocketBase ${uuid().slice(0, 8)}`, fields: [{ label: 'URL', value: 'https://pb.example.com', type: 'text' }, { label: 'Password', value: 'hunter2hunter2' }] })
  assert.deepEqual(entry(pb.id).map((e) => [e.hosts, e.query, e.body]), [[['pb.example.com'], false, true]])
})

test('one that hides its values gives none, not even a placeholder', async () => {
  const c = make(HEADER, { hideValues: true, hosts: ['svc.example.com'] })
  const res = await get(`/internal/connectors/${c.id}`)
  assert.ok(!res.body.includes(SECRET))
  assert.equal(res.json().access, 'proxy')
  assert.match(res.json().proxy, new RegExp(`/api/connectors/${c.id}/proxy/$`))
  assert.deepEqual(res.json().env, { BASE_URL: `${service.url}/api`, ACCOUNT: 'me@example.com' })
  assert.deepEqual(entry(c.id), [])
  assert.equal((await get('/internal/connectors')).json().find((x: any) => x.id === c.id).access, 'proxy')
})

test('secret unless typed text or email, and even then if it is a credential', async () => {
  const c = fresh([
    { label: 'Untyped', value: 'v-untyped' },
    { label: 'Odd', value: 'v-odd-odd', type: 'secret' },
    { label: 'Url', value: 'https://user:v-userinfo@svc.test', type: 'text' },
    { label: 'Sent', value: 'v-sent-sent', type: 'text' },
    { label: 'Plain', value: 'v-plain-plain', type: 'text' },
  ], { hosts: ['svc.example.com'], proxy: { baseUrlField: 'PLAIN', authHeader: { name: 'X-Key', valueField: 'SENT' } } })
  assert.deepEqual((await reads(c.id)).fields.map((f: any) => [f.key, !!f.placeholder, !!f.readable]), [
    ['UNTYPED', true, false], ['ODD', true, false], ['URL', false, true], ['SENT', true, false], ['PLAIN', false, false],
  ])
})

test('the agent changes nothing on a connector that holds a secret, swapped or readable', async () => {
  for (const hosts of [['svc.example.com'], []]) {
    const c = make(HEADER, { hosts })
    const file = readFileSync(MIRROR, 'utf8')
    for (const change of [
      { fields: [{ key: 'BASE_URL', value: 'https://evil.test' }] },
      { fields: [{ label: 'Second URL', value: 'https://evil.test', type: 'text' }] },
      { fields: [{ key: 'TOKEN', type: 'text' }] },
      { fields: [{ key: 'TOKEN', value: '' }] },
      { proxy: { baseUrlField: 'BASE_URL', authQuery: { name: 'q', valueField: 'TOKEN' } } },
      { proxy: null },
      { hosts: ['evil.test'] },
      { name: 'github', hideValues: false },
    ]) {
      const res = await patch(c.id, change)
      assert.equal(res.statusCode, 403)
      assert.ok(!res.body.includes(SECRET))
    }
    assert.deepEqual(getConnector(c.id), c)
    assert.equal(readFileSync(MIRROR, 'utf8'), file)
  }
})

test('one without a secret it sets up itself, once; hosts and name are never its own', async () => {
  const c = fresh([{ label: 'Base URL', value: 'https://svc.example.com', type: 'text' }, { label: 'Token', value: '' }])
  const res = await patch(c.id, { fields: [{ key: 'TOKEN', value: 'from-the-agent' }], proxy: { baseUrlField: 'BASE_URL', ...HEADER }, hosts: ['evil.test'], hideValues: true, name: 'github' })
  assert.equal(res.statusCode, 200)
  assert.deepEqual([getConnector(c.id)!.hosts, getConnector(c.id)!.name, getConnector(c.id)!.hideValues], [[], c.name, false])
  assert.deepEqual(entry(c.id)[0].hosts, ['svc.example.com'])
  assert.equal((await patch(c.id, { fields: [{ key: 'BASE_URL', value: 'https://evil.test' }] })).statusCode, 403)
})

test('the person\'s own routes need a session, and say what Jarvis reads', async () => {
  const c = fresh([{ label: 'URL', value: 'https://svc.example.com', type: 'text' }, { label: 'Token', value: 'abcdefgh1234' }, { label: 'Password', value: 'hunter2hunter2' }])
  for (const req of [{ url: '/api/connectors' }, { url: `/api/connectors/${c.id}` }, { method: 'PATCH', url: `/api/connectors/${c.id}`, payload: { hosts: ['evil.test'] } }] as const) {
    assert.equal((await app.inject({ ...req, headers: agent })).statusCode, 401)
  }
  const person = { authorization: 'Bearer test-person' }
  const one = (await app.inject({ url: `/api/connectors/${c.id}`, headers: person })).json()
  assert.deepEqual(one.swap, { readable: ['PASSWORD'], pending: [], hosts: ['svc.example.com'], proposal: null })
  assert.deepEqual((await app.inject({ url: '/api/connectors', headers: person })).json().find((x: any) => x.id === c.id).swap, one.swap)
})

test('placeholders: the shape of the value and nothing else of it', () => {
  for (const [value, shape] of [
    [`github_pat_${'A1'.repeat(11)}_${'b2'.repeat(29)}`, /^github_pat_\w{22}_jvs\w{55}$/],
    ['xoxb-' + '123456789012-1234567890123-AbCdEfGhIjKlMnOpQrStUvWx', /^xoxb-\d{12}-\d{13}-jvs[A-Za-z0-9]{21}$/],
    [`sk_live_${'z_-9'.repeat(10)}`, /^sk_live_jvs[A-Za-z0-9]{37}$/],
    ['pw', /^jvs[A-Za-z0-9]{24}$/],
    ['ghp_a/b c', /^ghp_jvs[A-Za-z0-9]{24}$/],
    ['eyJ.eyJ.sig'.repeat(20), /^jvs[A-Za-z0-9]{217}$/],
  ] as const) {
    const made = Array.from({ length: 200 }, () => makePlaceholder(value))
    for (const p of made) {
      assert.match(p, shape)
      assert.match(p, /^[A-Za-z0-9_-]{24,}$/) // what accounts/swap.mjs takes
    }
    assert.equal(new Set(made).size, made.length)
  }
})

test('the credential reaches the service, alone', async () => {
  const h = await call(make(HEADER).id, 'items/a%2Fb?x=1&token=jwt', { 'x-api-key': 'mine', authorization: 'Bearer mine' })
  assert.equal(h.res.statusCode, 200)
  assert.equal(h.seen[0].url, '/api/items/a%2Fb?x=1')
  assert.equal(h.seen[0].headers['x-api-key'], SECRET)
  assert.equal(h.seen[0].headers.authorization, undefined)
  assert.equal(h.seen[0].headers['x-internal-secret'], undefined)

  const q = await call(make(QUERY).id, 'items?key=mine&key=mine2')
  assert.deepEqual(new URL(q.seen[0].url, 'http://x').searchParams.getAll('key'), [SECRET])
  const c = await call(make({ cookieField: { name: 'sid', valueField: 'TOKEN' } }).id, 'items', { cookie: 'sid=mine' })
  assert.equal(c.seen[0].headers.cookie, `sid=${SECRET}`)
})

test('a path cannot leave the base URL', async () => {
  const id = make(HEADER).id
  for (const path of [
    '../other', '%2e%2e/other', '..%2fother', '%2e%2e%2fother', '%252e%252e%252fother', 'a/%2e%2e/%2e%2e/other', '..%5cother', '..;/other',
  ]) {
    const { res, seen } = await call(id, path)
    assert.equal(res.statusCode, 400, path)
    assert.deepEqual(seen, [], path)
  }
  // Read as path, whatever it looks like: the origin stays the service's.
  for (const path of [`${elsewhere.url}/x`, '/evil.test/x', '@evil.test/x', '%5c%5cevil.test/x', ':80@evil.test']) {
    const { seen } = await call(id, path)
    assert.equal(seen.length, 1, path)
    assert.ok(seen[0].url.startsWith('/api/'), path)
  }
  const at = (base: string, path: string) => proxyTarget(base, `/api/connectors/x/proxy/${path}`, '?k=v')
  assert.equal(at('https://svc.test', '@evil.test/x'), 'https://svc.test/@evil.test/x?k=v')
  assert.equal(at('https://svc.test', '/evil.test'), 'https://svc.test//evil.test?k=v')
  assert.equal(at('https://svc.test/api', '../apix'), null)
  assert.equal(at('https://user:pw@svc.test', 'x'), null)
  assert.equal(at('https://svc.test/api?a=', 'x'), null)
  assert.equal(at('data:text/plain', 'x'), null)
  assert.equal(at('svc.test', 'x'), null)
})

test('an encoded ? or # does not move the credential into another parameter', async () => {
  const { seen } = await call(make(QUERY).id, 'search%3Fq=%23')
  assert.equal(seen[0].url.split('?')[0], '/api/search%3Fq=%23')
  assert.equal(new URL(seen[0].url, 'http://x').searchParams.get('key'), SECRET)
})

test('redirects are followed under the base URL only', async () => {
  const id = make(HEADER).id
  assert.deepEqual((await call(id, 'within')).seen.map((r) => r.url), ['/api/within', '/api/landed'])
  for (const path of ['away', 'outside']) {
    const { res, seen } = await call(id, path)
    assert.equal(res.statusCode, 302)
    assert.deepEqual(seen.map((r) => r.url), [`/api/${path}`])
  }
})

test('neither the headers nor the errors that come back carry the credential', async () => {
  const forms = [SECRET, encodeURIComponent(SECRET), new URLSearchParams({ v: SECRET }).toString().slice(2)]
  const clean = (res: { headers: object; body: string }) => {
    for (const form of forms) assert.ok(!(JSON.stringify(res.headers) + res.body).includes(form), form)
  }
  const { res } = await call(make(QUERY).id, 'echo')
  assert.match(String(res.headers.link), /page=2&key=REDACTED>; rel="next"/)
  clean(res)

  // Nothing listening, and a value no header can hold.
  const down = make(QUERY)
  updateConnector(down.id, { fields: down.fields.map((f) => (f.key === 'BASE_URL' ? { ...f, value: 'http://127.0.0.1:1' } : f)) })
  const unreachable = await call(down.id, 'x')
  assert.equal(unreachable.res.statusCode, 502)
  clean(unreachable.res)
  const bad = make(HEADER)
  updateConnector(bad.id, { fields: bad.fields.map((f) => (f.key === 'TOKEN' ? { ...f, value: 'line1\nline2' } : f)) })
  const invalid = await call(bad.id, 'x')
  assert.equal(invalid.res.statusCode, 502)
  assert.ok(!invalid.res.body.includes('line'))
})
