// node --test accounts/egress.test.mjs (node 24.5 or later, openssl, curl and git)
//
// The real egress process with swap.mjs. Nothing here has a public address, so a
// preload stands in for the two calls that reach outside: dns.lookup answers from
// a list of names, and net.connect to a made-up public address goes to a local
// server instead, noting each connection asked for. The upstream servers have
// their own authority, which the process is told to trust; verification is never off.
import assert from 'node:assert/strict'
import { execFile, execFileSync, spawn } from 'node:child_process'
import { X509Certificate } from 'node:crypto'
import { once } from 'node:events'
import fs from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { after, before, beforeEach, test } from 'node:test'
import tls from 'node:tls'
import { setTimeout as sleep } from 'node:timers/promises'
import { promisify } from 'node:util'
import zlib from 'node:zlib'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'egress-test-'))
const at = (...p) => path.join(dir, ...p)
const run = promisify(execFile)

// ── Fixtures ─────────────────────────────────────────────────────────────────

const PUBLIC = '93.184.215.14'
const NAMES = {
  'api.service.test': PUBLIC, 'git.service.test': PUBLIC, 'other.service.test': PUBLIC, 'open.test': PUBLIC,
  'expired.test': PUBLIC, // not in the certificate the server shows
  'old.test': '93.184.215.15', // speaks TLS 1.1 at most
  'down.test': '93.184.215.16', // nothing there
  'private.test': '192.168.1.10', 'local.test': '127.0.0.1',
}
const secret = (field, value, hosts, more = {}) => ({
  connector: 'svc', field, value, hosts, placeholder: `ph_jvs${field}`.padEnd(40, 'x').slice(0, value.length < 40 ? 40 : value.length), ...more,
})
const TOKEN = secret('TOKEN', 'ghp_REAL0token0token0token0token0token00', ['api.service.test', 'git.service.test', 'private.test', 'expired.test', 'old.test', 'down.test'])
const OPEN = secret('OPEN', 'REAL/open+"&key', ['api.service.test'], { query: true, body: true })
const OTHER = secret('OTHER', 'sk_REAL0other0other0other0other0other000', ['other.service.test'])
const ALL = [TOKEN, OPEN, OTHER]
const [T, O, X] = ALL.map((s) => s.placeholder)
const REAL = ALL.map((s) => s.value)

const store = (content) => {
  // As the backend writes it: a rename.
  fs.writeFileSync(at('run/s.tmp'), typeof content === 'string' ? content : JSON.stringify(content))
  fs.renameSync(at('run/s.tmp'), at('run/credentials.json'))
}

let egress, plainPort, swapPort, output, upstream, web, old
let seen

const env = () => ({
  PATH: process.env.PATH, PORT: '0', SWAP_PORT: '0', NODE_EXTRA_CA_CERTS: at('up/ca.pem'),
  SWAP_SECRETS: at('run/credentials.json'), SWAP_CA: at('ca'), SWAP_TRUST: at('trust'),
  STUB: JSON.stringify({ names: NAMES, log: at('dialled'), ports: {
    [`${PUBLIC}:443`]: upstream.address().port, [`${PUBLIC}:80`]: web.address().port, '93.184.215.15:443': old.address().port, '93.184.215.16:443': 1,
  } }),
})

async function start(extra = {}) {
  const child = spawn(process.execPath, ['--import', at('stub.mjs'), path.join(import.meta.dirname, 'egress.mjs')], { env: { ...env(), ...extra } })
  child.text = ''
  for (const s of [child.stdout, child.stderr]) s.on('data', (d) => { child.text += d })
  const deadline = Date.now() + 10_000
  while (!/listening on \d+/.test(child.text)) {
    if (Date.now() > deadline || child.exitCode !== null) throw new Error(`did not start: ${child.text}`)
    await sleep(20)
  }
  const port = (name) => Number(new RegExp(`${name} on (\\d+)`).exec(child.text)?.[1])
  return Object.assign(child, { plain: port('listening'), swap: port('swapping') })
}

