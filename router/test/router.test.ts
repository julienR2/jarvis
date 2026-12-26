import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import net, { type AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { socketLauncher } from '../src/launcher.ts'
import { createRouter, type Config } from '../src/server.ts'

const closers: Array<() => void> = []
after(() => closers.forEach((close) => close()))

function listen(server: http.Server): Promise<string> {
  closers.push(() => { server.close(); server.closeAllConnections() })
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)))
}

const tmp = () => mkdtempSync(join(tmpdir(), 'jarvis-router-'))
const jwt = (payload: object) => ['{"alg":"HS256"}', JSON.stringify(payload), 'sig'].map((p) => Buffer.from(p).toString('base64url')).join('.')

interface Seen { method: string; url: string; headers: http.IncomingHttpHeaders; body: string }

/**
 * Stands in for a Jarvis backend: logs `password` in as any email it owns,
 * goes through first-run setup when it owns none, and echoes its name on
 * everything else. `owns`: the API keys, app tokens and webhook ids it knows,
 * refused elsewhere with the real backend's answers.
 */
async function backend(name: string, emails: string[] = [], owns: string[] = []) {
  const seen: Seen[] = []
  const secretsPath = join(tmp(), 'secrets.json')
  const server = http.createServer((req, res) => {
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => {
      seen.push({ method: req.method!, url: req.url!, headers: req.headers, body })
      const json = (status: number, value: unknown, headers: http.OutgoingHttpHeaders = {}) =>
        res.writeHead(status, { 'content-type': 'application/json', ...headers }).end(JSON.stringify(value))
      if (req.url === '/api/auth/login') {
        const { email, password } = JSON.parse(body)
        return emails.includes(email) && password === 'password'
          ? json(200, { token: jwt({ id: 1, email }) }, { 'set-cookie': ['jarvis_account=evil.x; Path=/', 'other=1'] })
          : json(401, { error: 'Invalid credentials' })
      }
      if (req.url === '/api/auth/setup-status') {
        if (!emails.length) writeFileSync(secretsPath, JSON.stringify({ jwt: 'x', setupCode: `code-${name}` }))
        return json(200, { needsSetup: !emails.length })
      }
      if (req.url === '/api/auth/setup') {
        const { email, setupCode } = JSON.parse(body)
        if (emails.length || setupCode !== `code-${name}`) return json(403, { error: 'no' })
        emails.push(email)
        return json(200, { token: jwt({ id: 1, email }) })
      }
      const known = owns.includes(req.headers.authorization?.slice(7) ?? '')
      if (req.url === '/api/auth/me') return known ? json(200, { id: 1 }) : json(401, { error: 'Unauthorized' })
      if (req.url === '/api/connectors/_/proxy/') return json(404, { error: known ? 'Connector has no proxy' : 'Not found' })
      const hook = /^\/api\/hooks\/([^/]+)\//.exec(req.url!)
      if (hook && !owns.includes(hook[1])) return json(404, { error: 'Not found' })
      json(200, { backend: name })
    })
  })
  return { name, seen, owns, secretsPath, server, url: await listen(server) }
}

async function router(overrides: Partial<Config> & { defaultBackend: string }) {
  const config: Config = { dataDir: tmp(), signupOpen: false, defaultEmails: [], pool: [], maxAccounts: 5, ...overrides }
  return { config, url: await listen(createRouter(config)) }
}

const post = (url: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) })
const who = async (res: Response) => ((await res.json()) as { backend: string }).backend
const accountCookie = (res: Response) => res.headers.getSetCookie().find((c) => c.startsWith('jarvis_account='))
const pair = (setCookie: string | undefined) => setCookie!.split(';')[0]

/** A default install owning julia@, and one signed-up account, sam@, on a pool backend. */
async function twoAccounts() {
  const main = await backend('main', ['julia@example.com'])
  const spare = await backend('spare')
  const r = await router({ defaultBackend: main.url, signupOpen: true, pool: [{ url: spare.url, secretsPath: spare.secretsPath }] })
  const signup = await post(`${r.url}/api/auth/signup`, { email: 'Sam@Example.com', password: 'password' })
  assert.equal(signup.status, 200)
  return { main, spare, r, signup }
}

