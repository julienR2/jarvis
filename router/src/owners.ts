import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { writeAtomic, type Account } from './accounts.ts'

const MAX_OWNERS = 5000
const MAX_MISSES = 5000
const NOBODY_FOR = 60_000
/** Some backend could not be asked: try again sooner. */
const UNSURE_FOR = 10_000
const MAX_SEARCHES = 16
const PROBE_TIMEOUT = 3000

/** An account id, or: every backend refused it, or: nobody took it but not all could be asked. */
export type Owner = { id: string } | 'nobody' | 'unsure'

/**
 * Credentials that do not say whose they are, by shape (backend/src/api-keys.ts,
 * app-tokens.ts), and the request that tells whether a backend knows one.
 */
const KINDS = {
  // `authenticate`, then two SELECTs. It answers 200 only for a key in this
  // backend's own table, else 401. The one write is the key's "last used" time,
  // on the owner, which the real request is about to set anyway.
  key: {
    shape: /^jarvis_sk_[\w-]{43}$/,
    path: '/api/auth/me',
    verdict: (status: number, _error: unknown) => (status === 200 ? true : status === 401 ? false : undefined),
  },
  // The connector proxy authorises the token first, then looks the connector up,
  // and says which of the two failed. No connector can be called `_` (ids are
  // slugs of a-z0-9-), so it always stops there: SELECTs only, nothing sent out.
  app: {
    shape: /^[\w-]{32}$/,
    path: '/api/connectors/_/proxy/',
    verdict: (status: number, error: unknown) =>
      status !== 404 ? undefined : error === 'Connector has no proxy' ? true : error === 'Not found' ? false : undefined,
  },
}
export type Kind = keyof typeof KINDS

export const kindOf = (credential: string): Kind | undefined =>
  (Object.keys(KINDS) as Kind[]).find((kind) => KINDS[kind].shape.test(credential))

/** undefined: no usable answer (down, rate-limited, starting…). */
async function knows(backend: string, kind: Kind, credential: string, clientIp: string | undefined): Promise<boolean | undefined> {
  try {
    const res = await fetch(backend + KINDS[kind].path, {
      // In a header: backends log URLs. The client's address, so that the
      // backend's rate limit counts against the client and not against us all.
      headers: { authorization: `Bearer ${credential}`, ...(clientIp ? { 'x-forwarded-for': clientIp } : {}) },
      signal: AbortSignal.timeout(PROBE_TIMEOUT),
    })
    const body = (await res.json()) as { error?: unknown } | null
    return KINDS[kind].verdict(res.status, body?.error)
  } catch {
    return undefined
  }
}

/** Whose each opaque credential is. Only hashes are kept, on disk and in memory. */
export function openOwners(dir: string) {
  const file = join(dir, 'owners.json')
  const hash = (credential: string) => createHash('sha256').update(credential).digest('base64url')

  // Oldest first, as [hash, account id] pairs. Losing it only costs new searches.
  let owners = new Map<string, string>()
  try {
    owners = new Map(JSON.parse(readFileSync(file, 'utf8')))
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') console.error('[router] owners.json is unreadable, starting it over')
  }
  const misses = new Map<string, { owner: 'nobody' | 'unsure'; until: number }>()
  const searches = new Map<string, Promise<Owner>>()
  let busy = 0

  const trim = (map: Map<string, unknown>, max: number) => {
    for (const key of map.keys()) {
      if (map.size <= max) return
      map.delete(key)
    }
  }

  function save(): void {
    try {
      writeAtomic(file, JSON.stringify([...owners]))
    } catch (err) {
      console.error(`[router] could not save owners.json: ${(err as Error).message}`)
    }
  }

  function recall(credential: string): Owner | undefined {
    const key = hash(credential)
    const id = owners.get(key)
    if (id) return { id }
    const miss = misses.get(key)
    return miss && miss.until > Date.now() ? miss.owner : undefined
  }

  function remember(credential: string, owner: Owner): void {
    const key = hash(credential)
    misses.delete(key)
    if (typeof owner === 'string') {
      misses.set(key, { owner, until: Date.now() + (owner === 'nobody' ? NOBODY_FOR : UNSURE_FOR) })
      return trim(misses, MAX_MISSES)
    }
    if (owners.get(key) === owner.id) return
    owners.set(key, owner.id)
    trim(owners, MAX_OWNERS)
    save()
  }

  /** The account is gone: so is everything that led to it. */
  const forget = (id: string): void => keep((owner) => owner !== id)

  /** Forgets what led to any other account. */
  function keep(stays: (id: string) => boolean): void {
    const kept = [...owners].filter(([, owner]) => stays(owner))
    if (kept.length === owners.size) return
    owners = new Map(kept)
    save()
  }

  /** A turn to ask around; undefined when too many are at it. Call the result when done. */
  function startSearch(): (() => void) | undefined {
    if (busy >= MAX_SEARCHES) return undefined
    busy++
    return () => void busy--
  }

  /** Who owns a key or an app token, asking the candidates in turn if need be. */
  async function find(kind: Kind, credential: string, candidates: readonly Account[], addressOf: (a: Account) => string, clientIp?: string): Promise<Owner> {
    const known = recall(credential)
    if (known) return known
    const key = hash(credential)
    const running = searches.get(key)
    if (running) return running
    const done = startSearch()
    if (!done) return 'unsure'
    const search = (async (): Promise<Owner> => {
      let owner: Owner = 'nobody'
      for (const account of candidates) {
        const answer = await knows(addressOf(account), kind, credential, clientIp)
        if (answer) {
          owner = { id: account.id }
          break
        }
        if (answer === undefined) owner = 'unsure'
      }
      remember(credential, owner)
      return owner
    })()
    searches.set(key, search)
    try {
      return await search
    } finally {
      searches.delete(key)
      done()
    }
  }

  return { recall, remember, forget, keep, startSearch, find }
}
