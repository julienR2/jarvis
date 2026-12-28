// Holds an account's model keys, so that the engine, where the agent has a
// shell, does not. The engine sends its model calls here with a placeholder;
// this puts the real credential on them and passes them on:
//
//   /claude-subscription/v1/…   https://api.anthropic.com/v1/…, the Claude token
//   /claude-api-key/v1/…        https://api.anthropic.com/v1/…, the Claude API key
//   /openrouter/v1/…            https://openrouter.ai/api/v1/…, the OpenRouter key
//
// One route per kind of model access (backend/src/model-access.ts). The upstream
// comes from this file, never from the request, and always over HTTPS. Only the paths
// a model call needs are passed on, and OpenRouter's for images and video, which the
// media skill calls: with the key attached, the rest of an API is a way to get at the
// account.
//
// No authentication: whoever is on the account's private network can spend its
// keys, the agent included, but not read them. It has no route out of its own:
// connections go through egress (HTTPS_PROXY, NODE_USE_ENV_PROXY), which refuses
// private addresses and only sees TLS.
import fs from 'node:fs'
import http from 'node:http'
import https from 'node:https'

const PORT = 3129
// Written by the backend (backend/src/secrets.ts). A small file, read on each
// request: a key changed in Settings applies to the next one.
const CREDENTIALS = process.env.GATEWAY_CREDENTIALS || '/run/gateway/credentials.json'

// Where each kind goes, and how its key is sent.
const bearer = (key) => ({ authorization: `Bearer ${key}` })
const ROUTES = {
  'claude-subscription': { base: 'https://api.anthropic.com', auth: bearer },
  'claude-api-key': { base: 'https://api.anthropic.com', auth: (key) => ({ 'x-api-key': key }) },
  openrouter: {
    base: 'https://openrouter.ai/api',
    auth: bearer,
    // Make an image; start a video, ask how it is going, download it (agent/skills/media).
    media: /^(POST \/v1\/(images|videos)|GET \/v1\/videos\/[\w.:~-]+(\/content)?)$/,
  },
}
const PATHS = /^\/v1\/(messages|messages\/count_tokens|models(\/[\w.:~/-]+)?)$/
// Those that concern one connection, and every credential the client sent.
const DROPPED = [
  'connection', 'keep-alive', 'proxy-connection', 'proxy-authorization', 'upgrade', 'te',
  'host', 'authorization', 'x-api-key', 'cookie',
]

class Refused extends Error {
  constructor(status, type, message) {
    super(message)
    Object.assign(this, { status, type })
  }
}

/** The key of a kind, from the credentials file. */
function connectedKey(kind) {
  let stored = {}
  try { stored = JSON.parse(fs.readFileSync(CREDENTIALS, 'utf8')) } catch { /* nothing connected yet */ }
  const key = stored[kind]?.key
  if (!key) throw new Refused(401, 'authentication_error', `No ${kind} key is connected`)
  return key
}

function target(req) {
  // The URL parser resolves dot segments, encoded ones included.
  const asked = URL.canParse(req.url, 'http://gateway') ? new URL(req.url, 'http://gateway') : null
  const [, kind, path] = /^\/([a-z-]+)(\/.*)$/.exec(asked?.pathname ?? '') ?? []
  const route = Object.hasOwn(ROUTES, kind) ? ROUTES[kind] : null
  if (!route || !(PATHS.test(path) || route.media?.test(`${req.method} ${path}`))) throw new Refused(404, 'not_found_error', 'Not a path this gateway serves')
  const url = new URL(route.base + path)
  return {
    hostname: url.hostname,
    port: 443,
    path: url.pathname + asked.search,
    headers: { ...endToEnd(req.headers), host: url.host, ...route.auth(connectedKey(kind)) },
  }
}

function endToEnd(headers) {
  const kept = { ...headers }
  for (const name of (headers.connection ?? '').split(',')) delete kept[name.trim().toLowerCase()]
  for (const name of DROPPED) delete kept[name]
  return kept
}

const server = http.createServer((req, res) => {
  const fail = (err) => {
    if (res.headersSent) return res.destroy()
    const { status = 502, type = 'api_error' } = err
    if (status === 502) console.error(`gateway: ${err.message}`)
    // Anthropic's error shape, which the CLI knows how to show.
    res.writeHead(status, { 'content-type': 'application/json', connection: 'close' })
    res.end(JSON.stringify({ type: 'error', error: { type, message: `gateway: ${err.message}` } }))
  }
  try {
    const out = https.request({ ...target(req), method: req.method })
    out.on('response', (answer) => {
      answer.on('error', () => res.destroy())
      const headers = { ...answer.headers }
      for (const name of ['connection', 'keep-alive', 'upgrade']) delete headers[name]
      try { res.writeHead(answer.statusCode, headers) } catch (err) { return fail(err) }
      // Now, not with the first bytes of the body: a stream may take a while.
      res.flushHeaders()
      answer.pipe(res)
    })
    out.on('error', fail)
    // A turn stopped by the person stops upstream too.
    res.on('close', () => out.destroy())
    req.pipe(out)
  } catch (err) {
    fail(err)
  }
})

server.on('clientError', (_err, socket) => socket.destroy())
// A long upload is not a stuck one.
server.requestTimeout = 0
server.listen(Number(process.env.PORT ?? PORT), function () {
  console.log(`gateway: listening on ${this.address().port}`)
})
process.on('SIGTERM', () => process.exit(0))
