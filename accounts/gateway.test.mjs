// node --test accounts/gateway.test.mjs (node 24.5 or later, and openssl)
//
// The real gateway process, with a stand-in for egress: a CONNECT proxy that notes
// the host asked for and connects to a local TLS server, whose certificate the
// gateway is told to trust. So api.anthropic.com needs no override, and the tests
// see the host the gateway really goes for.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { after, before, beforeEach, test } from 'node:test'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gateway-test-'))
const file = path.join(dir, 'credentials.json')
const store = (value) => {
  // As the backend writes it: a rename.
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(value))
  fs.renameSync(`${file}.tmp`, file)
}
const KEYS = {
  'claude-subscription': { key: 'real-claude' },
  'claude-api-key': { key: 'real-api-key' },
  openrouter: { key: 'real-openrouter' },
}

let gateway, port, upstream, proxy
let connects, seen, respond

before(async () => {
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=test',
    '-addext', 'subjectAltName=DNS:api.anthropic.com,DNS:openrouter.ai,DNS:other.example',
    '-keyout', path.join(dir, 'key.pem'), '-out', path.join(dir, 'cert.pem')], { stdio: 'ignore' })
  upstream = https.createServer({
    key: fs.readFileSync(path.join(dir, 'key.pem')), cert: fs.readFileSync(path.join(dir, 'cert.pem')),
  }, async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    seen.push({ method: req.method, url: req.url, headers: req.headers, body })
    respond(req, res)
  }).listen(0, '127.0.0.1')
  await once(upstream, 'listening')
  proxy = http.createServer((_req, res) => res.writeHead(500).end())
  proxy.on('connect', (req, client, head) => {
    connects.push(req.url)
    const socket = net.connect(upstream.address().port, '127.0.0.1', () => {
      client.write('HTTP/1.1 200 ok\r\n\r\n')
      socket.write(head)
      client.pipe(socket).pipe(client)
    })
    for (const s of [socket, client]) s.on('error', () => { socket.destroy(); client.destroy() })
  }).listen(0, '127.0.0.1')
  await once(proxy, 'listening')
  gateway = spawn(process.execPath, [path.join(import.meta.dirname, 'gateway.mjs')], {
    env: {
      PORT: '0', GATEWAY_CREDENTIALS: file, NODE_USE_ENV_PROXY: '1',
      HTTPS_PROXY: `http://127.0.0.1:${proxy.address().port}`,
      NODE_EXTRA_CA_CERTS: path.join(dir, 'cert.pem'),
    },
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  const [line] = await once(gateway.stdout, 'data')
  port = Number(/listening on (\d+)/.exec(line)[1])
})

after(() => {
  gateway.kill()
  proxy.close()
  proxy.closeAllConnections()
  upstream.close()
  upstream.closeAllConnections()
  fs.rmSync(dir, { recursive: true })
})

beforeEach(() => {
  connects = []
  seen = []
  respond = (_req, res) => res.writeHead(200, { 'content-type': 'application/json', 'x-from': 'upstream' }).end('{"ok":true}')
  store(KEYS)
})

/** Raw, unlike fetch: `path` and every header go out as given. */
function call(pathname, { method = 'POST', headers = {}, body = '{}' } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: pathname, method, headers, agent: false }, async (res) => {
      let text = ''
      for await (const chunk of res) text += chunk
      resolve({ status: res.statusCode, headers: res.headers, text })
    })
    req.on('error', reject)
    req.end(body)
  })
}

const CLIENT = {
  authorization: 'Bearer placeholder', 'x-api-key': 'client-key', 'proxy-authorization': 'Basic eA==',
  cookie: 'a=b', 'anthropic-beta': 'oauth-2025-04-20', 'content-type': 'application/json',
}

test('/claude-subscription: the stored token replaces what the client sent; the rest passes untouched', async () => {
  const res = await call('/claude-subscription/v1/messages?beta=true', { headers: CLIENT, body: '{"a": 1}' })
  assert.equal(res.status, 200)
  assert.equal(res.text, '{"ok":true}')
  assert.equal(res.headers['x-from'], 'upstream')
  const [{ method, url, headers, body }] = seen
  assert.deepEqual([method, url, body], ['POST', '/v1/messages?beta=true', '{"a": 1}'])
  assert.equal(headers.authorization, 'Bearer real-claude')
  assert.equal(headers.host, 'api.anthropic.com')
  assert.equal(headers['anthropic-beta'], 'oauth-2025-04-20')
  for (const name of ['x-api-key', 'proxy-authorization', 'cookie']) assert.equal(headers[name], undefined, name)
  assert.doesNotMatch(JSON.stringify(headers), /placeholder|client-key/)
})

