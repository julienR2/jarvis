import { readFileSync } from 'node:fs'
import { connect } from 'node:net'
import { DEFAULT_ID, type Account, type Registry } from './accounts.ts'

export interface Launcher {
  /** A fresh backend for a new account: where it is and its one-time setup code. Throws if none can be had. */
  provision(accountId: string): Promise<{ url: string; setupCode: string }>
  /** Where an existing account's backend answers, starting it if needed. */
  urlFor(account: Account): Promise<string>
  /** Where it would answer, without starting it. */
  addressOf(account: Account): string
  /** Set while the account is taken to be up without asking: what to hand to `unreachable`. */
  knownUp?(account: Account): object | undefined
  /** The account's backend did not answer: check that it runs before the next request. */
  unreachable?(account: Account, known?: object): void
  /** Stops an account that is nobody's: its sign-up failed after all, or it was deleted. */
  discard?(accountId: string): Promise<unknown>
}

/** A spare backend: already running, never set up. */
export interface PoolEntry {
  url: string
  secretsPath: string
}

/**
 * Backends started by hand ahead of time. An entry is taken once an account
 * in the registry points at its URL, so the assignment survives a restart
 * without a second file to keep in step.
 */
export function staticLauncher(pool: PoolEntry[], registry: Registry, defaultBackend: string): Launcher {
  const addressOf = (account: Account) => (account.id === DEFAULT_ID ? defaultBackend : account.backend)
  return {
    addressOf,
    async provision() {
      for (const entry of pool) {
        if (registry.all().some((a) => a.backend === entry.url)) continue
        try {
          // Two jobs: setup-status makes the backend write its setup code if it
          // has none (ensureSetupCode), and `needsSetup` tells us nobody owns it
          // — e.g. a sign-up that set it up just before the router crashed.
          const res = await fetch(`${entry.url}/api/auth/setup-status`, { signal: AbortSignal.timeout(5000) })
          const status = (await res.json()) as { needsSetup?: boolean }
          if (!status.needsSetup) throw new Error('already set up')
          const code: unknown = JSON.parse(readFileSync(entry.secretsPath, 'utf8')).setupCode
          if (typeof code !== 'string' || !code) throw new Error('no setupCode in its secrets file')
          return { url: entry.url, setupCode: code }
        } catch (err) {
          console.error(`[router] pool entry ${entry.url} skipped: ${(err as Error).message}`)
        }
      }
      throw new Error('no spare backend left in the pool')
    },
    urlFor: async (account) => addressOf(account),
  }
}

/** How long an account is taken to be up without asking the launcher again. */
const KNOWN_UP = 30_000
/** Above the launcher's own limit on a command. */
const LAUNCHER_TIMEOUT = 250_000

/** One command to accounts/launcher.mjs on the host: a JSON line each way. */
function ask(socketPath: string, cmd: 'up' | 'down' | 'setup-code', id: string): Promise<string> {
  return new Promise((resolve, reject) => {
    let answer = ''
    const socket = connect(socketPath, () => socket.write(JSON.stringify({ cmd, id }) + '\n'))
    socket.setEncoding('utf8')
    socket.setTimeout(LAUNCHER_TIMEOUT, () => socket.destroy(new Error('no answer')))
    socket.on('data', (chunk) => (answer += chunk))
    socket.on('error', (err) => reject(new Error(`launcher: ${cmd}: ${err.message}`)))
    socket.on('end', () => {
      try {
        const { ok, result, error } = JSON.parse(answer)
        if (ok === true && typeof result === 'string') resolve(result)
        else reject(new Error(`launcher: ${cmd}: ${error}`))
      } catch {
        reject(new Error(`launcher: ${cmd}: unreadable answer`))
      }
    })
  })
}

/** Where the launcher's stacks answer (accounts/compose.yml). */
export const accountUrl = (id: string) => `http://acct-${id}:3005`

/** A stack of containers per account, started on demand by the launcher on the host. */
export function socketLauncher(socketPath: string, defaultBackend: string, backendOf = accountUrl): Launcher {
  // The start in progress, or the last one that worked. Requests arriving
  // together share one.
  const up = new Map<string, { ready: Promise<unknown>; until: number }>()

  return {
    async provision(id) {
      try {
        await ask(socketPath, 'up', id)
        return { url: backendOf(id), setupCode: await ask(socketPath, 'setup-code', id) }
      } catch (err) {
        await this.discard!(id)
        throw err
      }
    },
    async urlFor({ id }) {
      if (id === DEFAULT_ID) return defaultBackend
      let known = up.get(id)
      if (!known || known.until < Date.now()) {
        const starting = { ready: ask(socketPath, 'up', id) as Promise<unknown>, until: Infinity }
        known = starting
        up.set(id, starting)
        starting.ready.then(
          () => (starting.until = Date.now() + KNOWN_UP),
          () => { if (up.get(id) === starting) up.delete(id) },
        )
      }
      await known.ready
      return backendOf(id)
    },
    addressOf: ({ id }) => (id === DEFAULT_ID ? defaultBackend : backendOf(id)),
    knownUp({ id }) {
      const known = up.get(id)
      return known && known.until !== Infinity && known.until >= Date.now() ? known : undefined
    },
    unreachable({ id }, known) {
      // Someone else may have noticed first: leave the start they asked for alone.
      if (!known || up.get(id) === known) up.delete(id)
    },
    // Best effort: at worst it keeps running, with nobody able to reach it.
    async discard(id) {
      up.delete(id)
      await ask(socketPath, 'down', id).catch((err: Error) => console.error(`[router] ${id} not stopped: ${err.message}`))
    },
  }
}