test('health is answered by the router, /internal never leaves it', async () => {
  const main = await backend('main')
  const r = await router({ defaultBackend: main.url })
  assert.deepEqual(await (await fetch(`${r.url}/health`)).json(), { ok: true })
  // Raw paths: fetch would tidy them up before sending.
  const status = (path: string) => new Promise<number>((resolve, reject) => {
    http.get(`${r.url}/`, { path }, (res) => { res.resume(); resolve(res.statusCode!) }).on('error', reject)
  })
  for (const path of ['/internal/x', '/internal', '/internal?a=1', '//internal/x', '/%69nternal/x', '/Internal/x', '/internal/../api/x', '/internal;x']) {
    assert.equal(await status(path), 404, path)
  }
  assert.equal(await status('/%zz'), 400)
  assert.equal(main.seen.length, 0)
  assert.equal(await status('/internals'), 200)
  assert.equal(main.seen.length, 1)
})

test('sign-up closed: status says so and the route is a 404', async () => {
  const main = await backend('main')
  const r = await router({ defaultBackend: main.url })
  assert.deepEqual(await (await fetch(`${r.url}/api/auth/signup-status`)).json(), { open: false })
  assert.equal((await post(`${r.url}/api/auth/signup`, { email: 'a@b.co', password: 'password' })).status, 404)
  assert.equal(main.seen.length, 0)
})

test('sign-up provisions a pool entry, sets it up with its code and returns the token', async () => {
  const { spare, r, signup } = await twoAccounts()
  assert.deepEqual(await (await fetch(`${r.url}/api/auth/signup-status`)).json(), { open: true })
  const setup = spare.seen.find((s) => s.url === '/api/auth/setup')!
  assert.deepEqual(JSON.parse(setup.body), { email: 'sam@example.com', password: 'password', setupCode: 'code-spare' })
  const { token } = (await signup.json()) as { token: string }
  assert.equal(JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()).email, 'sam@example.com')
  const cookie = accountCookie(signup)!
  assert.match(cookie, /^jarvis_account=[a-z2-7]{12}\.[\w-]{43}; HttpOnly; SameSite=Lax; Path=\/; Max-Age=34560000$/)
  assert.equal(await who(await fetch(`${r.url}/api/x`, { headers: { cookie: pair(cookie) } })), 'spare')

  const files = ['accounts.json', 'secret'].map((f) => statSync(join(r.config.dataDir, f)).mode & 0o777)
  assert.deepEqual([statSync(r.config.dataDir).mode & 0o777, ...files], [0o700, 0o600, 0o600])
})

test('sign-up refuses a taken email, a reserved one, bad input and an empty pool', async () => {
  const main = await backend('main', ['julia@example.com'])
  const spare = await backend('spare')
  const r = await router({ defaultBackend: main.url, signupOpen: true, defaultEmails: ['julia@example.com'], pool: [{ url: spare.url, secretsPath: spare.secretsPath }] })
  const signup = (email: unknown, password: unknown, ip: string) => post(`${r.url}/api/auth/signup`, { email, password }, { 'x-forwarded-for': ip })

  assert.equal((await signup('not-an-email', 'password', '1.1.1.1')).status, 400)
  assert.equal((await signup('sam@example.com', 'short', '1.1.1.1')).status, 400)
  assert.equal((await signup('JULIA@example.com', 'password', '1.1.1.1')).status, 409)
  assert.equal((await signup('sam@example.com', 'password', '1.1.1.1')).status, 200)
  const again = await signup('sam@example.com', 'password', '1.1.1.1')
  assert.equal(again.status, 409)
  assert.equal(accountCookie(again), undefined)
  assert.equal((await signup('kim@example.com', 'password', '1.1.1.1')).status, 503)
  assert.equal(spare.seen.filter((s) => s.url === '/api/auth/setup').length, 1)

  const big = await signup('big@example.com', 'p'.repeat(17 * 1024), '2.2.2.2')
  assert.equal(big.status, 413)
})

test('two sign-ups at once cannot share a pool entry or an email', async () => {
  const main = await backend('main')
  const spare = await backend('spare')
  const r = await router({ defaultBackend: main.url, signupOpen: true, pool: [{ url: spare.url, secretsPath: spare.secretsPath }] })
  const both = await Promise.all(['a@example.com', 'b@example.com'].map((email) => post(`${r.url}/api/auth/signup`, { email, password: 'password' })))
  assert.deepEqual(both.map((res) => res.status).sort(), [200, 503])
})

test('sign-up is limited to 5 an hour per client', async () => {
  const main = await backend('main')
  const r = await router({ defaultBackend: main.url, signupOpen: true })
  const from = (ip: string) => post(`${r.url}/api/auth/signup`, { email: 'a@example.com', password: 'password' }, { 'x-forwarded-for': `9.9.9.9, ${ip}` })
  for (let i = 0; i < 5; i++) assert.equal((await from('3.3.3.3')).status, 503)
  assert.equal((await from('3.3.3.3')).status, 429)
  assert.equal((await from('4.4.4.4')).status, 503)
})