test('/claude-api-key: the key goes in x-api-key, and nothing in authorization', async () => {
  const res = await call('/claude-api-key/v1/messages', { headers: CLIENT })
  assert.equal(res.status, 200)
  const [{ url, headers }] = seen
  assert.deepEqual([url, headers.host, headers['x-api-key']], ['/v1/messages', 'api.anthropic.com', 'real-api-key'])
  assert.equal(headers.authorization, undefined)
  assert.doesNotMatch(JSON.stringify(headers), /placeholder|client-key|real-claude/)
})

test('/openrouter: its key and address, path included', async () => {
  const res = await call('/openrouter/v1/messages', { headers: CLIENT })
  assert.equal(res.status, 200)
  assert.deepEqual(connects, ['openrouter.ai:443'])
  assert.equal(seen[0].url, '/api/v1/messages')
  assert.equal(seen[0].headers.host, 'openrouter.ai')
  assert.equal(seen[0].headers.authorization, 'Bearer real-openrouter')
  assert.equal(seen[0].headers['x-api-key'], undefined)
})

test('/openrouter: images and video, with its key', async () => {
  for (const [method, p] of [
    ['POST', '/v1/images'], ['POST', '/v1/videos'], ['GET', '/v1/videos/job-Ab_1'], ['GET', '/v1/videos/job-Ab_1/content?index=0'],
  ]) {
    const res = await call(`/openrouter${p}`, { method, headers: CLIENT, body: method === 'POST' ? '{"prompt":"x"}' : '' })
    assert.equal(res.status, 200, p)
    const { headers, ...sent } = seen.at(-1)
    assert.deepEqual([sent.method, sent.url, sent.body], [method, `/api${p}`, method === 'POST' ? '{"prompt":"x"}' : ''])
    assert.equal(headers.authorization, 'Bearer real-openrouter')
  }
})

test('nothing around images and video, and nothing of them on the Claude routes', async () => {
  for (const [method, p] of [
    ['GET', '/openrouter/v1/images'], ['GET', '/openrouter/v1/videos'], ['DELETE', '/openrouter/v1/videos/job'],
    ['POST', '/openrouter/v1/videos/job'], ['GET', '/openrouter/v1/videos/job/content/x'], ['GET', '/openrouter/v1/videos/'],
    ['GET', '/openrouter/v1/videos/../keys'], ['GET', '/openrouter/v1/videos/%2e%2e/credits'], ['GET', '/openrouter/v1/videos/..%2fkeys'],
    ['POST', '/openrouter/v1/images/jobs'], ['POST', '/openrouter/v1/chat/completions'], ['GET', '/openrouter/v1/credits'],
    ['POST', '/claude-subscription/v1/images'], ['POST', '/claude-api-key/v1/videos'], ['GET', '/claude-api-key/v1/videos/job'],
  ]) assert.equal((await call(p, { method, headers: CLIENT, body: '' })).status, 404, `${method} ${p}`)
  assert.deepEqual(seen, [])
})

test('a large video arrives whole, and is not held in memory', async () => {
  const chunk = Buffer.alloc(1 << 20, 7)
  const chunks = 300 // MB
  respond = async (_req, res) => {
    res.writeHead(200, { 'content-type': 'video/mp4', 'content-length': chunks * chunk.length })
    for (let i = 0; i < chunks; i++) if (!res.write(chunk)) await once(res, 'drain')
    res.end()
  }
  const req = http.request({ host: '127.0.0.1', port, path: '/openrouter/v1/videos/job/content', agent: false })
  req.end()
  const [res] = await once(req, 'response')
  assert.equal(res.headers['content-type'], 'video/mp4')
  let size = 0
  for await (const part of res) size += part.length
  assert.equal(size, chunks * chunk.length)
  if (process.platform === 'linux') {
    const peak = Number(/VmHWM:\s+(\d+)/.exec(fs.readFileSync(`/proc/${gateway.pid}/status`, 'utf8'))[1])
    assert.ok(peak < chunks * 1024, `the gateway peaked at ${peak} kB`)
  }
})

test('a stream arrives as it is written', async () => {
  let release
  const gate = new Promise((resolve) => { release = resolve })
  respond = async (_req, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.write('event: one\n\n')
    await gate
    res.end('event: two\n\n')
  }
  const req = http.request({ host: '127.0.0.1', port, path: '/claude-subscription/v1/messages', method: 'POST', agent: false })
  req.end('{}')
  const [res] = await once(req, 'response')
  const [first] = await once(res, 'data')
  // Upstream has not finished: it is waiting for the line after this one.
  assert.equal(String(first), 'event: one\n\n')
  release()
  let rest = ''
  for await (const chunk of res) rest += chunk
  assert.equal(rest, 'event: two\n\n')
})

