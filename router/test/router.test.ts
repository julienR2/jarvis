import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import net, { type AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { manifestRoutes } from '../../backend/src/routes/manifest.ts'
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
      if (req.url === '/api/auth/me') {
        // As the real one: a session of its own, or an API key, with the same answer but for `via`.
        const claims = req.headers.authorization?.split('.')[1]
        const email = claims && JSON.parse(Buffer.from(claims, 'base64url').toString()).email
        const session = emails.includes(email) && req.headers.authorization === `Bearer ${jwt({ id: 1, email })}`
        if (!session && !known) return json(401, { error: 'Unauthorized' })
        return json(200, { id: 1, email: session ? email : emails[0], via: session ? 'session' : 'api-key', onboarded: true })
      }
      if (req.url === '/api/connectors/_/proxy/') return json(404, { error: known ? 'Connector has no proxy' : 'Not found' })
      const hook = /^\/api\/hooks\/([^/]+)\//.exec(req.url!)
      if (hook && !owns.includes(hook[1])) return json(404, { error: 'Not found' })
      json(200, { backend: name })
    })
  })
  return { name, seen, owns, secretsPath, server, url: await listen(server) }
}

async function router(overrides: Partial<Config>) {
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

const JULIA = jwt({ id: 1, email: 'julia@example.com' })
const SAM = jwt({ id: 1, email: 'sam@example.com' })

/** A request to the router with any Host, as `julia` unless told otherwise. */
function call(base: string, method: string, path: string, { token = JULIA, body, headers = {} }: { token?: string; body?: unknown; headers?: Record<string, string> } = {}) {
  return new Promise<{ status: number; json: any; headers: http.IncomingHttpHeaders }>((resolve, reject) => {
    const auth: Record<string, string> = token ? { authorization: `Bearer ${token}` } : {}
    const req = http.request(base, { method, path, headers: { 'content-type': 'application/json', ...auth, ...headers } }, (res) => {
      let text = ''
      res.on('data', (c) => (text += c)).on('end', () => resolve({ status: res.statusCode!, json: text ? JSON.parse(text) : undefined, headers: res.headers }))
    })
    req.on('error', reject)
    req.end(body === undefined ? undefined : JSON.stringify(body))
  })
}

/** Sign-up closed, julia@ on the default install, and spare backends to invite people to. */
async function byInvitation(spares = 1, overrides: Partial<Config> = {}) {
  const main = await backend('main', ['julia@example.com'])
  const pool = await Promise.all(Array.from({ length: spares }, (_, i) => backend(`spare${i}`)))
  const r = await router({ defaultBackend: main.url, pool: pool.map(({ url, secretsPath }) => ({ url, secretsPath })), ...overrides })
  const invite = async (body: unknown = {}) => {
    const res = await call(r.url, 'POST', '/api/accounts/invites', { body })
    assert.equal(res.status, 201)
    return { ...res.json, token: new URL(res.json.url).searchParams.get('invite') } as { id: string; url: string; expiresAt: number; token: string }
  }
  const signup = (email: string, invite: unknown, password = 'password') => post(`${r.url}/api/auth/signup`, { email, password, invite })
  const status = async (token: string) => (await fetch(`${r.url}/api/auth/signup-status?invite=${token}`)).json()
  return { main, pool, r, invite, signup, status }
}

test('admin routes are a 404 to anyone but a session of the default install', async () => {
  const { main, spare, r } = await twoAccounts()
  main.owns.push(KEY)
  const [sam] = (await call(r.url, 'GET', '/api/accounts')).json.accounts
  const { id: inviteId } = (await call(r.url, 'POST', '/api/accounts/invites', { body: {} })).json
  const [, claims, sig] = JULIA.split('.')
  const strangers = {
    nobody: { token: '' },
    'other account': { token: SAM },
    'API key of the default': { token: KEY },
    'forged session': { token: `${Buffer.from('{"alg":"none"}').toString('base64url')}.${claims}.${sig}` },
    'unknown email': { token: jwt({ id: 1, email: 'stranger@example.com' }) },
    'session in a cookie': { token: '', headers: { cookie: `jarvis_session=${JULIA}` } },
  }
  spare.seen.length = 0
  for (const [name, as] of Object.entries(strangers)) {
    for (const [method, path] of [['GET', ''], ['POST', '/invites'], ['DELETE', `/invites/${inviteId}`], ['DELETE', `/${sam.id}`], ['GET', '/nothing']]) {
      const res = await call(r.url, method, `/api/accounts${path}`, { ...as, ...(method === 'POST' ? { body: { note: 'x' } } : {}) })
      assert.deepEqual([res.status, res.json], [404, { error: 'Not found' }], `${name}: ${method} ${path}`)
    }
  }
  // Another account's session is not even shown to the default install.
  assert.ok(!main.seen.some((s) => s.headers.authorization === `Bearer ${SAM}`))
  assert.equal(spare.seen.length, 0)
  const after = (await call(r.url, 'GET', '/api/accounts')).json
  assert.deepEqual([after.accounts.length, after.invites.length], [1, 1])
  for (const [method, path] of [['GET', '/nothing'], ['PUT', ''], ['GET', '/invites'], ['DELETE', '/default'], ['DELETE', '/invites/none'], ['POST', '/me']]) {
    assert.equal((await call(r.url, method, `/api/accounts${path}`)).status, 404, `${method} ${path}`)
  }
})

test('an admin is asked about once a minute, and their email is claimed', async () => {
  const { main, r } = await byInvitation(1, { signupOpen: true })
  const asked = () => main.seen.filter((s) => s.url === '/api/auth/me').length
  assert.equal((await call(r.url, 'GET', '/api/accounts', { headers: { 'x-forwarded-for': '7.7.7.7' } })).status, 200)
  assert.equal(main.seen[0].headers['x-forwarded-for'], '7.7.7.7')
  await call(r.url, 'GET', '/api/accounts')
  assert.equal(asked(), 1)
  assert.equal((await post(`${r.url}/api/auth/signup`, { email: 'julia@example.com', password: 'password' })).status, 409)

  const realNow = Date.now
  try {
    Date.now = () => realNow() + 61_000
    main.server.close()
    main.server.closeAllConnections()
    assert.equal((await call(r.url, 'GET', '/api/accounts')).status, 404) // not vouched for any more
  } finally {
    Date.now = realNow
  }
})

test('accounts and invitations are listed; an invitation shows its link once and can be revoked', async () => {
  const { r, invite, signup, status } = await byInvitation(1, { maxAccounts: 3 })
  const before = Math.floor(Date.now() / 1000)
  const res = await call(r.url, 'POST', '/api/accounts/invites', { body: { note: ' Sam ' }, headers: { host: 'jarvis.example', 'x-forwarded-proto': 'https, http' } })
  assert.equal(res.status, 201)
  assert.deepEqual(Object.keys(res.json).sort(), ['expiresAt', 'id', 'url'])
  assert.match(res.json.url, /^https:\/\/jarvis\.example\/login\?invite=[\w-]{43}$/)
  assert.ok(Math.abs(res.json.expiresAt - before - 7 * 24 * 3600) <= 2)
  const token = res.json.url.split('=')[1]
  const second = await invite()
  assert.match(second.url, /^http:\/\/127\.0\.0\.1:\d+\/login\?invite=/)

  assert.equal((await signup('sam@example.com', token)).status, 200)
  const list = (await call(r.url, 'GET', '/api/accounts')).json
  assert.equal(list.max, 3)
  assert.deepEqual(list.accounts.map((a: any) => [a.email, typeof a.id, a.createdAt >= before]), [['sam@example.com', 'string', true]])
  assert.deepEqual(list.invites, [{ id: second.id, note: '', createdAt: list.invites[0].createdAt, expiresAt: second.expiresAt }])

  assert.equal((await call(r.url, 'DELETE', `/api/accounts/invites/${second.id}`)).status, 204)
  assert.deepEqual(await status(second.token), { open: false, invite: 'invalid' })
  assert.equal((await signup('kim@example.com', second.token)).status, 403)
  assert.equal((await call(r.url, 'DELETE', `/api/accounts/invites/${second.id}`)).status, 404)
})

test('invitations: notes are short, twenty are pending at most, only hashes are kept', async () => {
  const { r, invite } = await byInvitation()
  const create = (body: unknown) => call(r.url, 'POST', '/api/accounts/invites', { body })
  assert.equal((await create({ note: 'x'.repeat(81) })).status, 400)
  assert.equal((await create({ note: 5 })).status, 400)
  const first = await invite({ note: 'x'.repeat(80) })
  for (let i = 1; i < 20; i++) await invite()
  assert.equal((await create({})).status, 409)
  const file = join(r.config.dataDir, 'invites.json')
  assert.equal(statSync(file).mode & 0o777, 0o600)
  assert.ok(!readFileSync(file, 'utf8').includes(first.token))
  await call(r.url, 'DELETE', `/api/accounts/invites/${first.id}`)
  assert.equal((await create({})).status, 201)
})

test('with sign-up closed, an invitation lets one person in', async () => {
  const { r, invite, signup, status } = await byInvitation(2)
  assert.deepEqual(await (await fetch(`${r.url}/api/auth/signup-status`)).json(), { open: false })
  assert.deepEqual(await status('nonsense'), { open: false, invite: 'invalid' })
  assert.deepEqual(await status(''), { open: false, invite: 'invalid' })
  assert.equal((await signup('sam@example.com', undefined)).status, 404)
  const refused = await signup('sam@example.com', 'nonsense')
  assert.equal(refused.status, 403)
  assert.deepEqual(await refused.json(), { error: 'This invitation is no longer valid' })

  const { token } = await invite()
  // Refusals leave it usable.
  assert.equal((await signup('sam@example.com', token, 'short')).status, 400)
  assert.equal((await signup('julia@example.com', token)).status, 409)
  assert.deepEqual(await status(token), { open: false, invite: 'valid' })
  const both = await Promise.all(['a@example.com', 'b@example.com'].map((email) => signup(email, token)))
  assert.deepEqual(both.map((res) => res.status).sort(), [200, 403])
  assert.deepEqual(await status(token), { open: false, invite: 'invalid' })
  assert.equal((await signup('c@example.com', token)).status, 403)
})

test('an invitation survives a failed creation, and a restart', async () => {
  const { r, invite, signup } = await byInvitation(0)
  const { token } = await invite()
  assert.equal((await signup('sam@example.com', token)).status, 503)
  const spare = await backend('spare')
  const again = await router({ ...r.config, pool: [{ url: spare.url, secretsPath: spare.secretsPath }] })
  assert.equal((await post(`${again.url}/api/auth/signup`, { email: 'sam@example.com', password: 'password', invite: token })).status, 200)
  const third = await router({ ...r.config })
  assert.equal((await post(`${third.url}/api/auth/signup`, { email: 'kim@example.com', password: 'password', invite: token })).status, 403)
})

test('an expired invitation is refused and no longer listed', async () => {
  const { r, invite } = await byInvitation()
  const { token } = await invite()
  const file = join(r.config.dataDir, 'invites.json')
  const stored = JSON.parse(readFileSync(file, 'utf8'))
  writeFileSync(file, JSON.stringify(stored.map((i: object) => ({ ...i, expiresAt: Math.floor(Date.now() / 1000) }))))
  const again = await router({ ...r.config })
  assert.equal((await post(`${again.url}/api/auth/signup`, { email: 'sam@example.com', password: 'password', invite: token })).status, 403)
  assert.deepEqual(await (await fetch(`${again.url}/api/auth/signup-status?invite=${token}`)).json(), { open: false, invite: 'invalid' })
  assert.deepEqual((await call(again.url, 'GET', '/api/accounts')).json.invites, [])
})

test('open sign-up needs no invitation, but uses up a valid one', async () => {
  const { invite, signup, status } = await byInvitation(2, { signupOpen: true })
  assert.equal((await signup('sam@example.com', 'nonsense')).status, 200)
  const { token } = await invite()
  assert.deepEqual(await status(token), { open: true, invite: 'valid' })
  assert.equal((await signup('kim@example.com', token)).status, 200)
  assert.deepEqual(await status(token), { open: true, invite: 'invalid' })
})

test('a deleted account can neither log in nor be reached, and frees its place', async () => {
  const { main, spare, r, signup } = await twoAccounts()
  spare.owns.push(KEY)
  const cookie = pair(accountCookie(signup))
  assert.equal(await who(await fetch(`${r.url}/api/x`, bearer(KEY))), 'spare')
  const [{ id }] = (await call(r.url, 'GET', '/api/accounts')).json.accounts
  assert.equal((await call(r.url, 'DELETE', `/api/accounts/${id}`)).status, 204)
  spare.seen.length = 0

  assert.equal((await post(`${r.url}/api/auth/login`, { email: 'sam@example.com', password: 'password' })).status, 401)
  assert.equal(await who(await fetch(`${r.url}/api/x`, bearer(SAM))), 'main')
  assert.equal(await who(await fetch(`${r.url}/api/x`, { headers: { cookie } })), 'main')
  assert.equal(await who(await fetch(`${r.url}/api/x`, bearer(KEY))), 'main')
  assert.equal(spare.seen.length, 0)
  assert.ok(main.seen.length)
  assert.equal(readFileSync(join(r.config.dataDir, 'owners.json'), 'utf8'), '[]')
  assert.ok(!readFileSync(join(r.config.dataDir, 'accounts.json'), 'utf8').includes('sam@'))
  assert.equal((await call(r.url, 'DELETE', `/api/accounts/${id}`)).status, 404)
})

test('launcher socket: deleting an account stops it, even if the launcher fails', async () => {
  for (const reply of ['stopped', new Error('did not stop')]) {
    const main = await backend('main', ['julia@example.com'])
    const l = await launcherSocket(() => reply)
    const dataDir = tmp()
    writeFileSync(join(dataDir, 'accounts.json'), JSON.stringify([kim]))
    const r = await router({ dataDir, defaultBackend: main.url, launcherSocket: l.path })
    // An entry older than `createdAt`.
    assert.deepEqual((await call(r.url, 'GET', '/api/accounts')).json.accounts, [{ id: ID, email: kim.email, createdAt: null }])
    assert.equal((await call(r.url, 'DELETE', `/api/accounts/${ID}`)).status, 204)
    assert.deepEqual(l.asked, [`down ${ID}`])
    assert.deepEqual((await call(r.url, 'GET', '/api/accounts')).json.accounts, [])
  }
})

test('/api/accounts/me says which account, and whether the caller is an admin', async () => {
  const { main, spare, r, signup } = await twoAccounts()
  const [{ id }] = (await call(r.url, 'GET', '/api/accounts')).json.accounts
  const me = async (as: { token?: string; headers?: Record<string, string> }, base = r.url) => {
    const res = await call(base, 'GET', '/api/accounts/me', as)
    assert.equal(res.status, 200)
    return res.json
  }
  main.seen.length = spare.seen.length = 0
  assert.deepEqual(await me({ token: SAM }), { id, admin: false, appsOrigin: null })
  assert.deepEqual(await me({ token: '', headers: { cookie: pair(accountCookie(signup)) } }), { id, admin: false, appsOrigin: null })
  assert.deepEqual(await me({ token: '' }), { id: 'default', admin: false, appsOrigin: null })
  assert.equal(main.seen.length + spare.seen.length, 0)
  assert.deepEqual(await me({}), { id: 'default', admin: true, appsOrigin: null })
  main.owns.push(KEY)
  assert.deepEqual(await me({ token: KEY }), { id: 'default', admin: false, appsOrigin: null })

  const apps = await router({ ...r.config, appsDomain: 'apps.example.org' })
  const https = { 'x-forwarded-proto': 'https' }
  assert.equal((await me({ token: SAM, headers: https }, apps.url)).appsOrigin, `https://${id}.apps.example.org`)
  assert.equal((await me({ headers: https }, apps.url)).appsOrigin, 'https://home.apps.example.org')
  const named = await router({ ...r.config, appsDomain: 'apps.example.org', defaultAppsLabel: 'main' })
  assert.equal((await me({}, named.url)).appsOrigin, 'http://main.apps.example.org')
})

test('an apps domain starting with a dash keeps hostnames one level deep', async () => {
  const two = await twoAccounts()
  const [{ id }] = (await call(two.r.url, 'GET', '/api/accounts')).json.accounts
  const r = await router({ ...two.r.config, appsDomain: '-apps.example.org' })
  const at = (host: string, path = '/api/apps/x/index.html') => call(r.url, 'GET', path, { headers: { host } })
  assert.equal((await call(r.url, 'GET', '/api/accounts/me')).json.appsOrigin, 'http://home-apps.example.org')
  assert.equal((await at(`${id}-apps.example.org`)).json.backend, 'spare')
  assert.equal((await at('home-apps.example.org')).json.backend, 'main')
  assert.equal((await at('other-apps.example.org')).status, 404)
  assert.equal((await at('home-apps.example.org', '/api/accounts')).status, 404)
  // The interface's own name is not an apps hostname.
  assert.equal((await at('apps.example.org', '/api/auth/signup-status')).status, 200)
})

/** twoAccounts with an apps domain, and the two hostnames on it. */
async function appsHosts() {
  const two = await twoAccounts()
  const [{ id }] = (await call(two.r.url, 'GET', '/api/accounts')).json.accounts
  const r = await router({ ...two.r.config, appsDomain: 'apps.example.org' })
  two.main.seen.length = two.spare.seen.length = 0
  return { ...two, r, id, samHost: `${id}.apps.example.org`, homeHost: 'home.apps.example.org' }
}

test('on an apps hostname, the name alone picks the account', async () => {
  const { main, spare, r, signup, samHost, homeHost } = await appsHosts()
  main.owns.push(KEY)
  const at = (host: string, as: { token?: string; headers?: Record<string, string> } = {}, path = '/api/apps/x/index.html') =>
    call(r.url, 'GET', path, { ...as, headers: { ...as.headers, host } })
  const samCookie = pair(accountCookie(signup))
  assert.equal((await at(samHost)).json.backend, 'spare') // julia's session, sam's hostname
  assert.equal((await at(samHost, { token: KEY })).json.backend, 'spare')
  assert.equal((await at(samHost, { token: '' })).json.backend, 'spare')
  assert.equal((await at(`${samHost.toUpperCase()}:8443`)).json.backend, 'spare')
  assert.equal((await at(`${samHost}.`)).json.backend, 'spare')
  assert.equal((await at(homeHost, { token: SAM, headers: { cookie: samCookie } }, `/api/x?token=${SAM}`)).json.backend, 'main')
  assert.equal(main.seen.at(-1)!.headers.cookie, undefined)
  assert.equal([...main.seen, ...spare.seen].filter((s) => PROBES.includes(s.url)).length, 0)
  // A webhook there is not offered to the other accounts.
  spare.owns.push(HOOK)
  assert.equal((await call(r.url, 'POST', `/api/hooks/${HOOK}/trigger`, { body: {}, headers: { host: homeHost } })).status, 404)

  for (const host of ['aaaaaaaaaaaa', 'default', 'x.home', ''].map((label) => `${label}.apps.example.org`)) {
    assert.equal((await at(host)).status, 404, host)
  }
  // Only names under the domain are concerned.
  for (const host of ['apps.example.org', 'homeapps.example.org', 'jarvis.example']) assert.equal((await at(host)).json.backend, 'main', host)
  assert.equal((await at(samHost, {}, '/api/x')).headers['set-cookie'], undefined)
})

test('an apps hostname serves the backend API only, none of the router\'s routes', async () => {
  const { main, spare, r, id, samHost, homeHost } = await appsHosts()
  const { id: inviteId } = (await call(r.url, 'POST', '/api/accounts/invites', { body: {} })).json
  main.seen.length = 0
  const routes = [
    ['GET', '/api/accounts'], ['GET', '/api/accounts/me'], ['POST', '/api/accounts/invites'], ['DELETE', `/api/accounts/invites/${inviteId}`],
    ['DELETE', `/api/accounts/${id}`], ['GET', '/api/auth/signup-status'], ['POST', '/api/auth/signup'], ['POST', '/api/auth/login'],
    ['POST', '/api/auth/login;x'], ['POST', '/api/auth/%6cogin'], ['GET', '/health'], ['GET', '/'], ['GET', '/login'], ['GET', '/internal/x'], ['GET', '/api'],
  ]
  for (const host of [samHost, homeHost]) {
    for (const [method, path] of routes) {
      const res = await call(r.url, method, path, { headers: { host }, ...(method === 'POST' ? { body: { email: 'julia@example.com', password: 'password' } } : {}) })
      assert.equal(res.status, 404, `${method} ${host}${path}`)
      assert.equal(res.headers['set-cookie'], undefined)
    }
  }
  assert.equal(main.seen.length + spare.seen.length, 0)
  assert.equal((await call(r.url, 'GET', '/api/accounts')).json.accounts.length, 1)
})

test('a WebSocket on an apps hostname follows the name too', async () => {
  const { main, spare, r, samHost } = await appsHosts()
  for (const b of [main, spare]) b.server.on('upgrade', (_req, socket) => socket.end(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: x\r\nConnection: Upgrade\r\nX-Backend: ${b.name}\r\n\r\n`))
  const open = (host: string, path = '/api/ws') => new Promise<string>((resolve, reject) => {
    http.get(r.url, { path, headers: { host, connection: 'Upgrade', upgrade: 'x', authorization: `Bearer ${JULIA}` } }, (res) => { res.resume(); resolve(String(res.statusCode)) })
      .on('upgrade', (res, socket) => { socket.destroy(); resolve(String(res.headers['x-backend'])) }).on('error', reject)
  })
  assert.equal(await open(samHost), 'spare')
  assert.equal(await open('jarvis.example'), 'main')
  assert.equal(await open('nobody.apps.example.org'), '404')
  assert.equal(await open(samHost, '/ws'), '404')
})

const KIM = jwt({ id: 1, email: 'kim@example.com' })
const makeAdmin = (dataDir: string, email: string) =>
  spawnSync(process.execPath, [join(import.meta.dirname, '../src/make-admin.ts'), email], { env: { ROUTER_DATA: dataDir }, encoding: 'utf8' })

test('an account with the flag is an admin, by a session its own backend accepts', async () => {
  const { main, pool, r, invite, signup } = await byInvitation(2)
  for (const email of ['sam@example.com', 'kim@example.com']) assert.equal((await signup(email, (await invite()).token)).status, 200)
  assert.equal(makeAdmin(r.config.dataDir, 'nobody@example.com').status, 1)
  assert.equal(makeAdmin(r.config.dataDir, 'julia@example.com').status, 1) // the default's, which has no flag to set
  assert.equal(makeAdmin(r.config.dataDir, 'Sam@example.com').status, 0)
  assert.equal((await call(r.url, 'GET', '/api/accounts', { token: SAM })).status, 404) // read at the start
  const again = await router({ ...r.config })
  const [spare, other] = pool
  spare.owns.push(KEY)
  for (const b of [main, spare, other]) b.seen.length = 0

  const as = (token: string, method = 'GET', path = '', body?: unknown) => call(again.url, method, `/api/accounts${path}`, { token, body })
  assert.equal((await as(SAM, 'GET', '/me')).json.admin, true)
  assert.equal((await as(SAM, 'POST', '/invites', {})).status, 201)
  assert.deepEqual(spare.seen.map((s) => s.url), ['/api/auth/me']) // asked once
  assert.equal(main.seen.length, 0)

  assert.equal((await as(KIM)).status, 404)
  assert.equal((await as(KIM, 'GET', '/me')).json.admin, false)
  assert.equal(other.seen.length, 0)
  assert.equal((await as(KEY)).status, 404) // sam's own API key
  assert.equal((await as(KEY, 'GET', '/me')).json.admin, false)
  assert.equal((await as(`${SAM.slice(0, -4)}AAAA`)).status, 404) // forged: sam's backend refuses it
  assert.equal((await as(JULIA)).status, 200) // the default's user still is one

  const { accounts } = (await as(SAM)).json
  const idOf = (email: string) => accounts.find((a: any) => a.email === email).id
  const own = await as(SAM, 'DELETE', `/${idOf('sam@example.com')}`)
  assert.deepEqual([own.status, own.json], [409, { error: 'You cannot remove your own account' }])
  assert.equal((await as(SAM, 'DELETE', `/${idOf('kim@example.com')}`)).status, 204)
  assert.equal((await as(JULIA, 'DELETE', `/${idOf('sam@example.com')}`)).status, 204)
  assert.equal((await as(SAM)).status, 404) // at once, vouched for or not
})

/** What the router prints while `run` does its work. */
async function logged<T>(run: () => Promise<T>): Promise<{ result: T; lines: string[] }> {
  const real = console.log
  const lines: string[] = []
  console.log = (...args) => void lines.push(args.join(' '))
  try {
    return { result: await run(), lines }
  } finally {
    console.log = real
  }
}

/** No default backend, nobody yet, and spare backends for the accounts to come. */
async function fromScratch(spares = 2, overrides: Partial<Config> = {}) {
  const pool = await Promise.all(Array.from({ length: spares }, (_, i) => backend(`spare${i}`)))
  const { result: r, lines } = await logged(() => router({ pool: pool.map(({ url, secretsPath }) => ({ url, secretsPath })), ...overrides }))
  const code = /setup code: ([0-9a-f]{12})/.exec(lines.join('\n'))?.[1]
  const setup = (email: string, setupCode: unknown, ip = '1.1.1.1') => post(`${r.url}/api/auth/setup`, { email, password: 'password', setupCode }, { 'x-forwarded-for': ip })
  const needsSetup = async (as: Record<string, string> = {}) => ((await (await fetch(`${r.url}/api/auth/setup-status`, { headers: as })).json()) as { needsSetup: boolean }).needsSetup
  return { pool, r, code, setup, needsSetup }
}

/** The same, once julia@ (the admin) and sam@ have an account. */
async function onlyAccounts(overrides: Partial<Config> = {}) {
  const s = await fromScratch(2, overrides)
  assert.equal((await s.setup('julia@example.com', s.code)).status, 200)
  const { json } = await call(s.r.url, 'POST', '/api/accounts/invites', { body: {} })
  const signup = await post(`${s.r.url}/api/auth/signup`, { email: 'sam@example.com', password: 'password', invite: new URL(json.url).searchParams.get('invite') })
  assert.equal(signup.status, 200)
  const [julia, sam] = s.pool
  julia.seen.length = sam.seen.length = 0
  return { ...s, julia, sam, signup }
}

test('no default: the first account takes the code from the log, and is the admin', async () => {
  const { pool, r, code, setup, needsSetup } = await fromScratch(2, { signupOpen: true })
  assert.ok(code)
  assert.equal(await needsSetup(), true)
  // Nobody gets in another way meanwhile, and leaves the install without an admin.
  assert.deepEqual(await (await fetch(`${r.url}/api/auth/signup-status?invite=x`)).json(), { open: false, invite: 'invalid' })
  assert.equal((await post(`${r.url}/api/auth/signup`, { email: 'sam@example.com', password: 'password' })).status, 403)
  for (const wrong of [undefined, '', 'nope', code!.slice(1), [code, 1]]) assert.equal((await setup('julia@example.com', wrong)).status, 403)
  assert.equal(pool[0].seen.length, 0)

  const both = await Promise.all(['julia@example.com', 'eve@example.com'].map((email) => setup(email, ` ${code} `)))
  assert.deepEqual(both.map((res) => res.status), [200, 403])
  assert.equal(await needsSetup(), false)
  assert.equal((await setup('eve@example.com', code)).status, 403)
  assert.ok(accountCookie(both[0]))
  const me = (await call(r.url, 'GET', '/api/accounts/me')).json
  assert.equal(me.admin, true)
  const { accounts } = (await call(r.url, 'GET', '/api/accounts')).json
  assert.deepEqual(accounts.map((a: any) => [a.id, a.email]), [[me.id, 'julia@example.com']])
  assert.equal((await call(r.url, 'DELETE', `/api/accounts/${me.id}`)).status, 409)
  assert.equal((await post(`${r.url}/api/auth/signup`, { email: 'sam@example.com', password: 'password' })).status, 200) // open again
  assert.equal((await call(r.url, 'GET', '/api/accounts', { token: SAM })).status, 404)

  // Still the admin after a restart, which prints no code.
  const { result: again, lines } = await logged(() => router({ ...r.config }))
  assert.ok(!lines.join().includes('setup code'))
  assert.equal((await call(again.url, 'GET', '/api/accounts')).status, 200)
})

test('no default: a failed first sign-up can be tried again, guesses at the code are limited', async () => {
  const { r, code, setup, needsSetup } = await fromScratch(0)
  assert.equal((await setup('julia@example.com', code)).status, 503)
  assert.equal(await needsSetup(), true)
  for (let i = 0; i < 9; i++) assert.equal((await setup('julia@example.com', 'nope')).status, 403)
  assert.equal((await setup('julia@example.com', code)).status, 429)
  assert.equal((await setup('julia@example.com', code, '2.2.2.2')).status, 503)
  assert.ok(!existsSync(join(r.config.dataDir, 'accounts.json')))
})

test('no default: a visitor gets what the login page needs, and a 401 for the rest', async () => {
  const { r, julia, sam } = await onlyAccounts()
  const get = (path: string, headers: Record<string, string> = {}) => fetch(`${r.url}${path}`, { headers })
  assert.deepEqual(await (await get('/health')).json(), { ok: true })
  assert.deepEqual(await (await get('/api/auth/signup-status')).json(), { open: false })
  assert.deepEqual(await (await get('/api/auth/setup-status')).json(), { needsSetup: false, hasModel: false })
  const manifest = await get('/api/manifest.webmanifest')
  assert.match(manifest.headers.get('content-type')!, /^application\/manifest\+json/)
  // Copied from the backend's: kept the same.
  let theirs: unknown
  const reply = { header: () => reply, send: (value: unknown) => (theirs = value) }
  await manifestRoutes({ get: (_path: string, handler: Function) => handler({}, reply) } as any)
  assert.deepEqual(await manifest.json(), theirs)

  const stranger = { authorization: `Bearer ${jwt({ id: 1, email: 'stranger@example.com' })}` }
  for (const [path, headers] of [['/api/x', {}], ['/', {}], ['/api/accounts/me', {}], ['/api/conversations', stranger], ['/api/events?token=a.b.c', {}], ['/api/x', { cookie: 'jarvis_account=default.AAAA' }]] as const) {
    assert.equal((await get(path, headers)).status, 401, path)
  }
  assert.equal((await get('/api/auth/setup-status', stranger)).status, 200) // signed out by a deletion
  assert.equal((await get('/internal/x')).status, 404)
  assert.equal((await get('/api/accounts')).status, 404)
  assert.equal(await new Promise((resolve, reject) => {
    http.get(`${r.url}/api/ws`, { headers: { connection: 'Upgrade', upgrade: 'x' } }, (res) => { res.resume(); resolve(res.statusCode) }).on('error', reject)
  }), 401)
  assert.equal(julia.seen.length + sam.seen.length, 0)
})

test('no default: an unknown email is refused by the router, ten times', async () => {
  const { r, julia, sam } = await onlyAccounts()
  const login = (email: unknown, password = 'password', ip = '5.5.5.5') => post(`${r.url}/api/auth/login`, { email, password }, { 'x-forwarded-for': ip })
  for (let i = 0; i < 10; i++) {
    const res = await login(i ? 'stranger@example.com' : undefined)
    assert.deepEqual([res.status, await res.json()], [401, { error: 'Invalid credentials' }])
    assert.equal(accountCookie(res), undefined)
  }
  assert.equal((await login('stranger@example.com')).status, 429)
  assert.equal((await login('stranger@example.com', 'x', '6.6.6.6')).status, 401)
  assert.equal(julia.seen.length + sam.seen.length, 0)
  assert.equal((await login('Sam@example.com')).status, 401) // its backend's answer: the case is not ours to change
  assert.equal((await login('sam@example.com')).status, 200)
  assert.equal(sam.seen.length, 2)
})

test('no default: keys, app tokens and webhooks are looked for among the accounts', async () => {
  const { r, julia, sam, signup } = await onlyAccounts()
  sam.owns.push(KEY, APP, HOOK)
  assert.equal(await who(await fetch(`${r.url}/api/x`, bearer(KEY))), 'spare1')
  assert.equal(await who(await fetch(`${r.url}/api/apps/x/?token=${APP}`)), 'spare1')
  assert.equal(await who(await post(`${r.url}/api/hooks/${HOOK}/trigger`, {})), 'spare1')
  assert.deepEqual([julia.seen.length, sam.seen.length], [3, 5])

  const other = (s: string) => s.replace(/.$/, 'z')
  const otherHook = HOOK.replace(/^3/, '4')
  for (let i = 0; i < 2; i++) {
    assert.equal((await fetch(`${r.url}/api/x`, bearer(other(KEY)))).status, 401)
    assert.equal((await fetch(`${r.url}/api/apps/x/?token=${other(APP)}`)).status, 404)
    assert.equal((await post(`${r.url}/api/hooks/${otherHook}/trigger`, {})).status, 404)
  }
  assert.deepEqual([julia.seen.length, sam.seen.length], [6, 8]) // once each
  assert.equal((await fetch(`${r.url}/api/x`, { headers: { cookie: `jarvis_session=${other(KEY)}` } })).status, 401)

  // Deleted: nobody's any more.
  const [, { id }] = (await call(r.url, 'GET', '/api/accounts')).json.accounts
  assert.equal((await call(r.url, 'DELETE', `/api/accounts/${id}`)).status, 204)
  sam.seen.length = 0
  assert.equal((await fetch(`${r.url}/api/x`, bearer(SAM))).status, 401)
  assert.equal((await fetch(`${r.url}/api/x`, bearer(KEY))).status, 401)
  assert.equal((await fetch(`${r.url}/api/x`, { headers: { cookie: pair(accountCookie(signup)) } })).status, 401)
  assert.equal((await post(`${r.url}/api/hooks/${HOOK}/trigger`, {})).status, 404)
  assert.equal(sam.seen.length, 0)
})

test('no default: with nobody yet, no credential leads anywhere', async () => {
  const { r } = await fromScratch(0)
  assert.equal((await fetch(`${r.url}/api/x`, bearer(KEY))).status, 401)
  assert.equal((await fetch(`${r.url}/api/apps/x/?token=${APP}`)).status, 404)
  assert.equal((await post(`${r.url}/api/hooks/${HOOK}/trigger`, {})).status, 404)
  assert.equal((await post(`${r.url}/api/auth/login`, { email: 'a@example.com', password: 'password' })).status, 401)
})

test('no default: its apps hostname is gone, the accounts keep theirs', async () => {
  const { r } = await onlyAccounts({ appsDomain: 'apps.example.org' })
  const { id, appsOrigin } = (await call(r.url, 'GET', '/api/accounts/me')).json
  assert.equal(appsOrigin, `http://${id}.apps.example.org`)
  const at = (label: string, path = '/api/apps/x/index.html') => call(r.url, 'GET', path, { token: '', headers: { host: `${label}.apps.example.org` } })
  assert.equal((await at(id)).json.backend, 'spare0')
  assert.equal((await at('home')).status, 404)
  assert.equal((await at('home', '/api/auth/setup-status')).status, 404)
  assert.equal((await at('default')).status, 404)
})

test('no default: every account counts under the cap', async () => {
  const { r, code, setup } = await fromScratch(2, { maxAccounts: 1, signupOpen: true })
  assert.equal((await setup('julia@example.com', code)).status, 200)
  assert.equal((await post(`${r.url}/api/auth/signup`, { email: 'sam@example.com', password: 'password' })).status, 503)
})

test('taking the default away frees its emails and forgets its keys', async () => {
  const { main, spare, r } = await twoAccounts()
  main.owns.push(KEY)
  await post(`${r.url}/api/auth/login`, { email: 'julia@example.com', password: 'password' })
  assert.equal(await who(await fetch(`${r.url}/api/x`, bearer(KEY))), 'main')
  main.seen.length = 0

  makeAdmin(r.config.dataDir, 'sam@example.com')
  const julias = await backend('julias')
  const again = await router({
    ...r.config, defaultBackend: undefined, defaultEmails: ['julia@example.com'],
    pool: [...r.config.pool, { url: julias.url, secretsPath: julias.secretsPath }],
  })
  assert.equal((await call(again.url, 'GET', '/api/accounts')).status, 404)
  assert.equal((await post(`${again.url}/api/auth/login`, { email: 'julia@example.com', password: 'password' })).status, 401)
  assert.equal((await call(again.url, 'GET', '/api/accounts', { token: SAM })).status, 200)
  assert.equal((await post(`${again.url}/api/auth/signup`, { email: 'julia@example.com', password: 'password' })).status, 200)
  julias.owns.push(KEY) // moved there with the data
  assert.equal(await who(await fetch(`${again.url}/api/x`, bearer(KEY))), 'julias')
  assert.equal(main.seen.length, 0)
  assert.ok(spare.seen.length)
})

test('the default is only turned off by saying so', () => {
  const start = (env: Record<string, string>) => spawnSync(process.execPath, [join(import.meta.dirname, '../src/index.ts')], { env: { ROUTER_DATA: tmp(), PORT: '1', ...env }, encoding: 'utf8', timeout: 1500 })
  assert.match(start({}).stderr, /DEFAULT_BACKEND is required/)
  assert.match(start({ DEFAULT_BACKEND: 'none' }).stdout, /First-run setup code/)
})

const register = (dataDir: string, ...args: string[]) =>
  spawnSync(process.execPath, [join(import.meta.dirname, '../src/register.ts'), ...args], { env: { ROUTER_DATA: dataDir }, encoding: 'utf8' }).status

test("the default's user moves into an account and back: the same session and keys lead there each time", async () => {
  const main = await backend('main', ['julia@example.com'], [KEY])
  const moved = await backend('moved', ['julia@example.com'], [KEY]) // the copy
  const { path } = await launcherSocket()
  const config = { launcherSocket: path, accountUrl: () => moved.url }
  const r = await router({ ...config, defaultBackend: main.url })
  await post(`${r.url}/api/auth/login`, { email: 'julia@example.com', password: 'password' })
  const dataDir = r.config.dataDir

  /** The router as it is after a restart, with the default or without. */
  const now = async (defaultBackend?: string) => {
    const { url } = await router({ ...config, dataDir, defaultBackend })
    const by = async (token: string) => who(await fetch(`${url}/api/x`, bearer(token)))
    assert.equal((await post(`${url}/api/auth/login`, { email: 'julia@example.com', password: 'password' })).status, 200)
    return { me: (await call(url, 'GET', '/api/accounts/me')).json, session: await by(JULIA), key: await by(KEY) }
  }
  for (const id of ['bbbbbbbbbbbb', 'cccccccccccc']) {
    assert.equal(register(dataDir, id, 'Julia@example.com'), 0)
    assert.deepEqual(await now(), { me: { id, admin: true, appsOrigin: null }, session: 'moved', key: 'moved' })
    assert.equal(register(dataDir, 'dddddddddddd', 'julia@example.com'), 1)
    assert.equal(register(dataDir, '--check', 'julia@example.com'), 1)
    assert.equal(register(dataDir, '--remove', id), 0)
    assert.deepEqual(await now(main.url), { me: { id: 'default', admin: true, appsOrigin: null }, session: 'main', key: 'main' })
  }
})

test('an imported account is an admin only if none is', () => {
  const dataDir = tmp()
  const admins = () => (JSON.parse(readFileSync(join(dataDir, 'accounts.json'), 'utf8')) as Array<{ id: string; admin?: boolean }>).filter((a) => a.admin).map((a) => a.id)
  assert.equal(register(dataDir, 'bbbbbbbbbbbb', 'julia@example.com'), 0)
  assert.equal(register(dataDir, 'cccccccccccc', 'sam@example.com'), 0)
  assert.deepEqual(admins(), ['bbbbbbbbbbbb'])
  assert.equal(register(dataDir, '--remove', 'bbbbbbbbbbbb'), 0)
  assert.equal(register(dataDir, 'dddddddddddd', 'ana@example.com'), 0)
  assert.deepEqual(admins(), ['dddddddddddd'])
})