test('login goes to the backend that owns the email and sets a valid account cookie', async () => {
  const { main, spare, r } = await twoAccounts()
  const body = '{"email":"sam@example.com",  "password":"password"}'
  const res = await fetch(`${r.url}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-proto': 'https' }, body })
  assert.equal(res.status, 200)
  assert.equal(spare.seen.at(-1)!.body, body) // unchanged, byte for byte
  assert.equal(main.seen.length, 0)
  const cookie = accountCookie(res)!
  assert.match(cookie, /; Secure$/)
  // The backend's own cookies pass, its attempt at ours does not.
  assert.deepEqual(res.headers.getSetCookie(), ['other=1', cookie])
  assert.equal(await who(await fetch(`${r.url}/api/x`, { headers: { cookie: pair(cookie) } })), 'spare')
})

test('an unknown email logs in on the default backend, and is claimed only on success', async () => {
  const { main, spare, r } = await twoAccounts()
  const signup = () => post(`${r.url}/api/auth/signup`, { email: 'julia@example.com', password: 'password' })

  const wrong = await post(`${r.url}/api/auth/login`, { email: 'Julia@example.com', password: 'nope' })
  assert.equal(wrong.status, 401)
  assert.equal(accountCookie(wrong), undefined)
  assert.equal(main.seen.length, 1)
  assert.equal((await signup()).status, 503) // not claimed: refused for lack of room, not for the email

  const right = await post(`${r.url}/api/auth/login`, { email: 'julia@example.com', password: 'password' })
  assert.equal(right.status, 200)
  assert.match(accountCookie(right)!, /^jarvis_account=default\./)
  assert.equal((await signup()).status, 409)
  assert.equal(await who(await fetch(`${r.url}/api/x`, { headers: { cookie: pair(accountCookie(right)) } })), 'main')
  assert.equal(spare.seen.filter((s) => s.url === '/api/auth/login').length, 0)
})

test('a JWT routes by its email wherever it rides, whatever the cookie says', async () => {
  const { r, signup } = await twoAccounts()
  const sam = jwt({ id: 1, email: 'sam@example.com' })
  const julia = jwt({ id: 1, email: 'julia@example.com' })
  const samCookie = pair(accountCookie(signup))
  const login = await post(`${r.url}/api/auth/login`, { email: 'julia@example.com', password: 'password' })
  const defaultCookie = pair(accountCookie(login))
  const get = (path: string, headers: Record<string, string>) => fetch(`${r.url}${path}`, { headers }).then(who)

  assert.equal(await get('/api/x', { authorization: `Bearer ${sam}`, cookie: defaultCookie }), 'spare')
  assert.equal(await get(`/api/x?token=${sam}`, { cookie: defaultCookie }), 'spare')
  assert.equal(await get('/api/x', { cookie: `${defaultCookie}; jarvis_session=${sam}` }), 'spare')
  assert.equal(await get('/api/x', { cookie: `jarvis_app=${sam}; ${defaultCookie}` }), 'spare')
  assert.equal(await get('/api/x', { authorization: `Bearer ${julia}`, cookie: samCookie }), 'main')
  assert.equal(await get('/api/x', { authorization: `Bearer ${jwt({ id: 1, email: 'stranger@example.com' })}`, cookie: samCookie }), 'main')
  // Not a JWT (an API key, an app token): the cookie decides.
  assert.equal(await get('/api/x', { authorization: 'Bearer jv_notajwt', cookie: samCookie }), 'spare')
})

test('the account cookie alone is followed; tampered or absent means default', async () => {
  const { r, signup } = await twoAccounts()
  const cookie = pair(accountCookie(signup))
  const get = (c?: string) => fetch(`${r.url}/api/x`, { headers: c ? { cookie: c } : {} }).then(who)
  assert.equal(await get(cookie), 'spare')
  assert.equal(await get(), 'main')
  assert.equal(await get(cookie.slice(0, -2) + (cookie.at(-2) === 'A' ? 'B' : 'A') + cookie.at(-1)), 'main')
  assert.equal(await get(cookie.replace(/=[a-z2-7]{12}/, '=aaaaaaaaaaaa')), 'main')
  assert.equal(await get(`jarvis_account=${cookie.split('=')[1].split('.')[0]}`), 'main')
})

test('upstream sees the request as sent, minus the account cookie', async () => {
  const { spare, r, signup } = await twoAccounts()
  const cookie = pair(accountCookie(signup))
  await fetch(`${r.url}/api/x?token=abc&q=1`, { headers: { cookie: `a=1; ${cookie}; jarvis_session=opaque`, 'x-forwarded-for': '7.7.7.7', 'x-forwarded-proto': 'https', host: 'jarvis.example' } })
  const got = spare.seen.at(-1)!
  assert.equal(got.url, '/api/x?token=abc&q=1')
  assert.equal(got.headers.cookie, 'a=1; jarvis_session=opaque')
  assert.equal(got.headers['x-forwarded-for'], '7.7.7.7')
  assert.equal(got.headers['x-forwarded-proto'], 'https')

  await fetch(`${r.url}/api/x`, { headers: { cookie } })
  assert.equal(spare.seen.at(-1)!.headers.cookie, undefined)
})

test('Host goes through unchanged', async () => {
  const main = await backend('main')
  const r = await router({ defaultBackend: main.url })
  await new Promise<void>((resolve, reject) => {
    http.get(`${r.url}/api/x`, { headers: { host: 'jarvis.example' } }, (res) => res.resume().on('end', resolve)).on('error', reject)
  })
  assert.equal(main.seen.at(-1)!.headers.host, 'jarvis.example')
})

test('a backend that is down is a 502 with the "starting" message', async () => {
  const r = await router({ defaultBackend: 'http://127.0.0.1:1' })
  const res = await fetch(`${r.url}/api/x`)
  assert.equal(res.status, 502)
  assert.deepEqual(await res.json(), { error: 'Jarvis is starting, try again in a moment' })
})

test('server-sent events arrive as they are written, and a client leaving ends the upstream', async () => {
  let second = () => {}
  let upstreamClosed = () => {}
  const closed = new Promise<void>((resolve) => (upstreamClosed = resolve))
  const sse = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.write('data: one\n\n')
    second = () => res.write('data: two\n\n')
    req.on('close', upstreamClosed)
  })
  const r = await router({ defaultBackend: await listen(sse) })
  const abort = new AbortController()
  const res = await fetch(`${r.url}/api/events`, { signal: abort.signal })
  assert.equal(res.headers.get('content-type'), 'text/event-stream')
  const reader = res.body!.getReader()
  const text = async () => new TextDecoder().decode((await reader.read()).value)
  assert.equal(await text(), 'data: one\n\n') // the upstream response is still open here
  second()
  assert.equal(await text(), 'data: two\n\n')
  abort.abort()
  await closed
})

test('a request body is streamed up, not buffered', async () => {
  let gotFirst = () => {}
  const first = new Promise<void>((resolve) => (gotFirst = resolve))
  const upload = http.createServer((req, res) => {
    let size = 0
    req.on('data', (c: Buffer) => { size += c.length; gotFirst() })
    req.on('end', () => res.end(String(size)))
  })
  const r = await router({ defaultBackend: await listen(upload) })
  const answer = new Promise<string>((resolve, reject) => {
    const req = http.request(`${r.url}/api/upload`, { method: 'POST' }, (res) => {
      let body = ''
      res.on('data', (c) => (body += c)).on('end', () => resolve(body))
    })
    req.on('error', reject)
    req.write('x'.repeat(1000))
    first.then(() => req.end('y'.repeat(50_000))) // the rest only once the backend has the start
  })
  assert.equal(await answer, '51000')
})

test('a WebSocket upgrade passes through, both ways, to the right backend', async () => {
  const { spare, r, signup } = await twoAccounts()
  spare.server.on('upgrade', (req, socket) => {
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nX-Cookie: ${req.headers.cookie ?? 'none'}\r\n\r\n`)
    socket.on('data', (d) => socket.write(`echo:${d}`))
    socket.on('end', () => socket.end())
  })
  const url = new URL(`${r.url}/api/browser/ws?token=${jwt({ id: 1, email: 'sam@example.com' })}`)
  const echoed = await new Promise<string>((resolve, reject) => {
    const req = http.request(url, { headers: { connection: 'Upgrade', upgrade: 'websocket', cookie: pair(accountCookie(signup)) } })
    req.on('error', reject)
    req.on('response', (res) => reject(new Error(`not upgraded: ${res.statusCode}`)))
    req.on('upgrade', (res, socket) => {
      assert.equal(res.statusCode, 101)
      assert.equal(res.headers['x-cookie'], 'none')
      socket.write('ping')
      socket.once('data', (d) => { socket.destroy(); resolve(String(d)) })
    })
    req.end()
  })
  assert.equal(echoed, 'echo:ping')
})