test('a request body is passed on as it comes', async () => {
  const req = http.request({ host: '127.0.0.1', port, path: '/claude-subscription/v1/messages', method: 'POST', agent: false })
  const arrived = new Promise((resolve) => upstream.prependOnceListener('request', (r) => r.once('data', resolve)))
  req.write('first')
  assert.equal(String(await arrived), 'first')
  req.end(' second')
  const [res] = await once(req, 'response')
  res.resume()
  assert.equal(seen[0].body, 'first second')
})

test('a client that leaves stops the upstream request', async () => {
  let closed
  const gone = new Promise((resolve) => { closed = resolve })
  respond = (_req, res) => { res.on('close', closed); res.writeHead(200).write('x') }
  const req = http.request({ host: '127.0.0.1', port, path: '/claude-subscription/v1/messages', method: 'POST', agent: false })
  req.on('error', () => {})
  req.end('{}')
  await once(req, 'response')
  req.destroy()
  await gone
})

test('anything but a model call is refused, and nothing is sent', async () => {
  for (const p of [
    '/', '/v1/messages', '/other/v1/messages', '/constructor/v1/messages', '/openai/v1/messages', '/claude-subscription', '/claude-subscription/', '/claude-subscription/api/oauth/claude_cli/create_api_key',
    '/claude-subscription/v1/organizations', '/claude-subscription/v1/messages/batches', '/openrouter/v1/keys', '/claude-api-key/v1/organizations', '/claude-subscriptionx/v1/messages',
    '/claude-subscription/v1/models/../../api/oauth/profile', '/claude-subscription/v1/models/%2e%2e/%2e%2e/api/oauth/profile',
    '/claude-subscription/v1/models/..%2f..%2fapi', '/claude-subscription//v1/messages',
  ]) {
    const res = await call(p, { headers: CLIENT })
    assert.equal(res.status, 404, p)
    assert.equal(JSON.parse(res.text).error.type, 'not_found_error')
  }
  assert.deepEqual([connects, seen], [[], []])
})

test('the upstream host never comes from the request', async () => {
  for (const [p, headers] of [
    ['/claude-subscription/v1/messages', { host: 'other.example' }],
    ['/claude-subscription/v1/messages', { 'x-forwarded-host': 'other.example', forwarded: 'host=other.example' }],
    ['http://other.example/claude-subscription/v1/messages', {}],
    ['//other.example/claude-subscription/v1/messages', {}],
    ['/claude-subscription/v1/models/@other.example', {}],
    ['/claude-subscription/v1/messages?base=https://other.example', {}],
  ]) {
    const res = await call(p, { headers })
    if (res.status === 200) assert.equal(seen.at(-1).headers.host, 'api.anthropic.com', p)
    else assert.equal(res.status, 404, p)
  }
  assert.ok(seen.length >= 5)
  // The connections are kept and reused, so there may be none; never one elsewhere.
  for (const host of connects) assert.equal(host, 'api.anthropic.com:443')
})

test('a changed credentials file applies to the next request', async () => {
  await call('/claude-subscription/v1/messages')
  // An address in the file is not one the gateway goes to.
  store({ ...KEYS, 'claude-subscription': { key: 'second-claude', baseUrl: 'https://other.example' } })
  await call('/claude-subscription/v1/messages')
  await call('/openrouter/v1/messages')
  assert.deepEqual(seen.map((r) => r.headers.authorization), ['Bearer real-claude', 'Bearer second-claude', 'Bearer real-openrouter'])
  assert.deepEqual(seen.map((r) => r.headers.host), ['api.anthropic.com', 'api.anthropic.com', 'openrouter.ai'])
})

test('with no key, or no file, it answers 401 itself', async () => {
  store({ openrouter: {} })
  assert.equal((await call('/claude-api-key/v1/messages', { headers: CLIENT })).status, 401)
  assert.equal((await call('/claude-subscription/v1/messages', { headers: CLIENT })).status, 401)
  assert.equal((await call('/openrouter/v1/messages', { headers: CLIENT })).status, 401)
  fs.rmSync(file)
  const res = await call('/claude-subscription/v1/messages', { headers: CLIENT })
  assert.equal(res.status, 401)
  assert.equal(JSON.parse(res.text).error.type, 'authentication_error')
  assert.deepEqual(seen, [])
})
