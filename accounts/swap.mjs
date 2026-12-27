// Puts connectors' real secrets on requests, on their way out of an account.
//
// The agent only holds placeholders. The backend writes which value stands behind
// each, and the hosts it may go to (backend/src/connector-swap.ts), as a list of
//
//   { connector, field, placeholder, value, hosts: ['api.github.com'], query?, body? }
//
// Only TLS to port 443 of a listed host is opened here, with a certificate of the
// account's own authority, which the engine trusts. The rest stays a tunnel: bytes
// this file never sees. On an opened connection:
//
// - The CONNECT target, the TLS server name and the Host header must be the same
//   host. The first alone is not enough: a CDN serves many sites from one address
//   and picks by Host. HTTP/1.1 only, so there is no other place to name one.
// - A placeholder is replaced where APIs take a token: in header values, and inside
//   HTTP Basic (git). In the query string, or in a small JSON or form body, only for
//   secrets that say so. An encoded placeholder is not recognised.
// - A placeholder of a secret bound to another host is a 403 that says so.
// - Real values in the answer are turned back into placeholders. Best effort: a
//   service that repeats one compressed, or encoded otherwise, gives it away.
//
// Any doubt, about the file or a request, means no real value: a placeholder that
// gets through is worthless. Nothing here logs a value, a header or a URL.
import { execFile, execFileSync } from 'node:child_process'
import { createPrivateKey, X509Certificate } from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import { pipeline, setDefaultHighWaterMark, Transform } from 'node:stream'
import tls from 'node:tls'
import { promisify } from 'node:util'

const { SWAP_SECRETS, SWAP_CA, SWAP_TRUST } = process.env

const MAX_BODY = 1024 * 1024 // a larger body is passed on as it is
const TLS_TIMEOUT = 15_000
const DAY = 86_400_000
const MAX_SERVERS = 200

const HOST = /^(?=.{1,253}$)([a-z0-9_-]{1,63}\.)+[a-z][a-z0-9-]{0,62}$/
const PLACEHOLDER = /^[A-Za-z0-9_-]{24,}$/
const VALUE = /^[\x21-\x7e]{8,}$/ // no space, no line break: it goes in a header

// Those that concern one connection. `expect`: Node already answered it.
const HOP = ['connection', 'keep-alive', 'proxy-connection', 'proxy-authorization', 'proxy-authenticate',
  'te', 'trailer', 'upgrade', 'expect']

const log = (text) => console.log(`swap: ${text}`)
const plain = (host) => String(host || '').toLowerCase().replace(/\.$/, '')

class Refused extends Error {
  status = 403
  reason = 'Forbidden'
}

// An answer goes through half a dozen streams, each holding this much of it. At
// Node's 64 kB, a hundred downloads at once took 120 MB; the sockets' own buffers
// come on top (tcp_rmem in compose.yml).
setDefaultHighWaterMark(false, 16_384)

// ── The secrets ──────────────────────────────────────────────────────────────

let stamp
let known = []

/** The current list. Read again when the file changes, empty when it is unusable. */
function secrets() {
  let now = 'missing'
  try {
    const s = fs.statSync(SWAP_SECRETS)
    now = `${s.ino} ${s.ctimeMs} ${s.size}`
  } catch { /* no connector yet */ }
  if (now === stamp) return known
  stamp = now
  known = []
  let entries
  try {
    entries = JSON.parse(fs.readFileSync(SWAP_SECRETS, 'utf8'))
    if (!Array.isArray(entries)) throw new Error()
  } catch { // not the error's message: it can quote the file
    log(`secrets file ${now === 'missing' ? 'missing' : 'unusable'}, nothing is swapped`)
    return known
  }
  entries.forEach((entry, i) => {
    const { connector, field, placeholder, value, hosts, query, body } = entry ?? {}
    const text = [connector, field, placeholder, value].every((v) => typeof v === 'string')
    if (!text || !PLACEHOLDER.test(placeholder) || !VALUE.test(value) || !Array.isArray(hosts) || !hosts.length
      || !hosts.every((h) => HOST.test(h)) || known.some((s) => s.placeholder === placeholder)) {
      return log(`entry ${i} ignored`)
    }
    known.push({ name: `${connector}/${field}`.replace(/[^\w./-]/g, '?'), placeholder, value, hosts, query: query === true, body: body === true })
  })
  log(`${known.length} secrets loaded`)
  return known
}

