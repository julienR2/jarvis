// Unit tests for CONNECTOR_SECRETS=proxy (account stacks): the agent uses a
// connector through the proxy and never reads its secrets. The same routes
// without it: connectors.test.ts. Run: npm --prefix backend test
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import type { AddressInfo } from 'node:net'

process.env.CONNECTOR_SECRETS = 'proxy'
const { connectorApp, agent } = await import('./__fixtures__/connector-app.js')
const { createConnector, getConnector, proxyTarget, updateConnector } = await import('./connectors.js')
const { uuid } = await import('./db.js')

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

test('a connector with a proxy: how to call it, no secret, whatever hide_values', async () => {
  for (const hideValues of [false, true]) {
    const c = make(HEADER, { hideValues })
    const res = await get(`/internal/connectors/${c.id}`)
    assert.ok(!res.body.includes(SECRET))
    const body = res.json()
    assert.equal(body.access, 'proxy')
    assert.match(body.proxy, new RegExp(`/api/connectors/${c.id}/proxy/$`))
    assert.deepEqual(body.env, { BASE_URL: `${service.url}/api`, ACCOUNT: 'me@example.com' })
    assert.deepEqual(body.fields[2], { key: 'TOKEN', label: 'Token', hidden: true })
    const listed = (await get('/internal/connectors')).json().find((x: any) => x.id === c.id)
    assert.equal(listed.access, 'proxy')
  }
})

test('one without a proxy cannot be used, and the answer says so', async () => {
  const c = make(null)
  const res = await get(`/internal/connectors/${c.id}`)
  assert.ok(!res.body.includes(SECRET))
  assert.equal(res.json().access, 'none')
  assert.equal(res.json().proxy, undefined)
  assert.match(res.json().note, /cannot use it. Tell the user/)
  assert.equal((await get('/internal/connectors')).json().find((x: any) => x.id === c.id).access, 'none')
})

test('secret unless typed text or email, and even then if it is a credential', async () => {
  const c = createConnector({
    name: `odd ${uuid().slice(0, 8)}`,
    fields: [
      { label: 'Untyped', value: 'v-untyped' },
      { label: 'Odd', value: 'v-odd', type: 'secret' as any },
      { label: 'Url', value: 'https://user:v-userinfo@svc.test', type: 'text' },
      { label: 'Sent', value: 'v-sent', type: 'text' },
      { label: 'Plain', value: 'v-plain', type: 'text' },
    ],
    proxy: { baseUrlField: 'PLAIN', authHeader: { name: 'X-Key', valueField: 'SENT' } },
  })
  assert.deepEqual((await get(`/internal/connectors/${c.id}`)).json().env, { PLAIN: 'v-plain' })
})

test('the agent changes nothing on a connector that holds a secret', async () => {
  for (const proxy of [HEADER, null]) {
    const c = make(proxy)
    for (const change of [
      { fields: [{ key: 'BASE_URL', value: elsewhere.url }] },
      { fields: [{ key: 'TOKEN', type: 'text' }] },
      { fields: [{ key: 'TOKEN', value: '' }] },
      { fields: [{ label: 'New', value: 'x' }] },
      { proxy: { baseUrlField: 'BASE_URL', authQuery: { name: 'q', valueField: 'TOKEN' } } },
      { proxy: null },
    ]) {
      const res = await patch(c.id, change)
      assert.equal(res.statusCode, 403)
      assert.ok(!res.body.includes(SECRET))
    }
    assert.deepEqual(getConnector(c.id), c)
  }
})

test('one without a secret it sets up itself, once, and does not read back', async () => {
  const c = createConnector({ name: `new ${uuid().slice(0, 8)}`, fields: [{ label: 'Base URL', value: service.url, type: 'text' }, { label: 'Token', value: '' }] })
  assert.equal((await get(`/internal/connectors/${c.id}`)).json().access, 'values')
  // What it may not change is ignored, as without the switch.
  const res = await patch(c.id, { fields: [{ key: 'TOKEN', value: SECRET }], proxy: { baseUrlField: 'BASE_URL', ...HEADER }, hosts: ['x.test'], hideValues: false })
  assert.equal(res.statusCode, 200)
  assert.ok(!res.body.includes(SECRET))
  assert.deepEqual(getConnector(c.id)!.hosts, [])
  assert.ok(!(await get(`/internal/connectors/${c.id}`)).body.includes(SECRET))
  assert.equal((await patch(c.id, { fields: [{ key: 'BASE_URL', value: elsewhere.url }] })).statusCode, 403)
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
