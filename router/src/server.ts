import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import http from 'node:http'
import type { Duplex } from 'node:stream'
import { ACCOUNT_COOKIE, DEFAULT_ID, newAccountId, openRegistry, type Account } from './accounts.ts'
import { accountRoutes, adminCheck, claimForDefault } from './admin.ts'
import { bearerOf, claimedEmail, JWT_SHAPE, notFound, parseJson, protoOf, readBody, send } from './http.ts'
import { openInvites } from './invites.ts'
import { socketLauncher, staticLauncher, type Launcher, type PoolEntry } from './launcher.ts'
import { MANIFEST } from './manifest.ts'
import { kindOf, openOwners } from './owners.ts'
import { loggable, parseCookies, proxy, proxyUpgrade, STARTING, type ProxyOptions } from './proxy.ts'

export interface Config {
  dataDir: string
  /** The original install's backend. Unset: there are only accounts. */
  defaultBackend?: string
  /** Anyone may sign up. Closed: only with an invitation. */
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
  /** Generated apps are served on `<account id>.<this>`. Unset: with the interface. */
  appsDomain?: string
  /** The default account's label there, which has no id fit for it. */
  defaultAppsLabel?: string
}

/** The backend's own limit on a webhook's body (`bodyLimit` in its index.ts). */
const MAX_HOOK_BODY = 1024 * 1024
const HOOK = /^\/api\/hooks\/([0-9a-f]{8}-[0-9a-f-]{27})\/(?:trigger|cancel)$/i
const SIGNUPS_PER_HOUR = 5
const HOUR = 60 * 60 * 1000
/** Logins the router refuses itself, and guesses at its setup code: the backend's own limit on both. */
const REFUSALS = 10
const REFUSALS_PER = 5 * 60 * 1000
/** What the router answers itself. Ends like /internal below, for the same reason. */
const OWN_ROUTES = /^\/api\/(?:accounts|auth\/(?:login|signup(?:-status)?))(?![\w-])/i
const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

const TOO_MANY = { error: 'Too many attempts, try again later' }

type Reply = { status: number; body: unknown; cookie?: string }
const NOT_SET_UP: Reply = { status: 403, body: { error: 'This install is not set up yet' } }
const SET_UP: Reply = { status: 403, body: { error: 'Setup already complete' } }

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

/** The client as the backend sees it: the last X-Forwarded-For entry is the one our single trusted proxy wrote. Without a proxy, the peer itself. */
const clientOf = (req: http.IncomingMessage) =>
  String(req.headers['x-forwarded-for'] ?? '').split(',').pop()!.trim() || req.socket.remoteAddress || ''

/** Counts what each client does; true once one goes over `max` in `per` ms. */
function limiter(max: number, per: number): (client: string) => boolean {
  const attempts = new Map<string, number[]>()
  return (client) => {
    const since = Date.now() - per
    for (const [key, times] of attempts) {
      const recent = times.filter((t) => t > since)
      if (recent.length) attempts.set(key, recent)
      else attempts.delete(key)
    }
    const mine = attempts.get(client) ?? []
    if (mine.length >= max) return true
    attempts.set(client, [...mine, Date.now()])
    return false
  }
}