// ── The request ──────────────────────────────────────────────────────────────

function refuse(secret, host, why) {
  log(`refused ${secret.name} to ${host}: ${why}`)
  throw new Refused(`the placeholder of connector ${secret.name} ${why}. It is only put in on HTTPS requests to: ${secret.hosts.join(', ')}`)
}

/** A header value with the real secret in, and the Basic blob made for it if there is one. */
function fill(name, value, { placeholder, value: real }) {
  if (value.includes(placeholder)) return { value: value.replaceAll(placeholder, () => real) }
  const [, blob] = (name === 'authorization' && /^basic +(\S+) *$/i.exec(value)) || []
  const pair = blob && Buffer.from(blob, 'base64').toString('latin1')
  if (!pair?.includes(placeholder)) return null
  const made = Buffer.from(pair.replaceAll(placeholder, () => real), 'latin1').toString('base64')
  return { value: `Basic ${made}`, undo: [made, blob] }
}

/** What to send for this request, and what to undo in the answer. Throws a Refused. */
function swapped(req, host) {
  const headers = []
  const named = []
  const hop = new Set([...HOP, ...String(req.headers.connection ?? '').split(',').map((n) => n.trim().toLowerCase())])
  for (let i = 0; i < req.rawHeaders.length; i += 2) {
    const name = req.rawHeaders[i].toLowerCase()
    if (name === 'host') named.push(req.rawHeaders[i + 1])
    // An answer that is compressed could not be searched as it streams.
    else if (name !== 'accept-encoding' && !hop.has(name)) headers.push([req.rawHeaders[i], req.rawHeaders[i + 1]])
  }
  if (named.length !== 1 || plain(named[0].replace(/:443$/, '')) !== host || plain(req.socket.servername) !== host || !req.url.startsWith('/')) {
    log(`refused a request on a connection to ${host}: it names another host`)
    throw new Refused(`this connection is to ${host}, and the request or its TLS server name says otherwise`)
  }
  const coding = req.headers['transfer-encoding']
  if (coding && coding.toLowerCase() !== 'chunked') throw new Refused('unsupported transfer-encoding')

  let url = req.url
  const undo = []
  const inBody = []
  for (const secret of secrets()) {
    const { placeholder, value } = secret
    const bound = secret.hosts.includes(host)
    const where = []
    for (const header of headers) {
      const filled = fill(header[0].toLowerCase(), header[1], secret)
      if (!filled) continue
      if (!bound) refuse(secret, host, 'was sent to a host it is not bound to')
      header[1] = filled.value
      if (filled.undo) undo.push(filled.undo)
      where.push(header[0].toLowerCase())
    }
    if (url.includes(placeholder)) {
      if (!bound) refuse(secret, host, 'was sent to a host it is not bound to')
      const path = url.split('?', 1)[0]
      if (!secret.query || path.includes(placeholder)) refuse(secret, host, 'is in the URL, where it is not put in')
      url = url.replaceAll(placeholder, () => encodeURIComponent(value))
      where.push('query')
    }
    if (!bound) continue
    for (const form of new Set([value, encodeURIComponent(value), JSON.stringify(value).slice(1, -1)])) undo.push([form, placeholder])
    if (secret.body) inBody.push(secret)
    if (where.length) log(`put ${secret.name} on ${req.method} to ${host} (${where.join(', ')})`)
  }
  headers.unshift(['Host', host])
  headers.push(['Accept-Encoding', 'identity'])
  return { url, headers, undo, inBody }
}