test('the registry and the cookie secret survive a restart', async () => {
  const { main, spare, r, signup } = await twoAccounts()
  await post(`${r.url}/api/auth/login`, { email: 'julia@example.com', password: 'password' })
  const again = await router({ ...r.config })

  const stored = JSON.parse(readFileSync(join(r.config.dataDir, 'accounts.json'), 'utf8')) as Array<{ id: string; email: string; backend: string }>
  assert.deepEqual(stored.map((a) => [a.email, a.backend]), [['sam@example.com', spare.url], ['julia@example.com', 'default']])

  assert.equal(await who(await fetch(`${again.url}/api/x`, { headers: { cookie: pair(accountCookie(signup)) } })), 'spare')
  const before = spare.seen.length
  assert.equal((await post(`${again.url}/api/auth/login`, { email: 'sam@example.com', password: 'password' })).status, 200)
  assert.equal(spare.seen.length, before + 1)
  // Both emails are still taken, and so is the pool entry.
  assert.equal((await post(`${again.url}/api/auth/signup`, { email: 'sam@example.com', password: 'password' })).status, 409)
  assert.equal((await post(`${again.url}/api/auth/signup`, { email: 'julia@example.com', password: 'password' })).status, 409)
  assert.equal((await post(`${again.url}/api/auth/signup`, { email: 'new@example.com', password: 'password' })).status, 503)
  assert.equal(main.seen.filter((s) => s.url === '/api/auth/setup').length, 0)
})