before(async () => {
  for (const d of ['up', 'run', 'ca', 'trust/chromium', 'git']) fs.mkdirSync(at(d), { recursive: true })
  const openssl = (...args) => execFileSync('openssl', args, { stdio: 'ignore' })
  openssl('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=upstream', '-keyout', at('up/ca.key'), '-out', at('up/ca.pem'))
  openssl('req', '-x509', '-CA', at('up/ca.pem'), '-CAkey', at('up/ca.key'), '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=service',
    '-addext', 'basicConstraints=critical,CA:FALSE',
    '-addext', 'subjectAltName=DNS:api.service.test,DNS:git.service.test,DNS:other.service.test,DNS:open.test,DNS:old.test,DNS:private.test',
    '-keyout', at('up/key.pem'), '-out', at('up/cert.pem'))
  fs.writeFileSync(at('stub.mjs'), `
    import dns from 'node:dns/promises'
    import fs from 'node:fs'
    import net from 'node:net'
    const { names, ports, log } = JSON.parse(process.env.STUB)
    dns.lookup = async (host) => {
      const address = net.isIP(host) ? host : names[host.toLowerCase().replace(/\\.$/, '')]
      if (!address) throw Object.assign(new Error('getaddrinfo ENOTFOUND ' + host), { code: 'ENOTFOUND' })
      return [{ address, family: 4 }]
    }
    const connect = net.connect
    net.connect = ({ host, port }) => {
      fs.appendFileSync(log, host + ':' + port + '\\n')
      if (!ports[host + ':' + port]) throw new Error('the test has no ' + host + ':' + port)
      return connect({ host: '127.0.0.1', port: ports[host + ':' + port] })
    }`)
  const cert = { key: fs.readFileSync(at('up/key.pem')), cert: fs.readFileSync(at('up/cert.pem')) }
  upstream = https.createServer(cert, service).listen(0, '127.0.0.1')
  upstream.on('upgrade', (req, socket, head) => {
    seen.push({ url: req.url, headers: req.headers })
    if (req.url === '/no') return socket.end('HTTP/1.1 401 Unauthorized\r\nContent-Length: 2\r\n\r\nno')
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nX-Seen: ${req.headers.authorization}\r\n\r\n`)
    socket.write(head)
    socket.on('error', () => {})
    socket.pipe(socket) // echoes raw bytes: what matters is that they pass untouched
  })
  web = http.createServer((req, res) => { seen.push({ url: req.url, headers: req.headers }); res.end('web') }).listen(0, '127.0.0.1')
  old = tls.createServer({ ...cert, minVersion: 'TLSv1.1', maxVersion: 'TLSv1.1', ciphers: 'DEFAULT@SECLEVEL=0' }, (s) => s.end('HTTP/1.1 200 OK\r\n\r\n')).listen(0, '127.0.0.1')
  await Promise.all([upstream, web, old].map((s) => once(s, 'listening')))
  old.on('tlsClientError', () => {})
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', at('git/repo.git')])
  execFileSync('git', ['-C', at('git/repo.git'), 'config', 'http.receivepack', 'true'])
  store(ALL)
  egress = await start()
  plainPort = egress.plain
  swapPort = egress.swap
  output = () => egress.text
})

after(() => {
  egress?.kill()
  for (const s of [upstream, web]) { s.close(); s.closeAllConnections() }
  old.close()
  fs.rmSync(dir, { recursive: true })
})

beforeEach(() => {
  seen = []
  fs.writeFileSync(at('dialled'), '')
  store(ALL)
})

const dialled = () => fs.readFileSync(at('dialled'), 'utf8').split('\n').filter(Boolean)

/** The service: says what it received, or does what the path asks. */
async function service(req, res) {
  const url = new URL(req.url, 'https://x')
  if (url.pathname.startsWith('/git/')) return git(req, res, url)
  if (url.pathname === '/sse') {
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    for (let i = 0; i < 3; i++) { res.write(`data: ${i} ${Date.now()}\n\n`); await sleep(200) }
    return res.end()
  }
  if (url.pathname === '/blob') {
    const chunk = Buffer.alloc(65536, 'x')
    res.writeHead(200, { 'content-length': 80 * chunk.length })
    for (let i = 0; i < 80; i++) if (!res.write(chunk)) await once(res, 'drain')
    return res.end()
  }
  if (url.pathname === '/cut') {
    // The value over several writes, then an end that only looks like its start.
    for (const part of ['a ', TOKEN.value.slice(0, 7), TOKEN.value.slice(7, 9), TOKEN.value.slice(9), ` b ${TOKEN.value}${TOKEN.value} ${TOKEN.value.slice(0, 12)}`]) {
      res.write(part)
      await sleep(20)
    }
    return res.end()
  }
  const parts = []
  for await (const chunk of req) parts.push(chunk)
  const body = Buffer.concat(parts).toString('latin1')
  seen.push({ method: req.method, url: req.url, headers: req.headers, raw: req.rawHeaders, body })
  const text = JSON.stringify({ headers: req.headers, body: body.length > 1000 ? body.length : body })
  if (url.pathname === '/gzip') return res.writeHead(200, { 'content-encoding': 'gzip' }).end(zlib.gzipSync(text))
  res.writeHead(200, { 'x-seen': req.headers.authorization ?? '', 'content-length': Buffer.byteLength(text) })
  res.end(req.method === 'HEAD' ? '' : text)
}

function git(req, res, url) {
  const wanted = `Basic ${Buffer.from(`x-access-token:${TOKEN.value}`).toString('base64')}`
  if (req.headers.authorization !== wanted) return res.writeHead(401, { 'www-authenticate': 'Basic realm="git"' }).end('no\n')
  const cgi = spawn('git', ['http-backend'], { env: {
    PATH: process.env.PATH, GIT_PROJECT_ROOT: at('git'), GIT_HTTP_EXPORT_ALL: '1', PATH_INFO: url.pathname.slice(4), REMOTE_USER: 'test',
    QUERY_STRING: url.search.slice(1), REQUEST_METHOD: req.method, CONTENT_TYPE: req.headers['content-type'] ?? '',
    HTTP_CONTENT_ENCODING: req.headers['content-encoding'] ?? '', ...(req.headers['content-length'] && { CONTENT_LENGTH: req.headers['content-length'] }),
  } })
  req.pipe(cgi.stdin)
  let head = Buffer.alloc(0)
  let sent = false
  cgi.stdout.on('data', (d) => {
    if (sent) return res.write(d)
    head = Buffer.concat([head, d])
    const end = head.indexOf('\r\n\r\n')
    if (end < 0) return
    const { Status = '200', ...headers } = Object.fromEntries(head.subarray(0, end).toString().split('\r\n').map((l) => l.split(/: (.*)/s)))
    res.writeHead(parseInt(Status), headers).write(head.subarray(end + 4))
    sent = true
  })
  cgi.stdout.on('end', () => res.end())
}

// ── Clients ──────────────────────────────────────────────────────────────────

/** A CONNECT; the socket and the proxy's status line. */
async function connect(target, port = swapPort) {
  const socket = net.connect(port, '127.0.0.1')
  socket.on('error', () => {})
  socket.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`)
  let head = ''
  while (!head.includes('\r\n\r\n')) {
    const [chunk] = await once(socket, 'data')
    head += chunk.toString('latin1')
  }
  return { socket, status: head.split('\r\n')[0], head }
}

/** TLS inside it, trusting what the engine is given and the upstream's own authority. */
async function secure(target, servername, { port = swapPort, alpn } = {}) {
  const { socket, status } = await connect(target, port)
  if (!status.includes('200')) throw new Error(status)
  const ca = [fs.readFileSync(at('trust/bundle.crt')), fs.readFileSync(at('up/ca.pem'))]
  const s = tls.connect({ socket, ca, servername, ...(!servername && { checkServerIdentity: () => undefined }), ALPNProtocols: alpn })
  await once(s, 'secureConnect')
  s.on('error', () => {})
  return s
}

/** Sends bytes as they are; everything that comes back until the end. */
async function exchange(socket, text) {
  socket.write(text, 'latin1')
  const parts = []
  for await (const chunk of socket) parts.push(chunk)
  return Buffer.concat(parts).toString('latin1')
}

/** One request, with its connection to itself. */
async function send(host, { path: url = '/', method = 'GET', headers = {}, body = '', names = {} } = {}) {
  const s = await secure(`${names.target ?? host}:443`, names.sni === undefined ? host : names.sni)
  const lines = Object.entries(headers).map(([k, v]) => `${k}: ${v}\r\n`).join('')
  const said = (names.host ?? [host]).map((h) => `Host: ${h}\r\n`).join('')
  const text = await exchange(s, `${method} ${url} HTTP/1.1\r\n${said}${lines}Connection: close\r\n\r\n${body}`)
  return { status: Number(text.split(' ')[1]), text }
}

const bearer = (placeholder) => ({ Authorization: `Bearer ${placeholder}` })
const curl = (...args) => run('curl', ['-sS', '-m', '20', '--cacert', at('trust/bundle.crt'), '-x', `http://127.0.0.1:${swapPort}`, ...args], { env: { PATH: process.env.PATH } })

const hidden = (text) => { for (const value of REAL) assert.ok(!text.includes(value), 'a real value came back') }

// ── Where a value goes ───────────────────────────────────────────────────────

test('a bearer, a custom header, a cookie and two secrets at once arrive real', async () => {
  const { status } = await send('api.service.test', { headers: { ...bearer(T), 'X-Api-Key': O, cookie: `a=1; sid=${T}` } })
  assert.equal(status, 200)
  const { headers } = seen[0]
  assert.equal(headers.authorization, `Bearer ${TOKEN.value}`)
  assert.equal(headers['x-api-key'], OPEN.value)
  assert.equal(headers.cookie, `a=1; sid=${TOKEN.value}`)
  assert.equal(headers.host, 'api.service.test')
  assert.equal(headers['accept-encoding'], 'identity')
  assert.match(output(), /swap: put svc\/TOKEN on GET to api\.service\.test \(authorization, cookie\)/)
})

test('inside HTTP Basic, whatever the case of the header', async () => {
  const blob = Buffer.from(`x-access-token:${T}`).toString('base64')
  const { text } = await send('api.service.test', { headers: { aUTHORIZATION: `bAsIc ${blob}` } })
  assert.equal(Buffer.from(seen[0].headers.authorization.split(' ')[1], 'base64').toString(), `x-access-token:${TOKEN.value}`)
  // The blob made for it does not come back either.
  assert.ok(!text.includes(seen[0].headers.authorization.split(' ')[1]))
  assert.ok(text.includes(blob))
})

test('header names, order and repeats are kept', async () => {
  await send('api.service.test', { headers: { 'X-One': '1', 'x-TWO': 'é', 'X-one': '2' } })
  assert.deepEqual(seen[0].raw.slice(0, 8), ['Host', 'api.service.test', 'X-One', '1', 'x-TWO', 'é', 'X-one', '2'])
})

test('the query string: only for a secret that says so, encoded; never the path', async () => {
  assert.equal((await send('api.service.test', { path: `/x?a=1&key=${O}` })).status, 200)
  assert.equal(new URL(seen[0].url, 'https://x').searchParams.get('key'), OPEN.value)
  for (const url of [`/x?key=${T}`, `/bot${O}/x`, `/${O}?key=${O}`]) {
    const { status, text } = await send('api.service.test', { path: url })
    assert.equal(status, 403)
    assert.match(text, /connector svc\/(TOKEN|OPEN) is in the URL/)
  }
  assert.equal(seen.length, 1)
})

test('a JSON or form body: only for a secret that says so', async () => {
  const post = (type, body, extra = {}) => send('api.service.test', { method: 'POST', body, headers: { 'Content-Type': type, 'Content-Length': body.length, ...extra } })
  await post('application/json; charset=utf-8', JSON.stringify({ a: 'é', key: O, token: T }))
  assert.deepEqual(JSON.parse(seen[0].body), { a: 'é', key: OPEN.value, token: T })
  await post('application/x-www-form-urlencoded', `a=1&key=${O}`)
  assert.equal(new URLSearchParams(seen[1].body).get('key'), OPEN.value)
  // Not a type it reads, or said to be compressed: as it was sent.
  await post('text/plain', O)
  await post('application/json', O, { 'Content-Encoding': 'x' })
  assert.deepEqual(seen.slice(2).map((s) => s.body), [O, O])
})

test('a chunked body: filled when small, never corrupted when large', async () => {
  const chunked = (text, step) => {
    let out = ''
    for (let i = 0; i < text.length; i += step) out += `${text.slice(i, i + step).length.toString(16)}\r\n${text.slice(i, i + step)}\r\n`
    return `${out}0\r\n\r\n`
  }
  const post = (text, step) => send('api.service.test', { method: 'POST', body: chunked(text, step), headers: { 'Content-Type': 'application/json', 'Transfer-Encoding': 'chunked' } })
  await post(JSON.stringify({ key: O }), 5)
  assert.deepEqual(JSON.parse(seen[0].body), { key: OPEN.value })
  const large = JSON.stringify({ key: O, fill: 'y'.repeat(3_000_000) })
  assert.equal((await post(large, 60_000)).status, 200)
  assert.ok(seen[1].body === large)
  // The next secret's host, no body to fill: streamed.
  const s = await send('git.service.test', { method: 'PUT', body: chunked('abc', 1), headers: { 'Transfer-Encoding': 'chunked' } })
  assert.equal(s.status, 200)
  assert.equal(seen[2].body, 'abc')
  // No body and no length: none is announced upstream.
  await send('api.service.test', { method: 'POST' })
  assert.equal(seen[3].headers['content-length'], '0')
  assert.equal(seen[3].headers['transfer-encoding'], undefined)
})

test('two framings at once are refused', async () => {
  const { text } = await send('api.service.test', { method: 'POST', body: '0\r\n\r\nGET /smuggled HTTP/1.1\r\n\r\n', headers: { ...bearer(T), 'Content-Length': 5, 'Transfer-Encoding': 'chunked' } })
  hidden(text)
  assert.deepEqual(seen, [])
})

// ── Where it does not ────────────────────────────────────────────────────────

test('a placeholder bound elsewhere is a 403 that names the connector', async () => {
  const { status, text } = await send('api.service.test', { headers: bearer(X) })
  assert.equal(status, 403)
  assert.match(text, /connector svc\/OTHER was sent to a host it is not bound to.*other\.service\.test/)
  hidden(text)
  const basic = await send('api.service.test', { headers: { Authorization: `Basic ${Buffer.from(`u:${X}`).toString('base64')}` } })
  assert.equal(basic.status, 403)
  assert.deepEqual(seen, [])
  assert.deepEqual(dialled(), [])
  assert.match(output(), /swap: refused svc\/OTHER to api\.service\.test/)
})

test('CONNECT, server name and Host must agree', async () => {
  const H = 'api.service.test'
  const refused = {
    'Host: another': { host: ['open.test'] },
    'Host: private': { host: ['192.168.1.10'] },
    'Host: another bound one': { host: ['git.service.test'] },
    'Host: with a user': { host: [`${H}@open.test`] },
    'Host: another port': { host: [`${H}:8443`] },
    'two Hosts': { host: [H, 'open.test'] },
    'the same twice': { host: [H, H] },
    'no server name': { sni: '' },
  }
  for (const [name, names] of Object.entries(refused)) {
    const { status, text } = await send(H, { headers: bearer(T), names })
    assert.equal(status, 403, name)
    hidden(text)
  }
  // No Host at all: Node's own 400. The certificate is the CONNECT target's, so a
  // client checking another server name leaves; one that does not check gets a 403.
  const none = await exchange(await secure(`${H}:443`, H), `GET / HTTP/1.1\r\nConnection: close\r\n\r\n`)
  assert.match(none, /^HTTP\/1\.1 400/)
  await assert.rejects(secure(`${H}:443`, 'open.test'), /altnames/)
  const { socket } = await connect(`${H}:443`)
  const s = tls.connect({ socket, ca: fs.readFileSync(at('trust/bundle.crt')), servername: 'open.test', checkServerIdentity: () => undefined })
  assert.match(await exchange(s, `GET / HTTP/1.1\r\nHost: ${H}\r\nAuthorization: Bearer ${T}\r\nConnection: close\r\n\r\n`), /^HTTP\/1\.1 403/)
  assert.deepEqual(seen, [])
  assert.deepEqual(dialled(), [])
})

test('absolute-form, CONNECT in CONNECT, and HTTP/2 get nothing', async () => {
  const H = 'api.service.test'
  for (const url of ['http://192.168.1.10/', 'https://open.test/', `https://${H}/`]) {
    assert.equal((await send(H, { path: url, headers: bearer(T) })).status, 403, url)
  }
  const inner = await exchange(await secure(`${H}:443`, H), `CONNECT open.test:443 HTTP/1.1\r\nHost: ${H}\r\nAuthorization: Bearer ${T}\r\n\r\n`)
  assert.equal(inner, '')
  await assert.rejects(secure(`${H}:443`, H, { alpn: ['h2'] }), /no_application_protocol|no application protocol|disconnected|reset/i)
  const both = await secure(`${H}:443`, H, { alpn: ['h2', 'http/1.1'] })
  assert.equal(both.alpnProtocol, 'http/1.1')
  // HTTP/2's preface all the same, then its frames.
  const text = await exchange(both, 'PRI * HTTP/2.0\r\n\r\nSM\r\n\r\n\0\0\0\x04\0\0\0\0\0')
  assert.ok(!/^HTTP\/1\.1 2/.test(text))
  const h2c = await send(H, { headers: { ...bearer(T), Upgrade: 'h2c', 'HTTP2-Settings': 'AAMAAABkAAQAAP__' } })
  assert.equal(h2c.status, 200)
  assert.equal(seen[0].headers.upgrade, undefined)
  assert.equal(seen.length, 1)
})

test('the same host written otherwise is the same host', async () => {
  const { status } = await send('api.service.test', { headers: bearer(T), names: { target: 'API.Service.Test.', sni: 'API.service.test', host: ['Api.Service.Test:443'] } })
  assert.equal(status, 200)
  assert.equal(seen[0].headers.host, 'api.service.test')
})

test('a host nothing is bound to: a tunnel, its own certificate, the placeholder as it is', async () => {
  const s = await secure('open.test:443', 'open.test')
  assert.equal(s.getPeerX509Certificate().issuer, 'CN=upstream')
  await exchange(s, `GET / HTTP/1.1\r\nHost: open.test\r\nAuthorization: Bearer ${T}\r\nConnection: close\r\n\r\n`)
  assert.equal(seen[0].headers.authorization, `Bearer ${T}`)
  // The same host's address, or another port: not opened either.
  const ip = await secure(`${PUBLIC}:443`, 'api.service.test')
  assert.equal(ip.getPeerX509Certificate().issuer, 'CN=upstream')
  await exchange(ip, `GET / HTTP/1.1\r\nHost: api.service.test\r\nAuthorization: Bearer ${T}\r\nConnection: close\r\n\r\n`)
  assert.equal(seen[1].headers.authorization, `Bearer ${T}`)
})

test('the plain port swaps nothing', async () => {
  const s = await secure('api.service.test:443', 'api.service.test', { port: plainPort })
  assert.equal(s.getPeerX509Certificate().issuer, 'CN=upstream')
  await exchange(s, `GET / HTTP/1.1\r\nHost: api.service.test\r\nAuthorization: Bearer ${T}\r\nConnection: close\r\n\r\n`)
  assert.equal(seen[0].headers.authorization, `Bearer ${T}`)
})

test('unencrypted: refused, and unencrypted inside a CONNECT gets nothing', async () => {
  const get = (url, headers = '', port = swapPort) => exchange(net.connect(port, '127.0.0.1'), `GET ${url} HTTP/1.1\r\nHost: x\r\n${headers}Connection: close\r\n\r\n`)
  assert.match(await get('http://open.test/a', 'X-A: 1\r\n'), /^HTTP\/1\.1 200[^]*web$/)
  assert.equal(seen.length, 1)
  for (const line of [`Authorization: Bearer ${T}\r\n`, `Authorization: Basic ${Buffer.from(`u:${T}`).toString('base64')}\r\n`]) {
    assert.match(await get('http://api.service.test/', line), /^HTTP\/1\.1 403 Forbidden[^]*svc\/TOKEN was sent unencrypted/)
  }
  assert.match(await get(`http://api.service.test/?k=${O}`), /^HTTP\/1\.1 403/)
  assert.match(await get('https://api.service.test/', `Authorization: Bearer ${T}\r\n`), /^HTTP\/1\.1 400/)
  const { socket } = await connect('api.service.test:443')
  hidden(await exchange(socket, `GET / HTTP/1.1\r\nHost: api.service.test\r\nAuthorization: Bearer ${T}\r\n\r\n`))
  assert.equal(seen.length, 1)
})

// ── Public addresses only ────────────────────────────────────────────────────

test('a private address is refused with the same words, opened or not, on both ports', async () => {
  for (const port of [plainPort, swapPort]) {
    for (const target of ['private.test:443', 'private.test:80', 'local.test:443', '192.168.1.10:443', '127.0.0.1:80', '169.254.169.254:80', '[::1]:443', '[::ffff:10.0.0.1]:443']) {
      const { status, socket } = await connect(target, port)
      assert.equal(status, 'HTTP/1.1 403 Not a public address', target)
      socket.destroy()
    }
    const text = await exchange(net.connect(port, '127.0.0.1'), 'GET http://private.test/ HTTP/1.1\r\nHost: open.test\r\nConnection: close\r\n\r\n')
    assert.match(text, /^HTTP\/1\.1 403 Not a public address/)
    assert.match((await connect('nowhere.test:443', port)).status, /502 Unreachable/)
    assert.match((await connect('open.test:0', port)).status, /502/)
  }
  assert.deepEqual(dialled(), [])
})

test('every connection for an opened host is to the address that was checked', async () => {
  await send('api.service.test', { headers: bearer(T) })
  assert.deepEqual(dialled(), [`${PUBLIC}:443`])
})

// ── The service's own certificate ────────────────────────────────────────────

test('a service whose certificate, or TLS, is not good enough never gets the value', async () => {
  for (const host of ['expired.test', 'old.test', 'down.test']) {
    const { status, text } = await send(host, { headers: bearer(T) })
    assert.equal(status, 502, host)
    assert.match(text, new RegExp(`could not reach ${host}`))
  }
  // Or if the process is told not to check.
  const lax = await start({ NODE_TLS_REJECT_UNAUTHORIZED: '0', NODE_EXTRA_CA_CERTS: '' })
  try {
    const { socket } = await connect('api.service.test:443', lax.swap)
    const s = tls.connect({ socket, ca: fs.readFileSync(at('trust/bundle.crt')), servername: 'api.service.test' })
    assert.match(await exchange(s, `GET / HTTP/1.1\r\nHost: api.service.test\r\nAuthorization: Bearer ${T}\r\nConnection: close\r\n\r\n`), /^HTTP\/1\.1 502/)
  } finally { lax.kill() }
  assert.deepEqual(seen, [])
})

// ── The answer ───────────────────────────────────────────────────────────────

test('real values in the answer are turned back, in headers and body', async () => {
  const { text } = await send('api.service.test', { method: 'POST', body: `{"k":"${O}"}`, headers: { ...bearer(T), 'Content-Type': 'application/json', 'Content-Length': O.length + 8 } })
  assert.equal(seen[0].headers.authorization, `Bearer ${TOKEN.value}`)
  hidden(text)
  assert.ok(!text.includes(JSON.stringify(OPEN.value).slice(1, -1)))
  assert.match(text, new RegExp(`x-seen: Bearer ${T}`))
  assert.equal(text.split(T).length - 1, 2)
})

test('a value cut over several writes is found, and nothing is lost', async () => {
  const { stdout } = await curl('https://api.service.test/cut')
  assert.equal(stdout, `a ${T} b ${T}${T} ${TOKEN.value.slice(0, 12)}`)
})

test('compressed all the same: passed on, not a boundary, and noted', async () => {
  const { stdout } = await curl('--compressed', '-H', `Authorization: Bearer ${T}`, 'https://api.service.test/gzip')
  assert.ok(stdout.includes(TOKEN.value))
  assert.match(output(), /api\.service\.test answered compressed: not searched/)
})

test('HEAD keeps its length and has no body', async () => {
  const { status, text } = await send('api.service.test', { method: 'HEAD', headers: bearer(T) })
  assert.equal(status, 200)
  assert.match(text, /content-length: \d+\r\n/i)
  assert.match(text, /\r\n\r\n$/)
})

// ── Streams ──────────────────────────────────────────────────────────────────

test('several requests on one connection', async () => {
  const s = await secure('api.service.test:443', 'api.service.test')
  const one = (more = '') => `GET / HTTP/1.1\r\nHost: api.service.test\r\nAuthorization: Bearer ${T}\r\n${more}\r\n`
  const text = await exchange(s, one() + one() + one('Connection: close\r\n'))
  assert.equal(text.split('HTTP/1.1 200').length - 1, 3)
  assert.equal(seen.length, 3)
})

test('events arrive as they are sent', async () => {
  const s = await secure('api.service.test:443', 'api.service.test')
  s.write('GET /sse HTTP/1.1\r\nHost: api.service.test\r\nConnection: close\r\n\r\n')
  let events = 0
  for await (const chunk of s) {
    for (const [, sent] of chunk.toString().matchAll(/data: \d (\d+)/g)) {
      events++
      assert.ok(Date.now() - Number(sent) < 150)
    }
  }
  assert.equal(events, 3)
})

test('WebSocket: headers swapped, then bytes as they are; or the refusal', async () => {
  const ask = (url) => `GET ${url} HTTP/1.1\r\nHost: api.service.test\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nAuthorization: Bearer ${T}\r\n\r\n`
  const s = await secure('api.service.test:443', 'api.service.test')
  s.write(`${ask('/ws')}first ${T}`)
  let text = ''
  s.on('data', (d) => { text += d.toString('latin1') })
  while (!text.includes('first')) await sleep(10)
  assert.match(text, /^HTTP\/1\.1 101 [^]*\r\n\r\nfirst /)
  assert.match(text, new RegExp(`X-Seen: Bearer ${T}\r\n`))
  assert.equal(seen[0].headers.authorization, `Bearer ${TOKEN.value}`)
  assert.equal(seen[0].headers.upgrade, 'websocket')
  assert.ok(text.endsWith(`first ${T}`)) // messages are not looked at
  s.write('\x00\xffmore', 'latin1')
  while (!text.endsWith('\x00\xffmore')) await sleep(10)
  s.destroy()
  const no = await exchange(await secure('api.service.test:443', 'api.service.test'), ask('/no'))
  assert.match(no, /^HTTP\/1\.1 401 Unauthorized[^]*\r\nno\r\n/)
})

test('a large upload and many downloads at once', async () => {
  fs.writeFileSync(at('big'), Buffer.alloc(20_000_000, 'z'))
  const { stdout } = await curl('-T', at('big'), 'https://api.service.test/up')
  assert.equal(JSON.parse(stdout).body, 20_000_000)
  const sizes = await Promise.all(Array.from({ length: 30 }, () => curl('-o', '/dev/null', '-w', '%{size_download}', 'https://api.service.test/blob').then((r) => r.stdout)))
  assert.deepEqual(new Set(sizes), new Set(['5242880']))
})

test('git clones and pushes with the placeholder as its password', async () => {
  const g = (...args) => run('git', args, { cwd: dir, env: {
    PATH: process.env.PATH, HOME: dir, GIT_TERMINAL_PROMPT: '0', GIT_SSL_CAINFO: at('trust/bundle.crt'), https_proxy: `http://127.0.0.1:${swapPort}`,
    GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t.test', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t.test',
  } })
  const url = `https://x-access-token:${T}@git.service.test/git/repo.git`
  await g('clone', '-q', url, at('w'))
  fs.writeFileSync(at('w/big'), Buffer.from(Array.from({ length: 3_000_000 }, () => Math.random() * 256)))
  await g('-C', at('w'), 'add', '.')
  await g('-C', at('w'), 'commit', '-qm', 'one')
  await g('-C', at('w'), 'push', '-q', 'origin', 'HEAD:main')
  await g('clone', '-q', url, at('w2'))
  assert.ok(fs.readFileSync(at('w/big')).equals(fs.readFileSync(at('w2/big'))))
  await assert.rejects(g('ls-remote', 'https://x-access-token:wrong@git.service.test/git/repo.git'), /Authentication failed/)
})

// ── The secrets file ─────────────────────────────────────────────────────────

test('missing, empty or malformed: nothing is swapped, the web works, no restart', async () => {
  const works = async () => {
    const s = await secure('api.service.test:443', 'api.service.test')
    assert.equal(s.getPeerX509Certificate().issuer, 'CN=upstream')
    await exchange(s, `GET / HTTP/1.1\r\nHost: api.service.test\r\nAuthorization: Bearer ${T}\r\nConnection: close\r\n\r\n`)
    assert.equal(seen.pop().headers.authorization, `Bearer ${T}`)
  }
  fs.rmSync(at('run/credentials.json'))
  await works()
  for (const content of ['', `[{"value":"${TOKEN.value}`, '{}', 'null', '[]', '[null, 3]']) {
    store(content)
    await works()
  }
  assert.equal(egress.exitCode, null)
})

test('a bad entry disables only itself', async () => {
  store([
    { ...TOKEN, value: 'has\r\nX-Evil: 1' }, { ...TOKEN, value: 'short' }, { ...TOKEN, placeholder: 'short' }, { ...TOKEN, hosts: [] },
    { ...TOKEN, hosts: ['*'] }, { ...TOKEN, hosts: ['10.0.0.1'] }, { ...TOKEN, hosts: 'api.service.test' }, { ...TOKEN, value: 12 },
    OTHER, { ...TOKEN, placeholder: X },
  ])
  await send('other.service.test', { headers: bearer(X) })
  assert.equal(seen[0].headers.authorization, `Bearer ${OTHER.value}`)
  const s = await secure('api.service.test:443', 'api.service.test')
  assert.equal(s.getPeerX509Certificate().issuer, 'CN=upstream')
  s.destroy()
})

test('a change applies to the next request, and drops nothing', async () => {
  const tunnel = await secure('open.test:443', 'open.test')
  const opened = await secure('api.service.test:443', 'api.service.test')
  store([{ ...TOKEN, value: `${TOKEN.value}new`, hosts: ['open.test'] }])
  const s = await secure('open.test:443', 'open.test')
  assert.equal(s.getPeerX509Certificate().issuer, 'CN=Jarvis account CA')
  await exchange(s, `GET / HTTP/1.1\r\nHost: open.test\r\nAuthorization: Bearer ${T}\r\nConnection: close\r\n\r\n`)
  assert.equal(seen[0].headers.authorization, `Bearer ${TOKEN.value}new`)
  // Opened before: still there, under the new rules.
  assert.match(await exchange(opened, `GET / HTTP/1.1\r\nHost: api.service.test\r\nAuthorization: Bearer ${T}\r\nConnection: close\r\n\r\n`), /^HTTP\/1\.1 403/)
  assert.match(await exchange(tunnel, 'GET / HTTP/1.1\r\nHost: open.test\r\nConnection: close\r\n\r\n'), /^HTTP\/1\.1 200/)
})

// ── Certificates, start ──────────────────────────────────────────────────────

test('the authority: made once, its key kept apart, a sound certificate per host', async () => {
  assert.equal(fs.statSync(at('ca/ca.pem')).mode & 0o777, 0o600)
  const published = ['ca.crt', 'bundle.crt', 'chromium/jarvis.json'].map((f) => fs.readFileSync(at('trust', f), 'utf8'))
  for (const text of published) assert.ok(!text.includes('PRIVATE KEY'))
  const ca = new X509Certificate(published[0])
  assert.deepEqual(new X509Certificate(Buffer.from(JSON.parse(published[2]).CACertificates[0], 'base64')).raw, ca.raw)
  assert.ok(published[1].split('BEGIN CERTIFICATE').length > 100)
  const leaf = (await secure('api.service.test:443', 'api.service.test')).getPeerX509Certificate()
  assert.equal(leaf.subjectAltName, 'DNS:api.service.test')
  assert.ok(leaf.verify(ca.publicKey) && !leaf.ca)
  const days = (Date.parse(leaf.validTo) - Date.now()) / 86_400_000
  assert.ok(days > 88 && days < 91)

  // A restart keeps it; without it, or with a broken one, there is another.
  const again = async () => { (await start()).kill(); return new X509Certificate(fs.readFileSync(at('trust/ca.crt'))).fingerprint256 }
  assert.equal(await again(), ca.fingerprint256)
  const before = fs.readFileSync(at('ca/ca.pem'))
  for (const broken of [() => fs.rmSync(at('ca/ca.pem')), () => fs.writeFileSync(at('ca/ca.pem'), 'x')]) {
    broken()
    assert.notEqual(await again(), ca.fingerprint256)
  }
  // For the tests that follow: the running process and the files agree again.
  fs.writeFileSync(at('ca/ca.pem'), before)
  assert.equal(await again(), ca.fingerprint256)
})

test('no place for a certificate: nothing is opened, the web works', async () => {
  const child = await start({ SWAP_CA: at('nowhere'), SWAP_TRUST: at('nowhere') })
  try {
    const s = await secure('api.service.test:443', 'api.service.test', { port: child.swap })
    assert.equal(s.getPeerX509Certificate().issuer, 'CN=upstream')
    s.destroy()
    assert.match(child.text, /no certificate authority/)
  } finally { child.kill() }
})

test('without its settings: the plain port alone, as before', async () => {
  const child = await start({ SWAP_SECRETS: '' })
  assert.ok(child.plain)
  assert.ok(!child.swap)
  child.kill()
})

test('no real value is in the log, in any form', () => {
  for (const { value } of ALL) {
    for (const form of [value, encodeURIComponent(value), JSON.stringify(value).slice(1, -1), ...[0, 1, 2].map((n) => Buffer.from('x'.repeat(n) + value).toString('base64').slice(4, -4))]) {
      assert.ok(!output().includes(form))
    }
  }
  assert.ok(output().split('\n').length > 50)
})