/** Puts secrets in a small JSON or form body. Returns the chunks read; the rest, if any, is still in `req`. */
async function fillBody(req, host, out) {
  const type = String(req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase()
  const json = /^application\/([\w.-]+\+)?json$/.test(type)
  if (!out.inBody.length || (!json && type !== 'application/x-www-form-urlencoded')
    || req.headers['content-encoding'] || Number(req.headers['content-length'] ?? 0) > MAX_BODY) return []
  const chunks = []
  let size = 0
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    chunks.push(chunk)
    size += chunk.length
    if (size > MAX_BODY) return chunks
  }
  let body = Buffer.concat(chunks).toString('latin1')
  for (const { name, placeholder, value } of out.inBody) {
    if (!body.includes(placeholder)) continue
    body = body.replaceAll(placeholder, () => (json ? JSON.stringify(value).slice(1, -1) : encodeURIComponent(value)))
    log(`put ${name} on ${req.method} to ${host} (body)`)
  }
  out.headers = out.headers.filter(([name]) => !['content-length', 'transfer-encoding'].includes(name.toLowerCase()))
  out.headers.push(['Content-Length', String(body.length)])
  return [Buffer.from(body, 'latin1')]
}

// ── The answer ───────────────────────────────────────────────────────────────

/** Replaces in a stream, holding back only an end that could be the start of a secret. */
function scrubber(undo) {
  const pairs = undo.map(([real, fake]) => [Buffer.from(real, 'latin1'), Buffer.from(fake, 'latin1')])
  const longest = Math.max(...pairs.map(([real]) => real.length))
  let held = Buffer.alloc(0)
  const replace = (data) => {
    for (const [real, fake] of pairs) {
      const parts = []
      let from = 0
      for (let at; (at = data.indexOf(real, from)) >= 0; from = at + real.length) parts.push(data.subarray(from, at), fake)
      if (from) data = Buffer.concat([...parts, data.subarray(from)])
    }
    return data
  }
  const cut = (data) => {
    for (let n = Math.min(longest - 1, data.length); n > 0; n--) {
      const at = data.length - n
      if (pairs.some(([real]) => n < real.length && data[at] === real[0] && data.compare(real, 0, n, at) === 0)) return at
    }
    return data.length
  }
  return new Transform({
    transform(chunk, _encoding, done) {
      const data = replace(held.length ? Buffer.concat([held, chunk]) : chunk)
      const end = cut(data)
      held = Buffer.from(data.subarray(end))
      done(null, data.subarray(0, end))
    },
    flush(done) { done(null, held) },
  })
}

/** The answer's headers, real values turned back, as name and value in turn. */
function answered(answer, undo, dropped) {
  const out = []
  for (let i = 0; i < answer.rawHeaders.length; i += 2) {
    if (dropped.has(answer.rawHeaders[i].toLowerCase())) continue
    out.push(answer.rawHeaders[i], undo.reduce((text, [real, fake]) => text.replaceAll(real, () => fake), answer.rawHeaders[i + 1]))
  }
  return out
}

// ── Certificates ─────────────────────────────────────────────────────────────

const EC = ['-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes']
const caFile = `${SWAP_CA}/ca.pem`

function writeWhole(file, content, mode) {
  fs.rmSync(`${file}.new`, { force: true })
  fs.writeFileSync(`${file}.new`, content, { mode })
  fs.renameSync(`${file}.new`, file)
}

/** The account's own authority, made the first time. Its key stays in SWAP_CA, which only this container mounts. */
function authority() {
  try {
    const pem = fs.readFileSync(caFile)
    const cert = new X509Certificate(pem)
    if (cert.checkPrivateKey(createPrivateKey(pem)) && Date.parse(cert.validTo) > Date.now() + 365 * DAY) return cert
  } catch { /* none yet, or unusable */ }
  const pem = execFileSync('openssl', ['req', '-x509', ...EC, '-days', '3650', '-subj', '/CN=Jarvis account CA',
    '-addext', 'basicConstraints=critical,CA:TRUE,pathlen:0', '-addext', 'keyUsage=critical,keyCertSign,cRLSign',
    '-keyout', '-', '-out', '-'], { stdio: ['ignore', 'pipe', 'ignore'] })
  writeWhole(caFile, pem, 0o600)
  log('made a certificate authority')
  return new X509Certificate(pem)
}

