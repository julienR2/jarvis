import http from 'node:http'
import type { Duplex } from 'node:stream'
import { ACCOUNT_COOKIE, DEFAULT_ID, newAccountId, openRegistry, type Account } from './accounts.ts'
import { socketLauncher, staticLauncher, type Launcher, type PoolEntry } from './launcher.ts'
import { kindOf, openOwners } from './owners.ts'
import { loggable, parseCookies, proxy, proxyUpgrade, STARTING, type ProxyOptions } from './proxy.ts'

export interface Config {
  dataDir: string
  defaultBackend: string
  signupOpen: boolean
  /** Lowercased emails of the default install: never available to sign-up. */
  defaultEmails: string[]
  pool: PoolEntry[]
  /** Where accounts/launcher.mjs listens. Unset: accounts come from `pool`. */
  launcherSocket?: string
  /** Where the launcher's accounts answer, if not at the usual place (tests). */
  accountUrl?: (id: string) => string
  /** How many accounts sign-up may create, the default install not counted. */
  maxAccounts: number
}

const MAX_BODY = 16 * 1024
/** The backend's own limit on a webhook's body (`bodyLimit` in its index.ts). */
const MAX_HOOK_BODY = 1024 * 1024
const HOOK = /^\/api\/hooks\/([0-9a-f]{8}-[0-9a-f-]{27})\/(?:trigger|cancel)$/i
const SIGNUPS_PER_HOUR = 5
const HOUR = 60 * 60 * 1000
const JWT_SHAPE = /^[\w-]+\.[\w-]+\.[\w-]+$/
const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

type Reply = { status: number; body: unknown; cookie?: string }

function send(res: http.ServerResponse, status: number, body: unknown, headers: http.OutgoingHttpHeaders = {}): void {
  res.writeHead(status, { 'content-type': 'application/json', ...headers }).end(JSON.stringify(body))
}

/** The whole body, or undefined (and a 413 already sent) if it is over the limit. */
function readBody(req: http.IncomingMessage, res: http.ServerResponse, max = MAX_BODY): Promise<Buffer | undefined> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    req.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size <= max) return void chunks.push(chunk)
      // Stop reading and close: the rest of the body is not worth receiving.
      req.removeAllListeners('data').pause()
      send(res, 413, { error: 'Request too large' }, { connection: 'close' })
      resolve(undefined)
    })
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

function parseJson(body: Buffer): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(body.toString('utf8'))
    return value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

/**
 * The request's path and query, or what to answer instead.
 *
 * The path is judged as the backend's router will see it: the raw text,
 * percent-decoded once (/%69nternal is /internal there) and NOT normalised —
 * resolving dot segments here would let /internal/../x through as "/x".
 */
function locate(req: http.IncomingMessage): { path: string; query: URLSearchParams } | 400 | 404 {
  const raw = req.url ?? ''
  const mark = raw.indexOf('?')
  let path: string
  try {
    path = decodeURIComponent(mark < 0 ? raw : raw.slice(0, mark))
  } catch {
    return 400
  }
  if (!path.startsWith('/')) return 400
  // The backends' private API (engine → backend), never reachable from outside.
  // Anything but a name character ends the segment: Fastify 4 also splits on ';'.
  if (/^\/+internal(?![\w-])/i.test(path)) return 404
  return { path, query: new URLSearchParams(mark < 0 ? '' : raw.slice(mark + 1)) }
}