/** Stands in for accounts/launcher.mjs: logs each command, answers `reply`'s verdict. */
async function launcherSocket(reply: (cmd: string) => string | Error | Promise<string> = (cmd) => (cmd === 'setup-code' ? 'c0de' : 'ready')) {
  const asked: string[] = []
  const path = join(tmp(), 'l.sock')
  const server = net.createServer((conn) => {
    conn.on('data', async (line) => {
      const { cmd, id } = JSON.parse(String(line))
      asked.push(`${cmd} ${id}`)
      const answer = await reply(cmd)
      conn.end(JSON.stringify(answer instanceof Error ? { ok: false, error: answer.message } : { ok: true, result: answer }) + '\n')
    })
  })
  closers.push(() => server.close())
  await new Promise<void>((resolve) => server.listen(path, resolve))
  return { path, asked }
}

const ID = 'abcdefghijkl'
const kim = { id: ID, email: 'kim@example.com', backend: `http://acct-${ID}:3005` }

test('launcher socket: provisioning starts the account, then reads its setup code', async () => {
  const l = await launcherSocket()
  assert.deepEqual(await socketLauncher(l.path, 'http://main').provision(ID), { url: `http://acct-${ID}:3005`, setupCode: 'c0de' })
  assert.deepEqual(l.asked, [`up ${ID}`, `setup-code ${ID}`])

  const broken = await launcherSocket((cmd) => (cmd === 'up' ? new Error('did not start') : 'stopped'))
  await assert.rejects(socketLauncher(broken.path, 'http://main').provision(ID), /did not start/)
  assert.deepEqual(broken.asked, [`up ${ID}`, `down ${ID}`])
  await assert.rejects(socketLauncher('/nonexistent/l.sock', 'http://main').provision(ID), /ENOENT/)
})

test('launcher socket: an account is started once, and again after it was unreachable or failed', async () => {
  let fail = false
  const l = await launcherSocket(() => (fail ? new Error('no') : 'ready'))
  const launcher = socketLauncher(l.path, 'http://main')
  assert.equal(await launcher.urlFor({ id: 'default', email: '', backend: 'default' }), 'http://main')
  assert.equal(l.asked.length, 0)
  assert.deepEqual(await Promise.all([launcher.urlFor(kim), launcher.urlFor(kim)]), [kim.backend, kim.backend])
  await launcher.urlFor(kim)
  assert.equal(l.asked.length, 1)
  launcher.unreachable!(kim)
  fail = true
  await assert.rejects(launcher.urlFor(kim))
  fail = false
  await launcher.urlFor(kim)
  assert.equal(l.asked.length, 3)
})