/** What the engine mounts: the public roots with or without ours, for each kind of program. */
function publish(ca) {
  const own = ca ? ca.toString() : ''
  writeWhole(`${SWAP_TRUST}/ca.crt`, own, 0o644)
  writeWhole(`${SWAP_TRUST}/bundle.crt`, `${tls.getCACertificates('bundled').join('\n')}\n${own}`, 0o644)
  // Chromium reads none of the usual variables, only a policy.
  writeWhole(`${SWAP_TRUST}/chromium/jarvis.json`, JSON.stringify({ CACertificates: ca ? [ca.raw.toString('base64')] : [] }), 0o644)
}

const run = promisify(execFile)

/** A key and a certificate for one host. */
async function leaf(host) {
  const { stdout } = await run('openssl', ['req', '-x509', '-CA', caFile, '-CAkey', caFile, ...EC, '-days', '90',
    '-subj', '/CN=Jarvis account', '-addext', `subjectAltName=critical,DNS:${host}`,
    '-addext', 'basicConstraints=critical,CA:FALSE', '-addext', 'keyUsage=critical,digitalSignature',
    '-addext', 'extendedKeyUsage=serverAuth', '-keyout', '-', '-out', '-'])
  return stdout
}

// ── The proxy ────────────────────────────────────────────────────────────────

