// Holds an account's model keys, so that the engine, where the agent has a
// shell, does not. The engine sends its model calls here with a placeholder;
// this puts the real credential on them and passes them on:
//
//   /claude/v1/…     https://api.anthropic.com/v1/…, the Claude OAuth token
//   /provider/v1/…   the stored provider's base URL + /v1/…, its key
//
// The upstream comes from the credentials file or from this one, never from the
// request, and always over HTTPS. Only the paths a model call needs are passed
// on: with the token attached, the rest of an API is a way to get at the account.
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

/** Where a route goes and with what key, from the credentials file. */
function upstream(route) {
  let stored = {}
  try { stored = JSON.parse(fs.readFileSync(CREDENTIALS, 'utf8')) } catch { /* nothing connected yet */ }
  const [base, key] = route === 'claude'
    ? ['https://api.anthropic.com', stored.claudeOauthToken]
    : [stored.providerBaseUrl, stored.providerAuthToken]
  if (!base || !key) throw new Refused(401, 'authentication_error', `No ${route} key is connected`)
  const url = URL.canParse(base) ? new URL(base) : null
  if (url?.protocol !== 'https:') throw new Refused(502, 'api_error', 'The provider URL is not https')
  return { url, key }
}

function target(req) {
  // The URL parser resolves dot segments, encoded ones included.
  const asked = URL.canParse(req.url, 'http://gateway') ? new URL(req.url, 'http://gateway') : null
  const [, route, path] = /^\/(claude|provider)(\/.*)$/.exec(asked?.pathname ?? '') ?? []
  if (!route || !PATHS.test(path)) throw new Refused(404, 'not_found_error', 'Not a path this gateway serves')
  const { url, key } = upstream(route)
  return {
    hostname: url.hostname,
    port: url.port || 443,
    path: url.pathname.replace(/\/+$/, '') + path + asked.search,
    headers: { ...endToEnd(req.headers), host: url.host, authorization: `Bearer ${key}` },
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