export function createRouter(cfg: Config): http.Server {
  const registry = openRegistry(cfg.dataDir)
  const launcher: Launcher = cfg.launcherSocket
    ? socketLauncher(cfg.launcherSocket, cfg.defaultBackend, cfg.accountUrl)
    : staticLauncher(cfg.pool, registry, cfg.defaultBackend)
  const DEFAULT: Account = { id: DEFAULT_ID, email: '', backend: DEFAULT_ID }
  const owners = openOwners(cfg.dataDir)
  const others = () => registry.all().filter((a) => a.id !== DEFAULT_ID)

  const accountCookie = (id: string, req: http.IncomingMessage) => {
    const https = String(req.headers['x-forwarded-proto'] ?? '').split(',')[0].trim() === 'https'
    return `${ACCOUNT_COOKIE}=${registry.sign(id)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${400 * 24 * 60 * 60}${https ? '; Secure' : ''}`
  }

  /**
   * Which account a request is for. A JWT's email is read WITHOUT checking its
   * signature: we don't have the backends' keys and don't need them, because
   * the backend we pick verifies the token itself. A forged email only gets a
   * request delivered to a backend that will reject it.
   *
   * An API key or an app token names nobody: owners.ts finds out whose it is.
   * A status instead of an account: it is nobody's.
   */
  async function pick(req: http.IncomingMessage, { path, query }: { path: string; query: URLSearchParams }): Promise<Account | 401 | 404> {
    const cookies = parseCookies(req.headers.cookie)
    const auth = req.headers.authorization
    const bearer = auth?.startsWith('Bearer ') ? auth.slice(7) : undefined
    const inUrl = query.get('token')
    // The places, and the order, the backend looks for a credential:
    // request-auth.ts, and for apps extractToken in routes/apps.ts (which never
    // reads jarvis_session: last here, it only picks who refuses).
    const credentials = path.startsWith('/api/apps/')
      ? [inUrl, bearer, cookies.jarvis_app, cookies.jarvis_session]
      : [bearer, inUrl, cookies.jarvis_session, cookies.jarvis_app]
    const signed = registry.verify(cookies[ACCOUNT_COOKIE])
    const byCookie = (signed && registry.byId(signed)) || DEFAULT
    for (const credential of credentials) {
      if (!credential) continue
      const kind = kindOf(credential)
      if (kind) {
        if (!others().length) return DEFAULT
        const owner = await owners.find(kind, credential, [DEFAULT, ...others()], launcher.addressOf, req.headers['x-forwarded-for'] as string | undefined)
        if (typeof owner === 'object') return registry.byId(owner.id) ?? DEFAULT
        // A cookie also rides on requests that need no credential: let those through.
        if (owner === 'nobody' && (credential === bearer || credential === inUrl)) return kind === 'key' ? 401 : 404
        return byCookie
      }
      if (!JWT_SHAPE.test(credential)) continue
      const { email } = parseJson(Buffer.from(credential.split('.')[1], 'base64url'))
      return (typeof email === 'string' && registry.byEmail(email)) || DEFAULT
    }
    return byCookie
  }

  async function targetOf(account: Account): Promise<string | undefined> {
    try {
      return await launcher.urlFor(account)
    } catch (err) {
      console.error(`[router] no backend for account ${account.id}: ${(err as Error).message}`)
      return undefined
    }
  }

  /**
   * Runs `attempt` on the account's backend. If that fails on an account only
   * taken to be up, it may have been stopped since: once more, after asking the
   * launcher to start it (which waits no longer than any first request does).
   */
  async function reach(account: Account, attempt: (target: string, failed: (unsent: boolean) => boolean) => void, giveUp: () => void, again = true): Promise<void> {
    const known = launcher.knownUp?.(account)
    const target = await targetOf(account)
    if (!target) return giveUp()
    attempt(target, (unsent) => {
      launcher.unreachable?.(account, known)
      if (!known || !unsent || !again) return false
      void reach(account, attempt, giveUp, false)
      return true
    })
  }

  const forward = (req: http.IncomingMessage, res: http.ServerResponse, account: Account, opts?: ProxyOptions): Promise<void> =>
    reach(account, (target, onUnreachable) => proxy(req, res, target, { ...opts, onUnreachable }), () => send(res, 502, STARTING))

  /**
   * A webhook call: the id in the path is the credential, and no harmless
   * request tells whose it is. So the call itself goes from backend to backend
   * until one does not answer 404. The backend says 404 only for an id it does
   * not have (or has disabled), before doing anything (routes/webhooks.ts), so
   * the call takes effect once at most. Nothing else is ever sent there.
   */
  async function hook(req: http.IncomingMessage, res: http.ServerResponse, id: string): Promise<void> {
    const owner = owners.recall(id)
    if (typeof owner === 'object') return forward(req, res, registry.byId(owner.id) ?? DEFAULT)
    // Known to be nobody's: still the default's to refuse, it may have just been enabled there.
    const done = owner || !others().length ? undefined : owners.startSearch()
    if (!done) return forward(req, res, DEFAULT)
    res.once('close', done)

    const body = await readBody(req, res, MAX_HOOK_BODY)
    if (!body) return
    const candidates = [DEFAULT, ...others()]
    let defaultDown = false
    let unsure = false
    const ask = (i: number): void => {
      const account = candidates[i]
      if (!account) {
        owners.remember(id, unsure ? 'unsure' : 'nobody')
        return defaultDown ? send(res, 502, STARTING) : send(res, 404, { error: 'Not found' })
      }
      proxy(req, res, launcher.addressOf(account), {
        body,
        onStatus(status) {
          if (status >= 200 && status < 300) owners.remember(id, account)
          return undefined
        },
        onNotFound: () => ask(i + 1),
        onUnreachable(unsent) {
          if (!unsent) return false // it may have fired there: a 502, not a second try
          unsure = true
          defaultDown ||= account === DEFAULT
          ask(i + 1)
          return true
        },
      })
    }
    ask(0)
  }

  async function login(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const body = await readBody(req, res)
    if (!body) return
    const raw = parseJson(body).email
    const email = typeof raw === 'string' ? raw.toLowerCase() : ''
    const account = registry.byEmail(email) ?? DEFAULT
    await forward(req, res, account, {
      body,
      onStatus(status) {
        if (status < 200 || status > 299) return undefined
        // The default install just vouched for this email: keep it out of sign-up for good.
        if (account === DEFAULT && email && !registry.byEmail(email)) {
          try {
            registry.add({ id: DEFAULT_ID, email, backend: DEFAULT_ID })
          } catch (err) {
            console.error(`[router] login: could not record a default email: ${(err as Error).message}`)
          }
        }
        return accountCookie(account.id, req)
      },
    })
  }

  // One sign-up at a time, so two cannot take the same pool entry or email.
  let queue: Promise<unknown> = Promise.resolve()
  const attempts = new Map<string, number[]>()

  function tooMany(ip: string): boolean {
    const since = Date.now() - HOUR
    for (const [key, times] of attempts) {
      const recent = times.filter((t) => t > since)
      if (recent.length) attempts.set(key, recent)
      else attempts.delete(key)
    }
    const mine = attempts.get(ip) ?? []
    if (mine.length >= SIGNUPS_PER_HOUR) return true
    attempts.set(ip, [...mine, Date.now()])
    return false
  }

  async function createAccount(email: string, password: string, req: http.IncomingMessage): Promise<Reply> {
    // Same answer for both, so it says as little as a refusal can.
    if (registry.byEmail(email) || cfg.defaultEmails.includes(email)) {
      return { status: 409, body: { error: 'This email cannot be used to sign up' } }
    }
    const id = newAccountId()
    let spare: { url: string; setupCode: string }
    try {
      if (registry.all().filter((a) => a.id !== DEFAULT_ID).length >= cfg.maxAccounts) throw new Error('all accounts are taken')
      spare = await launcher.provision(id)
    } catch (err) {
      console.error(`[router] sign-up: ${(err as Error).message}`)
      return { status: 503, body: { error: 'No room for a new account right now, try again later' } }
    }
    const failed: Reply = { status: 502, body: { error: 'Could not create the account, try again in a moment' } }
    try {
      const res = await fetch(`${spare.url}/api/auth/setup`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email, password, setupCode: spare.setupCode }),
        signal: AbortSignal.timeout(30_000),
      })
      const { token } = parseJson(Buffer.from(await res.arrayBuffer()))
      if (!res.ok || typeof token !== 'string') {
        console.error(`[router] sign-up: setup on ${spare.url} answered ${res.status}`)
        await launcher.discard?.(id)
        return failed
      }
      // Only now: an account is recorded once its backend really belongs to it.
      registry.add({ id, email, backend: spare.url })
      return { status: 200, body: { token }, cookie: accountCookie(id, req) }
    } catch (err) {
      console.error(`[router] sign-up: setup on ${spare.url} failed: ${(err as Error).message}`)
      await launcher.discard?.(id)
      return failed
    }
  }

  async function signup(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (!cfg.signupOpen) return send(res, 404, { error: 'Not found' })
    const body = await readBody(req, res)
    if (!body) return
    const input = parseJson(body)
    const email = typeof input.email === 'string' ? input.email.trim().toLowerCase() : ''
    const password = typeof input.password === 'string' ? input.password : ''
    if (!EMAIL_SHAPE.test(email) || email.length > 254) return send(res, 400, { error: 'A valid email is required' })
    if (password.length < 8) return send(res, 400, { error: 'Password must be at least 8 characters' })

    // The client as the backend sees it: the last X-Forwarded-For entry is the
    // one our single trusted proxy wrote. Without a proxy, the peer itself.
    const forwarded = String(req.headers['x-forwarded-for'] ?? '').split(',').pop()!.trim()
    if (tooMany(forwarded || req.socket.remoteAddress || '')) {
      return send(res, 429, { error: 'Too many sign-ups from here, try again later' })
    }

    const turn = queue.then(() => createAccount(email, password, req))
    queue = turn.catch(() => {})
    const reply = await turn
    send(res, reply.status, reply.body, reply.cookie ? { 'set-cookie': reply.cookie } : {})
  }

  async function handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const at = locate(req)
    if (typeof at === 'number') return send(res, at, { error: at === 404 ? 'Not found' : 'Bad request' })
    if (req.method === 'GET' && at.path === '/health') return send(res, 200, { ok: true })
    if (req.method === 'GET' && at.path === '/api/auth/signup-status') return send(res, 200, { open: cfg.signupOpen })
    if (req.method === 'POST' && at.path === '/api/auth/signup') return signup(req, res)
    if (req.method === 'POST' && at.path === '/api/auth/login') return login(req, res)
    const called = req.method === 'POST' && HOOK.exec(at.path)
    if (called) return hook(req, res, called[1])
    const account = await pick(req, at)
    if (typeof account === 'number') return send(res, account, { error: account === 401 ? 'Unauthorized' : 'Not found' })
    return forward(req, res, account)
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((err: Error) => {
      console.error(`[router] ${loggable(req)}: ${err.message}`)
      if (res.headersSent) res.destroy()
      else send(res, 500, { error: 'Internal error' })
    })
  })
  // Uploads and streams may take as long as they take; the proxy in front bounds them.
  server.requestTimeout = 0

  server.on('upgrade', (req: http.IncomingMessage, socket: Duplex, head: Buffer) => {
    const refuse = (status: number) => socket.end(`HTTP/1.1 ${status} ${http.STATUS_CODES[status]}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`)
    const at = locate(req)
    if (typeof at === 'number') return void refuse(at)
    // Nobody else listens yet, and an unheard 'error' would end the process.
    socket.on('error', () => {})
    pick(req, at).then((account) => typeof account === 'number'
      ? void refuse(account)
      : reach(account, (target, failed) => proxyUpgrade(req, socket, head, target, failed), () => refuse(502)))
  })

  return server
}
