import http from 'node:http'
import https from 'node:https'
import type { Socket } from 'node:net'
import type { Duplex } from 'node:stream'
import { ACCOUNT_COOKIE } from './accounts.ts'

// Per-connection headers, not forwarded. Transfer-Encoding is absent on
// purpose: Node has already de-chunked what we read and, seeing the header,
// re-chunks what we write.
// x-internal-secret: the agent's, for its own backend, which it calls directly. From
// outside it is never legitimate, and a stolen one must open nothing.
const HOP = new Set(['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'proxy-connection', 'te', 'trailer', 'upgrade', 'expect', 'x-internal-secret'])
const OURS = new RegExp(`^\\s*${ACCOUNT_COOKIE}\\s*=`, 'i')

export const STARTING = { error: 'Jarvis is starting, try again in a moment' }

export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {}
  for (const part of (header ?? '').split(';')) {
    const eq = part.indexOf('=')
    const name = part.slice(0, eq).trim()
    // First one wins, as in the backend's own reader.
    if (eq > 0 && !(name in out)) out[name] = part.slice(eq + 1).trim()
  }
  return out
}

/**
 * The client's headers as the backend should see them. Host, X-Forwarded-For
 * and X-Forwarded-Proto go through untouched: the backend trusts exactly one
 * proxy hop (the one in front of us), and adding ours would make it take that
 * proxy's address for the client's.
 */
function upstreamHeaders(req: http.IncomingMessage): http.OutgoingHttpHeaders {
  const named = String(req.headers.connection ?? '').toLowerCase().split(',').map((s) => s.trim())
  const headers: http.OutgoingHttpHeaders = {}
  for (const [name, value] of Object.entries(req.headers)) {
    if (!HOP.has(name) && !named.includes(name)) headers[name] = value
  }
  // The account cookie is ours alone; the backend has no use for it.
  if (req.headers.cookie) {
    const kept = req.headers.cookie.split(';').map((c) => c.trim()).filter((c) => c && !OURS.test(c))
    if (kept.length) headers.cookie = kept.join('; ')
    else delete headers.cookie
  }
  return headers
}

function upstreamRequest(target: string, req: http.IncomingMessage, headers: http.OutgoingHttpHeaders): http.ClientRequest {
  const to = new URL(target)
  const lib = to.protocol === 'https:' ? https : http
  // No timeout is set anywhere: an SSE stream may stay silent for minutes.
  // A write gets a connection of its own: on a reused one that the backend has
  // just closed, there is no telling whether the write arrived.
  const agent = req.method === 'GET' || req.method === 'HEAD' ? undefined : false
  return lib.request({ agent, protocol: to.protocol, hostname: to.hostname, port: to.port, method: req.method, path: req.url, headers })
}

/** Method and path, without what is secret in them: a query's ?token=, a webhook's id. */
export const loggable = (req: http.IncomingMessage) =>
  `${req.method} ${(req.url ?? '').split('?')[0].replace(/(\/hooks\/)[^/]+/i, '$1<id>')}`

const logError = (what: string, req: http.IncomingMessage, err: Error) =>
  console.error(`[router] ${what}: ${loggable(req)}: ${(err as NodeJS.ErrnoException).code ?? err.message}`)

export interface ProxyOptions {
  /** A body already read off the request, sent in its place. */
  body?: Buffer
  /** Called with the upstream status; may return a Set-Cookie to add. */
  onStatus?: (status: number) => string | undefined
  /** Called instead of relaying a 404. */
  onNotFound?: () => void
  /**
   * Called when the backend could not be reached. `unsent`: it cannot have
   * acted on the request, which may be sent again. Returns whether it was
   * taken care of; if not, the client gets a 502.
   */
  onUnreachable?: (unsent: boolean) => boolean
}

export function proxy(req: http.IncomingMessage, res: http.ServerResponse, target: string, opts: ProxyOptions = {}): void {
  if (res.destroyed) return // the client left while we were finding the backend
  const headers = upstreamHeaders(req)
  if (opts.body) {
    delete headers['transfer-encoding']
    headers['content-length'] = opts.body.length
  }
  const up = upstreamRequest(target, req, headers)
  let connected = false
  // Repeating a read does no harm, even if the backend got it and died.
  const harmless = (req.method === 'GET' || req.method === 'HEAD') && !req.headers['content-length'] && !req.headers['transfer-encoding']

  up.on('response', (from) => {
    from.on('error', () => {})
    if (from.statusCode === 404 && opts.onNotFound) {
      from.resume()
      return opts.onNotFound()
    }
    const out: http.OutgoingHttpHeaders = {}
    for (const [name, value] of Object.entries(from.headers)) {
      if (!HOP.has(name) && name !== 'transfer-encoding') out[name] = value
    }
    // A backend must not be able to move a browser to another account.
    const cookies = (from.headers['set-cookie'] ?? []).filter((c) => !OURS.test(c))
    const extra = opts.onStatus?.(from.statusCode ?? 502)
    if (extra) cookies.push(extra)
    if (cookies.length) out['set-cookie'] = cookies
    else delete out['set-cookie']

    res.writeHead(from.statusCode ?? 502, out)
    // Headers out now, so an event stream opens before its first event.
    res.flushHeaders()
    from.pipe(res)
    // The backend died mid-body: cut the client off rather than end cleanly on a truncated answer.
    from.on('close', () => { if (!from.complete) res.destroy() })
  })

  up.on('error', (err) => {
    if (res.destroyed) return // the client left and we hung up ourselves, below
    logError('upstream', req, err)
    if (res.headersSent) return void res.destroy()
    if (opts.onUnreachable?.(!connected || harmless)) return
    // Close: part of the request body may still be on its way, with nowhere to go.
    res.writeHead(502, { 'content-type': 'application/json', connection: 'close' }).end(JSON.stringify(STARTING))
  })

  // Client gone before the answer was complete: stop the backend's work too.
  res.on('close', () => { if (!res.writableEnded) up.destroy() })

  // Not before there is a connection: until then the body is still ours, and
  // the request can go elsewhere.
  up.on('socket', (socket) => {
    const start = () => {
      connected = true
      if (opts.body) up.end(opts.body)
      else req.pipe(up)
    }
    if (socket.connecting) socket.once('connect', start)
    else start()
  })
}

// One direction of a spliced pair. A WebSocket has no use for a half-open
// connection, and server sockets stay half-open unless ended: when one side
// is done, close it, then flush and close the other.
function splice(from: Socket, to: Socket): void {
  from.pipe(to)
  from.on('end', () => from.end())
  from.on('error', () => to.destroy())
  from.on('close', () => to.destroySoon())
}

/** WebSocket (or any) upgrade: replay the handshake upstream, then splice the two sockets. */
export function proxyUpgrade(req: http.IncomingMessage, socket: Duplex, head: Buffer, target: string, onUnreachable: (unsent: boolean) => boolean): void {
  if (socket.destroyed) return
  const up = upstreamRequest(target, req, { ...upstreamHeaders(req), connection: 'Upgrade', upgrade: req.headers.upgrade })
  const headLines = (from: http.IncomingMessage, skip: (name: string) => boolean) => {
    let lines = `HTTP/1.1 ${from.statusCode} ${from.statusMessage}\r\n`
    for (let i = 0; i < from.rawHeaders.length; i += 2) {
      const name = from.rawHeaders[i]
      const value = from.rawHeaders[i + 1]
      if (skip(name.toLowerCase()) || (name.toLowerCase() === 'set-cookie' && OURS.test(value))) continue
      lines += `${name}: ${value}\r\n`
    }
    return lines
  }

  up.on('upgrade', (from, upSocket, upHead) => {
    socket.write(headLines(from, () => false) + '\r\n')
    if (upHead.length) socket.write(upHead)
    if (head.length) upSocket.write(head)
    splice(socket as Socket, upSocket)
    splice(upSocket, socket as Socket)
  })
  // Refused (401, 404…): relay the answer and close.
  up.on('response', (from) => {
    socket.write(headLines(from, (n) => HOP.has(n) || n === 'transfer-encoding') + 'Connection: close\r\n\r\n')
    from.pipe(socket)
  })
  up.on('error', (err) => {
    if (socket.destroyed) return
    logError('upstream upgrade', req, err)
    if (onUnreachable(true)) return // a handshake is a GET without a body
    socket.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
  })
  socket.on('error', () => up.destroy())
  socket.on('close', () => up.destroy())
  up.end()
}
