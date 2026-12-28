import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** Who owns which backend. `backend` is its URL, or 'default' for the original install. */
export interface Account {
  id: string
  email: string
  backend: string
  /** Manages invitations and accounts. Absent: no. */
  admin?: boolean
  /** Unix seconds. Absent on entries older than this field. */
  createdAt?: number
}

export const now = () => Math.floor(Date.now() / 1000)

export const DEFAULT_ID = 'default'
export const ACCOUNT_COOKIE = 'jarvis_account'

const BASE32 = 'abcdefghijklmnopqrstuvwxyz234567'

/** 12 random base32 chars. 256 is a multiple of 32, so `& 31` is unbiased. */
export function newAccountId(): string {
  return Array.from(randomBytes(12), (b) => BASE32[b & 31]).join('')
}

// Temp file + rename: a crash mid-write leaves the old file, never half of the new one.
export function writeAtomic(path: string, data: string): void {
  const tmp = `${path}.${process.pid}.tmp`
  writeFileSync(tmp, data, { mode: 0o600 })
  renameSync(tmp, path)
}

export interface Registry {
  all(): readonly Account[]
  byEmail(email: string): Account | undefined
  byId(id: string): Account | undefined
  /** Records and persists. Throws if the email is already taken. */
  add(account: Account): void
  /** The same for a user of the default install, whose email is then no longer that one's. */
  addFromDefault(account: Account): void
  /** Lets an account manage the others, and persists. */
  makeAdmin(id: string): void
  /** Forgets the account, its email included, and persists. */
  remove(id: string): void
  /** The value of the account cookie for this id. */
  sign(id: string): string
  /** The id a cookie value vouches for, if we signed it. */
  verify(value: string | undefined): string | undefined
}

export function openRegistry(dir: string): Registry {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const file = join(dir, 'accounts.json')
  const secretFile = join(dir, 'secret')

  let accounts: Account[] = []
  const save = (next: Account[]) => {
    writeAtomic(file, JSON.stringify(next, null, 2))
    accounts = next
  }
  try {
    accounts = JSON.parse(readFileSync(file, 'utf8'))
  } catch (err) {
    // Only "no file yet" may start empty: starting empty over an unreadable
    // registry would hand every account's email back to sign-up.
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
  }

  let secret: string
  try {
    secret = readFileSync(secretFile, 'utf8').trim()
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
    secret = randomBytes(32).toString('hex')
    writeAtomic(secretFile, secret)
  }

  /** `others`: the entries that stay, none of which may have this email. */
  const add = (account: Account, others: Account[]) => {
    const email = account.email.toLowerCase()
    if (others.some((a) => a.email === email)) throw new Error('email already registered')
    save([...others, { ...account, email, createdAt: now() }])
  }
  const mac = (id: string) => createHmac('sha256', secret).update(id).digest()

  return {
    all: () => accounts,
    byEmail: (email) => accounts.find((a) => a.email === email.toLowerCase()),
    byId: (id) => accounts.find((a) => a.id === id),
    add: (account) => add(account, accounts),
    addFromDefault: (account) => add(account, accounts.filter((a) => a.id !== DEFAULT_ID || a.email !== account.email.toLowerCase())),
    makeAdmin: (id) => save(accounts.map((a) => (a.id === id ? { ...a, admin: true } : a))),
    remove: (id) => save(accounts.filter((a) => a.id !== id)),
    sign: (id) => `${id}.${mac(id).toString('base64url')}`,
    verify(value) {
      const dot = value ? value.lastIndexOf('.') : -1
      if (!value || dot < 1) return undefined
      const id = value.slice(0, dot)
      const given = Buffer.from(value.slice(dot + 1), 'base64url')
      const expected = mac(id)
      return given.length === expected.length && timingSafeEqual(given, expected) ? id : undefined
    },
  }
}
