import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { newAccountId, now, writeAtomic } from './accounts.ts'

const MAX_PENDING = 20
const VALID_FOR = 7 * 24 * 60 * 60

/** An invitation nobody has used yet. The link's token is only kept as a hash. */
interface Invite {
  id: string
  hash: string
  note: string
  createdAt: number
  expiresAt: number
}

/** An invite set aside for one sign-up attempt: use it, or give it back. */
export interface Hold {
  use(): void
  release(): void
}

/** Links that each let one person sign up. A used, revoked or expired one is forgotten. */
export function openInvites(dir: string) {
  const file = join(dir, 'invites.json')
  const hash = (token: string) => createHash('sha256').update(token).digest()

  let invites: Invite[] = []
  try {
    invites = JSON.parse(readFileSync(file, 'utf8'))
  } catch (err) {
    // Starting over only voids links: a new one takes a click.
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') console.error('[router] invites.json is unreadable, starting it over')
  }
  const held = new Set<string>()

  const pending = () => invites.filter((i) => i.expiresAt > now())

  function save(next: Invite[]): void {
    writeAtomic(file, JSON.stringify(next, null, 2))
    invites = next
  }

  function find(token: string): Invite | undefined {
    const given = hash(token)
    return pending().find((i) => {
      const expected = Buffer.from(i.hash, 'base64url')
      return expected.length === given.length && timingSafeEqual(expected, given) && !held.has(i.id)
    })
  }

  return {
    list: () => pending().map(({ id, note, createdAt, expiresAt }) => ({ id, note, createdAt, expiresAt })),

    /** The token is in the answer and nowhere else. undefined: too many are pending. */
    create(note: string): { id: string; token: string; expiresAt: number } | undefined {
      const others = pending()
      if (others.length >= MAX_PENDING) return undefined
      const token = randomBytes(32).toString('base64url')
      const createdAt = now()
      const invite = { id: newAccountId(), hash: hash(token).toString('base64url'), note, createdAt, expiresAt: createdAt + VALID_FOR }
      save([...others, invite])
      return { id: invite.id, token, expiresAt: invite.expiresAt }
    },

    /** Whether there was such an invite. */
    revoke(id: string): boolean {
      const others = pending().filter((i) => i.id !== id)
      if (others.length === pending().length) return false
      save(others)
      return true
    },

    valid: (token: string) => !!find(token),

    /** Sets the invite aside, so that nobody else can use it meanwhile. undefined: not a valid one. */
    hold(token: string): Hold | undefined {
      const invite = find(token)
      if (!invite) return undefined
      held.add(invite.id)
      return {
        use() {
          const others = invites.filter((i) => i.id !== invite.id)
          try {
            save(others)
          } catch (err) {
            // The account exists: at least forget the invite until a restart.
            invites = others
            console.error(`[router] could not save invites.json: ${(err as Error).message}`)
          }
        },
        release: () => void held.delete(invite.id),
      }
    },
  }
}
export type Invites = ReturnType<typeof openInvites>
