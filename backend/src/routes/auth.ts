import type { FastifyInstance } from 'fastify'
import bcrypt from 'bcrypt'
import { randomBytes } from 'crypto'
import { getDb } from '../db.js'
import { config } from '../config.js'
import { verifyConnection, recycleSessions } from '../engine.js'
import { secureEquals } from '../security.js'
import { accessFor, kindsFor, type AccessKind } from '../model-access.js'
import { defaultKind, makeDefault, modelRefusal, setStartModel, startModel } from '../models.js'
import { extractRequestToken, SESSION_COOKIE } from '../request-auth.js'
import type { UserRow } from '../types.js'
import { connectedKinds, modelAccess, readSecrets, setModelAccess, writeSecrets } from '../secrets.js'

/** The accesses Settings knows, by the names its routes use. */
const KIND = { anthropic: 'claude-subscription', anthropicKey: 'claude-api-key', gateway: 'openrouter' } as const satisfies Record<string, AccessKind>
type Provider = keyof typeof KIND

const isProvider = (v: unknown): v is Provider => typeof v === 'string' && Object.hasOwn(KIND, v)
/** Where new chats start: Claude, by whichever of its accesses, or OpenRouter. */
const defaultProvider = (): 'anthropic' | 'gateway' => (defaultKind() === 'openrouter' ? 'gateway' : 'anthropic')

function userCount(): number {
  const row = getDb().prepare('SELECT COUNT(*) as n FROM users').get() as { n: number }
  return row.n
}

// One-time code required to claim a fresh instance. Without it, whoever reaches
// a freshly deployed (possibly already internet-exposed) instance first becomes
// its owner. Operators can pin it via SETUP_CODE; otherwise it's generated once,
// persisted in secrets.json, and printed to the backend logs until setup is done.
function ensureSetupCode(): string {
  if (process.env.SETUP_CODE) return process.env.SETUP_CODE
  const secrets = readSecrets()
  if (typeof secrets.setupCode === 'string' && secrets.setupCode) {
    return secrets.setupCode
  }
  const code = randomBytes(6).toString('hex')
  secrets.setupCode = code
  writeSecrets(secrets)
  return code
}

function consumeSetupCode(): void {
  const secrets = readSecrets()
  if ('setupCode' in secrets) {
    delete secrets.setupCode
    writeSecrets(secrets)
  }
}

