import { createHash } from 'node:crypto'
import type http from 'node:http'
import { DEFAULT_ID, type Account, type Registry } from './accounts.ts'
import { bearerOf, claimedEmail, JWT_SHAPE, notFound, parseJson, protoOf, readBody, send } from './http.ts'
import type { Invites } from './invites.ts'

const ADMIN_FOR = 60_000
const MAX_NOTE = 80

/** Records that an email logs in to the default install, so it can never be signed up. */
export function claimForDefault(registry: Registry, email: string): void {
  if (registry.byEmail(email)) return
  try {
    registry.add({ id: DEFAULT_ID, email, backend: DEFAULT_ID })
  } catch (err) {
    console.error(`[router] could not record a default email: ${(err as Error).message}`)
  }
}

/**
 * The admin a request comes from, if it is one's: its Bearer credential is a
 * session of an account that has the flag, which that account's own backend is
 * the one to confirm (GET /me). /me takes API keys too, hence the check on the
 * shape: a key is never a JWT.
 *
 * `accountOf`: whose an email is. `backendOf`: where that account answers.
 */
export function adminCheck(
  registry: Registry,
  accountOf: (email: string) => Account | undefined,
  backendOf: (account: Account) => Promise<string | undefined>,
): (req: http.IncomingMessage) => Promise<Account | undefined> {
  // Hashes of tokens recently vouched for, and until when that holds.
  const vouched = new Map<string, number>()

  return async (req) => {
    const token = bearerOf(req)
    if (!token || !JWT_SHAPE.test(token)) return undefined
    const account = accountOf(claimedEmail(token) ?? '')
    if (!account?.admin) return undefined

    const key = createHash('sha256').update(`${account.id} ${token}`).digest('base64url')
    if ((vouched.get(key) ?? 0) > Date.now()) return account
    const asked = Date.now()
    try {
      const client = req.headers['x-forwarded-for'] as string | undefined
      const res = await fetch(`${await backendOf(account)}/api/auth/me`, {
        // The client's address: the backend's rate limit counts against it, not us.
        headers: { authorization: `Bearer ${token}`, ...(client ? { 'x-forwarded-for': client } : {}) },
        signal: AbortSignal.timeout(5000),
      })
      const { email } = parseJson(Buffer.from(await res.arrayBuffer()))
      // Looked up again: the account may have been deleted meanwhile.
      if (res.status !== 200 || typeof email !== 'string' || !email || accountOf(email)?.id !== account.id) return undefined
      if (account.id === DEFAULT_ID) claimForDefault(registry, email)
    } catch (err) {
      console.error(`[router] admin check: ${(err as Error).message}`)
      return undefined
    }
    for (const [old, until] of vouched) if (until <= asked) vouched.delete(old)
    vouched.set(key, asked + ADMIN_FOR)
    return account
  }
}

export interface AccountRoutes {
  registry: Registry
  invites: Invites
  maxAccounts: number
  adminOf(req: http.IncomingMessage): Promise<Account | undefined>
  /** Unregisters an account and stops it. */
  remove(account: Account): Promise<void>
}

/** /api/accounts and /api/accounts/…, except /me: for an admin, and a 404 to anyone else. */
export async function accountRoutes(req: http.IncomingMessage, res: http.ServerResponse, path: string, on: AccountRoutes): Promise<void> {
  const admin = await on.adminOf(req)
  if (!admin) return notFound(res)
  const what = `${req.method} ${path}`
  const others = on.registry.all().filter((a) => a.id !== DEFAULT_ID)

  if (what === 'GET /api/accounts') {
    // Accounts made before creation times were recorded have none.
    const accounts = others.map(({ id, email, createdAt }) => ({ id, email, createdAt: createdAt ?? null }))
    return send(res, 200, { accounts, invites: on.invites.list(), max: on.maxAccounts }, { 'cache-control': 'no-store' })
  }

  if (what === 'POST /api/accounts/invites') {
    const body = await readBody(req, res)
    if (!body) return
    const { note = '' } = parseJson(body)
    if (typeof note !== 'string' || note.trim().length > MAX_NOTE) return send(res, 400, { error: `The note must be a text of at most ${MAX_NOTE} characters` })
    const invite = on.invites.create(note.trim())
    if (!invite) return send(res, 409, { error: 'Too many pending invitations, revoke one first' })
    const url = `${protoOf(req)}://${req.headers.host}/login?invite=${invite.token}`
    return send(res, 201, { id: invite.id, url, expiresAt: invite.expiresAt }, { 'cache-control': 'no-store' })
  }

  const [, inviteId] = /^DELETE \/api\/accounts\/invites\/([^/]+)$/.exec(what) ?? []
  if (inviteId) return on.invites.revoke(inviteId) ? void res.writeHead(204).end() : notFound(res)

  const [, accountId] = /^DELETE \/api\/accounts\/([^/]+)$/.exec(what) ?? []
  const account = others.find((a) => a.id === accountId)
  if (!account) return notFound(res)
  // So there is always an admin left: whoever deletes the others.
  if (account.id === admin.id) return send(res, 409, { error: 'You cannot remove your own account' })
  await on.remove(account)
  res.writeHead(204).end()
}