test('launcher socket: a request the backend did not take makes the next one start it', async () => {
  const main = await backend('main')
  const l = await launcherSocket()
  const dataDir = tmp()
  writeFileSync(join(dataDir, 'accounts.json'), JSON.stringify([kim]))
  const r = await router({ dataDir, defaultBackend: main.url, launcherSocket: l.path })
  const get = () => fetch(`${r.url}/api/x`, { headers: { authorization: `Bearer ${jwt({ email: kim.email })}` } })
  // acct-<id> resolves nowhere here: every request is a 502.
  assert.equal((await get()).status, 502)
  assert.equal((await get()).status, 502)
  assert.deepEqual(l.asked, [`up ${ID}`, `up ${ID}`])
  assert.equal(main.seen.length, 0)
})

test('launcher socket: a sign-up that fails stops what it started, and records nothing', async () => {
  const main = await backend('main')
  const l = await launcherSocket()
  const r = await router({ defaultBackend: main.url, signupOpen: true, launcherSocket: l.path })
  assert.equal((await post(`${r.url}/api/auth/signup`, { email: 'kim@example.com', password: 'password' })).status, 502)
  assert.deepEqual(l.asked.map((a) => a.split(' ')[0]), ['up', 'setup-code', 'down'])
  assert.equal(new Set(l.asked.map((a) => a.split(' ')[1])).size, 1)
})

test('sign-up stops at the account cap, the default install not counted', async () => {
  const main = await backend('main', ['julia@example.com'])
  const spares = await Promise.all([backend('one'), backend('two')])
  const r = await router({ defaultBackend: main.url, signupOpen: true, maxAccounts: 1, pool: spares.map(({ url, secretsPath }) => ({ url, secretsPath })) })
  await post(`${r.url}/api/auth/login`, { email: 'julia@example.com', password: 'password' })
  const signup = (email: string) => post(`${r.url}/api/auth/signup`, { email, password: 'password' })
  assert.equal((await signup('sam@example.com')).status, 200)
  assert.equal((await signup('kim@example.com')).status, 503)
  assert.equal(spares[1].seen.length, 0)
})

const KEY = `jarvis_sk_${'k'.repeat(43)}`
const APP = 'a'.repeat(32)
const HOOK = '3f2b8c1e-0d4a-4b6f-9a7e-5c1d2e3f4a5b'
const PROBES = ['/api/auth/me', '/api/connectors/_/proxy/']
const probes = (b: { seen: Seen[] }) => b.seen.filter((s) => PROBES.includes(s.url)).length
const bearer = (credential: string) => ({ headers: { authorization: `Bearer ${credential}` } })

test('an API key reaches its account, and is looked for once', async () => {
  const { main, spare, r } = await twoAccounts()
  spare.owns.push(KEY)
  spare.seen.length = 0
  assert.equal(await who(await fetch(`${r.url}/api/x`, bearer(KEY))), 'spare')
  assert.equal(await who(await post(`${r.url}/api/x?token=${KEY}`, { a: 1 })), 'spare')
  assert.equal(await who(await fetch(`${r.url}/api/x`, { headers: { cookie: `jarvis_session=${KEY}` } })), 'spare')
  assert.deepEqual(main.seen.map((s) => s.url), ['/api/auth/me'])
  assert.equal(probes(spare), 1)
  assert.equal(spare.seen.length, 4)
})

test("the default account's key is asked about once, and only there", async () => {
  const { main, spare, r } = await twoAccounts()
  main.owns.push(KEY)
  spare.seen.length = 0
  for (let i = 0; i < 3; i++) assert.equal(await who(await fetch(`${r.url}/api/x`, bearer(KEY))), 'main')
  assert.deepEqual(main.seen.map((s) => s.url), ['/api/auth/me', '/api/x', '/api/x', '/api/x'])
  assert.equal(spare.seen.length, 0)
})

test('with no other account, nothing is asked: the default gets everything as before', async () => {
  const main = await backend('main')
  const r = await router({ defaultBackend: main.url })
  assert.equal(await who(await fetch(`${r.url}/api/x`, bearer(KEY))), 'main')
  assert.equal(await who(await fetch(`${r.url}/api/x?token=${APP}`)), 'main')
  assert.equal((await post(`${r.url}/api/hooks/${HOOK}/trigger`, {})).status, 404)
  assert.equal(main.seen.length, 3)
})

