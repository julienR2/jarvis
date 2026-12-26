import { createRouter, type Config } from './server.ts'
import type { PoolEntry } from './launcher.ts'

function fail(message: string): never {
  console.error(`[router] ${message}`)
  process.exit(1)
}

function pool(raw: string | undefined): PoolEntry[] {
  if (!raw) return []
  let entries: unknown
  try {
    entries = JSON.parse(raw)
  } catch {
    fail('ROUTER_STATIC_POOL is not valid JSON')
  }
  const ok = (e: unknown): e is PoolEntry =>
    !!e && typeof (e as PoolEntry).url === 'string' && typeof (e as PoolEntry).secretsPath === 'string'
  if (!Array.isArray(entries) || !entries.every(ok)) fail('ROUTER_STATIC_POOL must be an array of { url, secretsPath }')
  return entries.map((e) => ({ url: e.url.replace(/\/+$/, ''), secretsPath: e.secretsPath }))
}

function maxAccounts(raw: string | undefined): number {
  const n = Number(raw || 5)
  if (!Number.isInteger(n) || n < 0) fail('ROUTER_MAX_ACCOUNTS must be a whole number')
  return n
}

const env = process.env
if (!env.DEFAULT_BACKEND) fail('DEFAULT_BACKEND is required')
if (!env.ROUTER_DATA) fail('ROUTER_DATA is required')

const config: Config = {
  dataDir: env.ROUTER_DATA,
  defaultBackend: env.DEFAULT_BACKEND.replace(/\/+$/, ''),
  signupOpen: env.ROUTER_SIGNUP === '1',
  defaultEmails: (env.ROUTER_DEFAULT_EMAILS ?? '').split(',').map((e) => e.trim().toLowerCase()).filter(Boolean),
  pool: pool(env.ROUTER_STATIC_POOL),
  launcherSocket: env.ROUTER_LAUNCHER_SOCKET || undefined,
  maxAccounts: maxAccounts(env.ROUTER_MAX_ACCOUNTS),
}

const port = Number(env.PORT) || 3000
const server = createRouter(config)
server.listen(port, () => {
  console.log(`[router] listening on ${port}, sign-up ${config.signupOpen ? 'open' : 'closed'}, accounts from ${config.launcherSocket ?? `a pool of ${config.pool.length}`}, at most ${config.maxAccounts}`)
})
// Nothing to flush, and open streams never end by themselves: on stop, just go.
process.on('SIGTERM', () => process.exit(0))