export async function authRoutes(app: FastifyInstance) {
  if (userCount() === 0) {
    const code = ensureSetupCode()
    console.log('[setup] ──────────────────────────────────────────────────')
    console.log(`[setup]  First-run setup code: ${code}`)
    console.log('[setup]  Enter it in the web UI to create the first account.')
    console.log('[setup] ──────────────────────────────────────────────────')
  }

  // GET /setup-status — public: lets the UI decide between login and first-run
  // setup, and whether that setup still has a model to connect.
  app.get('/setup-status', async () => {
    const needsSetup = userCount() === 0
    if (needsSetup) ensureSetupCode() // regenerated if the DB was wiped mid-run
    return { needsSetup, hasModel: connectedKinds().length > 0 }
  })

  // POST /setup — public, but only works when zero users exist AND the caller
  // proves server access with the setup code from the backend logs.
  app.post('/setup', {
    config: { rateLimit: { max: 10, timeWindow: '5 minutes' } },
  }, async (req, reply) => {
    const { email, password, setupCode } = req.body as {
      email?: string
      password?: string
      setupCode?: string
    }

    if (!email || !password) {
      return reply.code(400).send({ error: 'Email and password required' })
    }
    if (password.length < 8) {
      return reply.code(400).send({ error: 'Password must be at least 8 characters' })
    }

    const n = userCount()
    if (n > 0) {
      return reply.code(403).send({ error: 'Setup already complete' })
    }

    const expected = ensureSetupCode()
    if (!setupCode || !secureEquals(setupCode.trim(), expected)) {
      return reply.code(403).send({ error: 'Invalid setup code' })
    }

    const hash = await bcrypt.hash(password, 10)
    const result = getDb()
      .prepare('INSERT INTO users (email, password_hash) VALUES (?, ?)')
      .run(email, hash)

    consumeSetupCode()

    const token = app.jwt.sign(
      { id: result.lastInsertRowid, email },
      { expiresIn: config.jwtExpiresIn },
    )
    return { token }
  })

  app.post('/login', {
    config: { rateLimit: { max: 10, timeWindow: '5 minutes' } },
  }, async (req, reply) => {
    const { email, password } = req.body as { email: string; password: string }

    if (!email || !password) {
      return reply.code(400).send({ error: 'Email and password required' })
    }

    const user = getDb()
      .prepare('SELECT * FROM users WHERE email = ?')
      .get(email) as UserRow | undefined

    if (!user) {
      return reply.code(401).send({ error: 'Invalid credentials' })
    }

    const valid = await bcrypt.compare(password, user.password_hash)
    if (!valid) {
      return reply.code(401).send({ error: 'Invalid credentials' })
    }

    const token = app.jwt.sign(
      { id: user.id, email: user.email },
      { expiresIn: config.jwtExpiresIn },
    )
    return { token }
  })

  app.get('/me', { onRequest: [app.authenticate] }, async (req) => {
    const user = req.user as { id: number; email: string }
    const row = getDb().prepare('SELECT onboarded FROM users WHERE id = ?').get(user.id) as { onboarded: number } | undefined
    return { ...user, onboarded: !!(row?.onboarded) }
  })

  // POST /password — 403 on a wrong current password, not 401: the UI takes a
  // 401 for an expired session and signs out.
  app.post('/password', {
    onRequest: [app.authenticate],
    config: { rateLimit: { max: 10, timeWindow: '5 minutes' } },
  }, async (req, reply) => {
    const { currentPassword, newPassword } = req.body as {
      currentPassword?: string
      newPassword?: string
    }

    if (!currentPassword || !newPassword) {
      return reply.code(400).send({ error: 'Current and new password required' })
    }
    if (newPassword.length < 8) {
      return reply.code(400).send({ error: 'Password must be at least 8 characters' })
    }

    const { id } = req.user as { id: number }
    const user = getDb().prepare('SELECT * FROM users WHERE id = ?').get(id) as UserRow
    if (!(await bcrypt.compare(currentPassword, user.password_hash))) {
      return reply.code(403).send({ error: 'Current password is incorrect' })
    }
    if (newPassword === currentPassword) {
      return reply.code(400).send({ error: 'New password must be different from the current one' })
    }

    const hash = await bcrypt.hash(newPassword, 10)
    getDb().prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hash, id)
    return { ok: true }
  })

  // POST /complete-onboarding — mark the current user as onboarded
  app.post('/complete-onboarding', { onRequest: [app.authenticate] }, async (req) => {
    const user = req.user as { id: number }
    getDb().prepare('UPDATE users SET onboarded = 1 WHERE id = ?').run(user.id)
    return { ok: true }
  })

  // POST /session-cookie — mirror the caller's session into an httpOnly cookie.
  //
  // Browsers can't attach an Authorization header to `<img src>`, `<a href>` or
  // EventSource. Rather than leave those routes open (they serve uploads and
  // proxied connector content), they accept this cookie. It is set from an
  // already-authenticated request, so it grants nothing the caller didn't have.
  app.post('/session-cookie', { onRequest: [app.authenticate] }, async (req, reply) => {
    const token = extractRequestToken(req)
    if (!token) return reply.code(400).send({ error: 'No token on request' })

    const secure = req.protocol === 'https'
    reply.header(
      'Set-Cookie',
      [
        `${SESSION_COOKIE}=${token}`,
        'HttpOnly',
        // Lax, not Strict: Strict withholds the cookie on cross-site
        // navigations, which breaks opening a file or app link from elsewhere.
        'SameSite=Lax',
        'Path=/api',
        `Max-Age=${60 * 60 * 24 * 30}`,
        ...(secure ? ['Secure'] : []),
      ].join('; '),
    )
    return { ok: true }
  })

  // ── Connection settings ────────────────────────────────────────────────────
  //
  // Used by Settings at any time, and by the first-run flow's "Connect a model"
  // step, which is skipped once anything is connected.

  // GET /connection — every access, credentials redacted.
  //
  // They are independent, not a mode: with several configured the model picker
  // offers Claude and the gateway's catalogue together, and whichever model a
  // conversation is on decides where its turn is sent. Of the two Claude ones,
  // model-access.ts decides; `inUse` is false on the one left aside.
  app.get('/connection', { onRequest: [app.authenticate] }, async () => {
    const access = modelAccess()
    const connected = connectedKinds()
    const status = (provider: Provider) => {
      const model = startModel(KIND[provider])
      const key = access[KIND[provider]]?.key ?? ''
      return {
        configured: !!key,
        // Enough to recognise which key is installed, not enough to use it.
        credentialHint: key ? `${key.slice(0, 12)}…${key.slice(-4)}` : '',
        defaultModel: model,
        inUse: accessFor(model, connected) === KIND[provider],
      }
    }
    return {
      anthropic: status('anthropic'),
      anthropicKey: status('anthropicKey'),
      gateway: status('gateway'),
      // Which provider new conversations start on. Reported even with one
      // provider configured — it is then forced, and the UI says so rather
      // than offering a choice that isn't one.
      defaultProvider: defaultProvider(),
    }
  })

  // PUT /connection/defaults — which provider new conversations use, and the
  // model each one starts on.
  //
  // Separate from POST /connection because it changes no credential and needs
  // no verification round-trip: it is a preference, and saving it should not
  // depend on the provider being reachable at that moment.
  app.put('/connection/defaults', { onRequest: [app.authenticate] }, async (req, reply) => {
    const body = (req.body ?? {}) as {
      provider?: string
      anthropicModel?: string
      gatewayModel?: string
    }

    if (body.provider !== undefined && body.provider !== 'anthropic' && body.provider !== 'gateway') {
      return reply.code(400).send({ error: 'provider must be "anthropic" or "gateway"' })
    }
    // The shape of an id decides which access serves it, so a model saved under
    // the wrong one would send every new conversation somewhere it cannot be
    // served. Reject rather than silently re-route: the picker should never
    // offer such a pairing, and if it does we want to know.
    const anthropicModel = body.anthropicModel?.trim()
    if (anthropicModel && !kindsFor(anthropicModel).includes(KIND.anthropic)) {
      return reply.code(400).send({ error: 'A Claude default must be a bare model id (e.g. "claude-opus-5")' })
    }
    const gatewayModel = body.gatewayModel?.trim()
    if (gatewayModel && !kindsFor(gatewayModel).includes(KIND.gateway)) {
      return reply.code(400).send({ error: 'A gateway default must be a namespaced model id (e.g. "google/gemini-3.8-flash")' })
    }

    const refused = modelRefusal(anthropicModel) ?? modelRefusal(gatewayModel)
      ?? (body.provider ? modelRefusal(startModel(KIND[body.provider])) : null)
    if (refused) return reply.code(400).send({ error: refused })

    if (body.provider) makeDefault(KIND[body.provider])
    // Empty goes back to the builtin default.
    if (anthropicModel !== undefined) setStartModel(KIND.anthropic, anthropicModel || null)
    if (gatewayModel !== undefined) setStartModel(KIND.gateway, gatewayModel || null)
    return {
      ok: true,
      defaultProvider: defaultProvider(),
      anthropicModel: startModel(KIND.anthropic),
      gatewayModel: startModel(KIND.gateway),
    }
  })

  // DELETE /connection/:provider — forget one, keep the other.
  app.delete<{ Params: { provider: string } }>(
    '/connection/:provider',
    { onRequest: [app.authenticate] },
    async (req, reply) => {
      if (!isProvider(req.params.provider)) return reply.code(400).send({ error: 'Unknown provider' })
      setModelAccess(KIND[req.params.provider], null)
      await recycleSessions()
      return { ok: true }
    },
  )

  // POST /connection — verify a credential, then persist it if it works.
  // Verification is not optional: accepting an unusable key silently is the
  // whole bug this endpoint exists to fix.
  app.post('/connection', { onRequest: [app.authenticate] }, async (req, reply) => {
    const { mode, credential } = req.body as { mode?: Provider; credential?: string }

    if (!isProvider(mode)) {
      return reply.code(400).send({ error: 'mode must be "anthropic", "anthropicKey" or "gateway"' })
    }
    if (!credential || !credential.trim()) {
      return reply.code(400).send({ error: 'Credential is required' })
    }
    const cred = credential.trim()

    const check = await verifyConnection(KIND[mode], cred)
    if (!check.ok) {
      return reply.code(400).send({
        error: check.error || 'Those credentials did not work.',
        verificationFailed: true,
      })
    }

    setModelAccess(KIND[mode], cred)

    // Idle sessions are replaced so the next turn uses the new provider; a
    // conversation mid-turn finishes on the old one.
    const { busy } = await recycleSessions()
    return { ok: true, busy }
  })
}