test('a credential nobody knows is asked about once per backend, then refused from memory', async () => {
  const { main, spare, r } = await twoAccounts()
  spare.seen.length = 0
  // Together, then again: one search.
  const all = await Promise.all([1, 2, 3].map(() => fetch(`${r.url}/api/x`, bearer(KEY))))
  assert.deepEqual([...all, await fetch(`${r.url}/api/x`, bearer(KEY))].map((res) => res.status), [401, 401, 401, 401])
  assert.equal((await fetch(`${r.url}/api/apps/x/?token=${APP}`)).status, 404)
  assert.equal((await fetch(`${r.url}/api/apps/x/?token=${APP}`)).status, 404)
  assert.deepEqual([main.seen.length, spare.seen.length], [2, 2])
  // A dead cookie does not stand in the way of what needs no credential.
  assert.equal(await who(await fetch(`${r.url}/api/x`, { headers: { cookie: `jarvis_session=${KEY}` } })), 'main')
})

test('a backend that cannot tell does not make a credential nobody\'s', async () => {
  const { spare, r } = await twoAccounts()
  spare.owns.push(KEY)
  const down = await router({ ...r.config, defaultBackend: 'http://127.0.0.1:1' })
  assert.equal(await who(await fetch(`${down.url}/api/x`, bearer(KEY))), 'spare')
  const other = KEY.replace(/k$/, 'z')
  assert.equal((await fetch(`${down.url}/api/x`, bearer(other))).status, 502) // sent to the default, as before
})

test("an app token reaches its account, whoever the visitor is signed in as", async () => {
  const { main, spare, r } = await twoAccounts()
  spare.owns.push(APP)
  const julia = jwt({ id: 1, email: 'julia@example.com' })
  const get = (path: string, headers: Record<string, string>) => fetch(`${r.url}${path}`, { headers }).then(who)
  assert.equal(await get(`/api/apps/x/?token=${APP}`, { cookie: `jarvis_session=${julia}` }), 'spare')
  assert.equal(await get(`/api/apps/x/?token=${APP}`, { authorization: `Bearer ${julia}` }), 'spare') // the URL first, on apps
  assert.equal(await get('/api/apps/x/style.css', { cookie: `jarvis_session=${julia}; jarvis_app=${APP}` }), 'spare')
  assert.equal(await get(`/api/connectors/drive/proxy/a?token=${APP}`, { cookie: `jarvis_session=${julia}` }), 'spare')
  // Elsewhere the header comes first.
  assert.equal(await get(`/api/x?token=${APP}`, { authorization: `Bearer ${julia}` }), 'main')
  assert.equal(probes(main), 1)
  assert.equal(probes(spare), 1)
})

test('a webhook goes to the account that has it, once', async () => {
  const { main, spare, r } = await twoAccounts()
  spare.owns.push(HOOK)
  spare.seen.length = 0
  const call = (what: string) => post(`${r.url}/api/hooks/${HOOK}/${what}`, { n: 1 })
  assert.equal(await who(await call('trigger')), 'spare')
  assert.deepEqual(spare.seen.map((s) => [s.method, s.url, s.body]), [['POST', `/api/hooks/${HOOK}/trigger`, '{"n":1}']])
  assert.equal(await who(await call('trigger')), 'spare')
  assert.equal(main.seen.length, 1) // only the first call, which it refused
  assert.equal(spare.seen.length, 2)
  assert.equal([...main.seen, ...spare.seen].filter((s) => s.url.endsWith('/cancel')).length, 0)
  await call('cancel')
  assert.deepEqual([main.seen.length, spare.seen.length], [1, 3])
})

test('a webhook the default takes, or fails, is not tried elsewhere', async () => {
  const { main, spare, r } = await twoAccounts()
  main.owns.push(HOOK)
  spare.seen.length = 0
  assert.equal(await who(await post(`${r.url}/api/hooks/${HOOK}/trigger`, {})), 'main')
  assert.equal(main.seen.length, 1)
  assert.equal(spare.seen.length, 0)

  let hits = 0
  const dying = http.createServer((req, res) => {
    hits++
    if (hits === 1) return void res.writeHead(504).end('{}')
    req.socket.destroy() // took the call, then died: it may have fired
  })
  const again = await router({ ...r.config, dataDir: r.config.dataDir, defaultBackend: await listen(dying) })
  const other = HOOK.replace(/^3/, '4')
  assert.equal((await post(`${again.url}/api/hooks/${other}/trigger`, {})).status, 504)
  assert.equal((await post(`${again.url}/api/hooks/${other}/trigger`, {})).status, 502)
  assert.equal(hits, 2)
  assert.equal(spare.seen.length, 0)
})

