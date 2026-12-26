import { readFileSync } from 'node:fs'
import { DEFAULT_ID, type Account, type Registry } from './accounts.ts'

export interface Launcher {
  /** A fresh backend for a new account: where it is and its one-time setup code. Throws if none can be had. */
  provision(accountId: string): Promise<{ url: string; setupCode: string }>
  /** Where an existing account's backend answers, starting it if needed. */
  urlFor(account: Account): Promise<string>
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
  return {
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
    async urlFor(account) {
      return account.id === DEFAULT_ID ? defaultBackend : account.backend
    },
  }
}