export function createRouter(cfg: Config): http.Server {
  const registry = openRegistry(cfg.dataDir)
  const launcher: Launcher = cfg.launcherSocket
    ? socketLauncher(cfg.launcherSocket, cfg.defaultBackend ?? '', cfg.accountUrl)
    : staticLauncher(cfg.pool, registry, cfg.defaultBackend ?? '')
  /** The account a request falls back to, if there is one. Its own user is an admin. */
  const DEFAULT: Account | undefined = cfg.defaultBackend === undefined ? undefined : { id: DEFAULT_ID, email: '', backend: DEFAULT_ID, admin: true }
  /** The registry also lists the emails that log in to the default. */
  const orDefault = (found: Account | undefined) => (found && found.id !== DEFAULT_ID ? found : DEFAULT)
  const owners = openOwners(cfg.dataDir)
  const invites = openInvites(cfg.dataDir)
  const adminOf = adminCheck(registry, (email) => orDefault(registry.byEmail(email)), targetOf)
  const defaultLabel = cfg.defaultAppsLabel ?? 'home'
  const others = () => registry.all().filter((a) => a.id !== DEFAULT_ID)
  const everyone = () => (DEFAULT ? [DEFAULT, ...others()] : others())

  if (!DEFAULT) {
    // What is left of one that was removed: its user signs up, and its keys move, like anyone's.
    if (registry.byId(DEFAULT_ID)) registry.remove(DEFAULT_ID)
    owners.forget(DEFAULT_ID)
  }
  /** Nobody here yet: the first account is created with this code, and is the admin. */
  const firstRun = () => !DEFAULT && !registry.all().length
  const setupCode = randomBytes(6).toString('hex')
  if (firstRun()) console.log(`[setup] First-run setup code: ${setupCode} (enter it in the web UI to create the first account)`)
  else if (!DEFAULT && !registry.all().some((a) => a.admin)) console.warn('[router] no account is an admin: nobody can invite. See make-admin.ts')

  const accountCookie = (id: string, req: http.IncomingMessage) =>
    `${ACCOUNT_COOKIE}=${registry.sign(id)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${400 * 24 * 60 * 60}${protoOf(req) === 'https' ? '; Secure' : ''}`

  /**
   * Which account a request is for. A JWT's email is read WITHOUT checking its
   * signature: we don't have the backends' keys and don't need them, because
   * the backend we pick verifies the token itself. A forged email only gets a
   * request delivered to a backend that will reject it.
   *
   * An API key or an app token names nobody: owners.ts finds out whose it is.
   * A status instead of an account: it is nobody's, or names nobody and there is
   * no default to fall back to.
   */
  async function pick(req: http.IncomingMessage, { path, query }: { path: string; query: URLSearchParams }): Promise<Account | 401 | 404> {
    const cookies = parseCookies(req.headers.cookie)
    const bearer = bearerOf(req)
    const inUrl = query.get('token')
    // The places, and the order, the backend looks for a credential:
    // request-auth.ts, and for apps extractToken in routes/apps.ts (which never
    // reads jarvis_session: last here, it only picks who refuses).
    const credentials = path.startsWith('/api/apps/')
      ? [inUrl, bearer, cookies.jarvis_app, cookies.jarvis_session]
      : [bearer, inUrl, cookies.jarvis_session, cookies.jarvis_app]
    const signed = registry.verify(cookies[ACCOUNT_COOKIE])
    const byCookie = orDefault(signed ? registry.byId(signed) : undefined) ?? 401
    for (const credential of credentials) {
      if (!credential) continue
      const kind = kindOf(credential)
      if (kind) {
        if (DEFAULT && !others().length) return DEFAULT
        const owner = await owners.find(kind, credential, everyone(), launcher.addressOf, req.headers['x-forwarded-for'] as string | undefined)
        if (typeof owner === 'object') return orDefault(registry.byId(owner.id)) ?? 401
        // A cookie also rides on requests that need no credential: let those through.
        if (owner === 'nobody' && (credential === bearer || credential === inUrl)) return kind === 'key' ? 401 : 404
        return byCookie
      }
      if (!JWT_SHAPE.test(credential)) continue
      return orDefault(registry.byEmail(claimedEmail(credential) ?? '')) ?? 401
    }
    return byCookie
  }

  // `-apps.example.org` gives `<label>-apps.example.org`: one level deep, so a
  // wildcard certificate and DNS record for example.org already cover it.
  const appsSuffix = cfg.appsDomain?.startsWith('-') ? cfg.appsDomain : `.${cfg.appsDomain}`

  /**
   * On a hostname for generated apps, whose account it is: the name alone
   * decides, no credential is looked at. Those pages are untrusted code, so all
   * they find there is that account's own API, never the router's routes. 404:
   * not served there. undefined: an ordinary hostname.
   */
  function appsHost(req: http.IncomingMessage, path: string): Account | 404 | undefined {
    if (!cfg.appsDomain) return undefined
    // `name.` is the same host as `name`, spelled in full.
    const host = (req.headers.host ?? '').toLowerCase().replace(/:\d*$/, '').replace(/\.$/, '')
    if (!host.endsWith(appsSuffix)) return undefined
    if (!path.startsWith('/api/') || OWN_ROUTES.test(path)) return 404
    const label = host.slice(0, -appsSuffix.length)
    return (label === defaultLabel ? DEFAULT : others().find((a) => a.id === label)) ?? 404
  }

  async function me(req: http.IncomingMessage, res: http.ServerResponse, account: Account): Promise<void> {
    const label = account.id === DEFAULT_ID ? defaultLabel : account.id
    send(res, 200, {
      id: account.id,
      admin: !!account.admin && !!(await adminOf(req)),
      appsOrigin: cfg.appsDomain ? `${protoOf(req)}://${label}${appsSuffix}` : null,
    }, { 'cache-control': 'no-store' })
  }

  /** Out of the registry first: from then on nothing can start it again. Its data stays. */
  async function remove({ id }: Account): Promise<void> {
    registry.remove(id)
    owners.forget(id)
    await launcher.discard?.(id)
  }

  async function targetOf(account: Account): Promise<string | undefined> {
    // Deleted while the request was on its way: do not start it again.
    if (account.id !== DEFAULT_ID && !registry.byId(account.id)) return undefined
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
    const known = typeof owner === 'object' ? orDefault(registry.byId(owner.id)) : undefined
    if (known) return forward(req, res, known)
    // Known to be nobody's: still the default's to refuse, it may have just been enabled there.
    const done = owner || !others().length ? undefined : owners.startSearch()
    if (!done) return DEFAULT ? forward(req, res, DEFAULT) : notFound(res)
    res.once('close', done)

    const body = await readBody(req, res, MAX_HOOK_BODY)
    if (!body) return
    const candidates = everyone()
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
    const account = orDefault(registry.byEmail(email))
    // Nobody's, so refused here, in the backend's words.
    if (!account) return tooManyRefusals(clientOf(req)) ? send(res, 429, TOO_MANY) : send(res, 401, { error: 'Invalid credentials' })
    await forward(req, res, account, {
      body,
      onStatus(status) {
        if (status < 200 || status > 299) return undefined
        // The default install just vouched for this email: keep it out of sign-up for good.
        if (account === DEFAULT && email) claimForDefault(registry, email)
        return accountCookie(account.id, req)
      },
    })
  }

  // One sign-up at a time, so two cannot take the same pool entry or email.
  let queue: Promise<unknown> = Promise.resolve()
  const tooManySignups = limiter(SIGNUPS_PER_HOUR, HOUR)
  const tooManyRefusals = limiter(REFUSALS, REFUSALS_PER)

  async function createAccount(email: string, password: string, req: http.IncomingMessage, first: boolean): Promise<Reply> {
    // Both looked at in turn: of two people with the code, one is the first.
    if (first !== firstRun()) return first ? SET_UP : NOT_SET_UP
    // Same answer for both, so it says as little as a refusal can.
    if (registry.byEmail(email) || (DEFAULT && cfg.defaultEmails.includes(email))) {
      return { status: 409, body: { error: 'This email cannot be used to sign up' } }
    }
    const id = newAccountId()
    let spare: { url: string; setupCode: string }
    try {
      if (others().length >= cfg.maxAccounts) throw new Error('all accounts are taken')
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
      registry.add({ id, email, backend: spare.url, ...(first ? { admin: true } : {}) })
      return { status: 200, body: { token }, cookie: accountCookie(id, req) }
    } catch (err) {
      console.error(`[router] sign-up: setup on ${spare.url} failed: ${(err as Error).message}`)
      await launcher.discard?.(id)
      return failed
    }
  }

  const sendReply = (res: http.ServerResponse, { status, body, cookie }: Reply) => send(res, status, body, cookie ? { 'set-cookie': cookie } : {})

  async function signup(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const body = await readBody(req, res)
    if (!body) return
    const input = parseJson(body)
    const token = typeof input.invite === 'string' ? input.invite : ''
    const invite = token ? invites.hold(token) : undefined
    try {
      // Open to anyone, a dead link takes nothing away.
      if (!invite && !cfg.signupOpen) return token ? send(res, 403, { error: 'This invitation is no longer valid' }) : notFound(res)
      const reply = await trySignup(req, input)
      if (reply.status === 200) invite?.use()
      sendReply(res, reply)
    } finally {
      invite?.release()
    }
  }

  async function trySignup(req: http.IncomingMessage, input: Record<string, unknown>, first = false): Promise<Reply> {
    const email = typeof input.email === 'string' ? input.email.trim().toLowerCase() : ''
    const password = typeof input.password === 'string' ? input.password : ''
    if (!EMAIL_SHAPE.test(email) || email.length > 254) return { status: 400, body: { error: 'A valid email is required' } }
    if (password.length < 8) return { status: 400, body: { error: 'Password must be at least 8 characters' } }

    if (tooManySignups(clientOf(req))) {
      return { status: 429, body: { error: 'Too many sign-ups from here, try again later' } }
    }

    const turn = queue.then(() => createAccount(email, password, req, first))
    queue = turn.catch(() => {})
    return turn
  }

  /** The first account of an install without a default: whoever reads our log. */
  async function setup(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const body = await readBody(req, res)
    if (!body) return
    if (!firstRun()) return sendReply(res, SET_UP)
    const input = parseJson(body)
    const hash = (code: unknown) => createHash('sha256').update(String(code).trim()).digest()
    if (tooManyRefusals(clientOf(req))) return send(res, 429, TOO_MANY)
    if (!timingSafeEqual(hash(input.setupCode), hash(setupCode))) {
      return send(res, 403, { error: 'Invalid setup code. Find it in the router logs: docker compose logs accounts-router | grep setup' })
    }
    sendReply(res, await trySignup(req, input, true))
  }

  /**
   * What the login page, the installed web app and the phone's launcher ask
   * before anyone is signed in, when there is no default to answer it. The rest
   * is a 401.
   */
  async function visitor(req: http.IncomingMessage, res: http.ServerResponse, path: string): Promise<void> {
    switch (`${req.method} ${path}`) {
      case 'GET /api/auth/setup-status': return send(res, 200, { needsSetup: firstRun(), hasToken: false })
      case 'POST /api/auth/setup': return setup(req, res)
      case 'GET /api/manifest.webmanifest': return send(res, 200, MANIFEST, { 'content-type': 'application/manifest+json', 'cache-control': 'no-cache' })
      // No account serves one. Not a 401: the phone would take itself for signed out.
      case 'GET /api/launcher/version.json':
      case 'GET /api/launcher/jarvis-launcher.apk': return send(res, 404, { error: 'No launcher has been built on this instance' })
      default: return send(res, 401, { error: 'Unauthorized' })
    }
  }

  async function handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const at = locate(req)
    if (typeof at === 'number') return send(res, at, { error: at === 404 ? 'Not found' : 'Bad request' })
    const app = appsHost(req, at.path)
    if (app) return app === 404 ? notFound(res) : forward(req, res, app)
    if (req.method === 'GET' && at.path === '/health') return send(res, 200, { ok: true })
    if (req.method === 'GET' && at.path === '/api/auth/signup-status') {
      const invite = at.query.get('invite')
      const usable = !firstRun()
      return send(res, 200, { open: cfg.signupOpen && usable, ...(invite === null ? {} : { invite: usable && invites.valid(invite) ? 'valid' : 'invalid' }) })
    }
    if (req.method === 'POST' && at.path === '/api/auth/signup') return signup(req, res)
    if (req.method === 'POST' && at.path === '/api/auth/login') return login(req, res)
    const asksWho = req.method === 'GET' && at.path === '/api/accounts/me'
    if (!asksWho && OWN_ROUTES.exec(at.path)?.[0].toLowerCase() === '/api/accounts') {
      return accountRoutes(req, res, at.path, { registry, invites, maxAccounts: cfg.maxAccounts, adminOf, remove })
    }
    const called = req.method === 'POST' && HOOK.exec(at.path)
    if (called) return hook(req, res, called[1])
    const account = await pick(req, at)
    if (account === 401 && !DEFAULT) return visitor(req, res, at.path)
    if (typeof account === 'number') return send(res, account, { error: account === 401 ? 'Unauthorized' : 'Not found' })
    return asksWho ? me(req, res, account) : forward(req, res, account)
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
    const app = appsHost(req, at.path)
    ;(app ? Promise.resolve(app) : pick(req, at)).then((account) => typeof account === 'number'
      ? void refuse(account)
      : reach(account, (target, failed) => proxyUpgrade(req, socket, head, target, failed), () => refuse(502)))
  })

  return server
}