/** `dial(host, port)` opens every connection (egress.mjs); `join(client, upstream)` relays between two. */
export function createSwap({ dial, join }) {
  let ca = null
  try { ca = authority() } catch (err) { log(`no certificate authority (${err.code ?? 'openssl failed'}), nothing is swapped`) }
  try { publish(ca) } catch (err) { log(`could not publish the certificates (${err.code})`) }

  /** TLS to the real service: its certificate is checked against the public roots, and its name. */
  async function secure(host) {
    const socket = await dial(host, 443)
    const upstream = tls.connect({ socket, servername: host, ALPNProtocols: ['http/1.1'], minVersion: 'TLSv1.2', rejectUnauthorized: true })
    return new Promise((resolve, reject) => {
      upstream.setTimeout(TLS_TIMEOUT, () => upstream.destroy(new Error('TLS timed out')))
      upstream.once('error', reject)
      upstream.once('secureConnect', () => {
        upstream.off('error', reject)
        upstream.setTimeout(0)
        resolve(upstream)
      })
    })
  }

  async function forward(req, res, host, upgrade) {
    const fail = (err) => {
      if (res.headersSent) return res.destroy()
      if (!err.status) log(`${host}: ${err.code ?? 'failed'}`)
      res.writeHead(err.status ?? 502, err.reason ?? 'Unreachable', { 'content-type': 'text/plain', connection: 'close' })
      res.end(`egress: ${err.status ? err.message : `could not reach ${host} (${err.code ?? 'failed'})`}\n`)
    }
    try {
      const out = swapped(req, host)
      const read = await fillBody(req, host, out)
      const { headers, undo } = out
      if (upgrade) headers.push(['Connection', 'Upgrade'], ['Upgrade', 'websocket'])
      // Or Node would announce a body, chunked, where there is none.
      else if (!['GET', 'HEAD'].includes(req.method) && !headers.some(([name]) => /^(content-length|transfer-encoding)$/i.test(name))) headers.push(['Content-Length', '0'])

      const socket = await secure(host)
      if (res.destroyed) return socket.destroy()
      const upstream = http.request({ createConnection: () => socket, method: req.method, path: out.url, headers: headers.flat() })
      upstream.on('error', fail)
      res.on('close', () => upstream.destroy())
      upstream.on('response', (answer) => {
        const scrub = undo.length > 0 && !/[^,\s]/.test(String(answer.headers['content-encoding'] ?? '').replace(/identity/gi, ''))
        if (undo.length && !scrub) log(`${host} answered compressed: not searched`)
        const dropped = new Set([...HOP, 'transfer-encoding'])
        if (scrub && req.method !== 'HEAD' && undo.some(([a, b]) => a.length !== b.length)) dropped.add('content-length')
        // Throws on a header Node reads but will not write.
        try { res.writeHead(answer.statusCode, answer.statusMessage, answered(answer, undo, dropped)) } catch (err) { return fail(err) }
        // Now, not with the first bytes of the body: a stream may take a while.
        res.flushHeaders()
        pipeline(scrub ? [answer, scrubber(undo), res] : [answer, res], () => {})
      })
      if (upgrade) {
        upstream.on('upgrade', (answer, far, early) => {
          const { client, head } = upgrade
          res.detachSocket(client)
          const lines = answered(answer, undo, new Set()).map((v, i) => (i % 2 ? `${v}\r\n` : `${v}: `)).join('')
          client.write(`HTTP/1.1 101 Switching Protocols\r\n${lines}\r\n`, 'latin1')
          client.write(early)
          far.write(head)
          join(client, far)
        })
      }
      for (const chunk of read) upstream.write(chunk)
      if (upgrade) upstream.end()
      else req.pipe(upstream)
    } catch (err) {
      fail(err)
    }
  }

  function serve(host, pem) {
    const server = https.createServer({
      key: pem, cert: pem, minVersion: 'TLSv1.2', ALPNProtocols: ['http/1.1'],
      requestTimeout: 0, // a long upload is not a stuck one
      keepAliveTimeout: 120_000, // longer than clients keep theirs: they would send on a closing one
      shouldUpgradeCallback: (req) => String(req.headers.upgrade).toLowerCase() === 'websocket',
    }, (req, res) => forward(req, res, host))
    server.on('upgrade', (req, client, head) => {
      client.on('error', () => client.destroy())
      const res = new http.ServerResponse(req)
      res.shouldKeepAlive = false
      res.assignSocket(client)
      res.on('finish', () => client.end())
      forward(req, res, host, { client, head })
    })
    server.on('clientError', (_err, socket) => socket.destroy())
    server.on('tlsClientError', (err) => {
      if (/unknown_ca|bad_certificate|certificate_unknown/i.test(err.code ?? '')) log(`a program did not accept our certificate for ${host}`)
    })
    return server
  }

  // One TLS server per host, made when first needed; it listens on nothing.
  const servers = new Map()

  return {
    /** Whether a CONNECT to host:port is opened here rather than tunnelled. */
    takes: (host, port) => !!ca && Number(port) === 443 && secrets().some((s) => s.hosts.includes(plain(host))),

    /** What to hand a client's connection to, once it was told it is established. */
    async server(name) {
      const host = plain(name)
      let entry = servers.get(host)
      if (!entry || entry.made < Date.now() - 30 * DAY) {
        if (servers.size >= MAX_SERVERS) servers.delete(servers.keys().next().value)
        entry = { made: Date.now(), server: leaf(host).then((pem) => serve(host, pem)) }
        servers.set(host, entry)
        entry.server.catch(() => servers.delete(host))
      }
      try {
        const server = await entry.server
        return (client) => server.emit('connection', client)
      } catch { // its message holds the command line
        log(`could not make a certificate for ${host}`)
        throw new Error('no certificate')
      }
    },

    /** Unencrypted HTTP never gets a value. Said, or the agent gets a puzzling 401. */
    checkPlain(req) {
      const text = [req.url, ...req.rawHeaders]
      for (const secret of secrets()) {
        if (text.some((v) => v.includes(secret.placeholder)) || fill('authorization', req.headers.authorization ?? '', secret)) {
          refuse(secret, 'an http:// address', 'was sent unencrypted')
        }
      }
    },
  }
}