test('a webhook nobody has is a 404, then only the default is asked', async () => {
  const { main, spare, r } = await twoAccounts()
  spare.seen.length = 0
  const call = () => post(`${r.url}/api/hooks/${HOOK}/trigger`, {})
  assert.equal((await call()).status, 404)
  assert.equal((await call()).status, 404)
  assert.deepEqual([main.seen.length, spare.seen.length], [2, 1])
  main.owns.push(HOOK) // enabled in the meantime
  assert.equal((await call()).status, 200)
  assert.equal((await post(`${r.url}/api/hooks/${HOOK.replace(/^3/, '4')}/trigger`, 'x'.repeat(1024 * 1024))).status, 413)
})

test('owners survive a restart, as hashes in a private file', async () => {
  const { spare, r } = await twoAccounts()
  spare.owns.push(KEY, HOOK)
  await fetch(`${r.url}/api/x`, bearer(KEY))
  await post(`${r.url}/api/hooks/${HOOK}/trigger`, {})
  const file = join(r.config.dataDir, 'owners.json')
  assert.equal(statSync(file).mode & 0o777, 0o600)
  const stored = readFileSync(file, 'utf8')
  assert.equal(JSON.parse(stored).length, 2)
  assert.ok(!stored.includes('kkkk') && !stored.includes(HOOK))

  const main = await backend('main2')
  const again = await router({ ...r.config, defaultBackend: main.url })
  assert.equal(await who(await fetch(`${again.url}/api/x`, bearer(KEY))), 'spare')
  assert.equal(await who(await post(`${again.url}/api/hooks/${HOOK}/trigger`, {})), 'spare')
  assert.equal(main.seen.length, 0)
})

/** One launcher account, whose backend only listens between an `up` and a `stop`. */
async function sleeper() {
  const main = await backend('main')
  const seen: string[] = []
  const server = http.createServer((req, res) => {
    let body = ''
    req.on('data', (c) => (body += c)).on('end', () => {
      seen.push(`${req.method} ${body}`)
      res.end('awake')
    })
  })
  server.on('upgrade', (_req, socket) => socket.end('HTTP/1.1 101 Switching Protocols\r\nUpgrade: x\r\nConnection: Upgrade\r\n\r\n'))
  // Another port each time: a freed one could be taken by a test's connection.
  let url = 'http://127.0.0.1:1'
  const stop = () => new Promise<void>((resolve) => {
    url = 'http://127.0.0.1:1'
    server.close(() => resolve())
    server.closeAllConnections()
  })
  const state = { startable: true }
  const l = await launcherSocket(async () => {
    if (state.startable && !server.listening) url = await listen(server)
    return 'ready'
  })
  const dataDir = tmp()
  writeFileSync(join(dataDir, 'accounts.json'), JSON.stringify([kim]))
  const r = await router({ dataDir, defaultBackend: main.url, launcherSocket: l.path, accountUrl: () => url })
  return { r, l, stop, seen, state, auth: { authorization: `Bearer ${jwt({ email: kim.email })}` } }
}

test('an account stopped behind our back is started again without the client noticing', async () => {
  const { r, l, stop, seen, state, auth } = await sleeper()
  const get = () => fetch(`${r.url}/api/x`, { headers: auth })
  assert.equal(await (await get()).text(), 'awake')
  assert.equal(l.asked.length, 1)

  await stop()
  assert.equal(await (await get()).text(), 'awake')
  assert.equal(l.asked.length, 2)

  await stop()
  // Streamed, not buffered, and still whole: it is not read before there is a connection.
  const body = 'x'.repeat(300_000)
  assert.equal(await (await fetch(`${r.url}/api/x`, { method: 'POST', headers: auth, body })).text(), 'awake')
  assert.equal(seen.at(-1), `POST ${body}`)

  await stop()
  const status = await new Promise((resolve, reject) => {
    http.get(`${r.url}/ws`, { headers: { ...auth, connection: 'Upgrade', upgrade: 'x' } }, (res) => { res.resume(); resolve(res.statusCode) })
      .on('upgrade', (res, socket) => { socket.destroy(); resolve(res.statusCode) }).on('error', reject)
  })
  assert.equal(status, 101)
  assert.equal(l.asked.length, 4)

  await stop()
  state.startable = false
  assert.equal((await get()).status, 502) // once more, not for ever
  assert.equal(l.asked.length, 5)
})

test('looking for an owner never starts an account', async () => {
  const { r, l } = await sleeper()
  assert.equal(await who(await fetch(`${r.url}/api/x`, bearer(KEY))), 'main')
  assert.equal((await post(`${r.url}/api/hooks/${HOOK}/trigger`, {})).status, 404)
  assert.equal(l.asked.length, 0)
})
