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

/** `dash`: a leading `-` is allowed, for a suffix joined to the label without a dot. */
function dnsName(name: string, raw: string | undefined, dash = false): string | undefined {
  if (!raw) return undefined
  const value = raw.trim().toLowerCase()
  if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/.test(dash ? value.replace(/^-/, '') : value)) fail(`${name} must be a hostname, without scheme or port`)
  return value
}

const env = process.env
// Said out loud: a variable that got lost must not turn the default off.
if (!env.DEFAULT_BACKEND) fail('DEFAULT_BACKEND is required: a URL, or none')
if (!env.ROUTER_DATA) fail('ROUTER_DATA is required')

const config: Config = {
  dataDir: env.ROUTER_DATA,
  defaultBackend: env.DEFAULT_BACKEND === 'none' ? undefined : env.DEFAULT_BACKEND.replace(/\/+$/, ''),
  signupOpen: env.ROUTER_SIGNUP === '1',
  defaultEmails: (env.ROUTER_DEFAULT_EMAILS ?? '').split(',').map((e) => e.trim().toLowerCase()).filter(Boolean),
  pool: pool(env.ROUTER_STATIC_POOL),
  launcherSocket: env.ROUTER_LAUNCHER_SOCKET || undefined,
  maxAccounts: maxAccounts(env.ROUTER_MAX_ACCOUNTS),
  appsDomain: dnsName('ROUTER_APPS_DOMAIN', env.ROUTER_APPS_DOMAIN, true),
  defaultAppsLabel: dnsName('ROUTER_DEFAULT_APPS_LABEL', env.ROUTER_DEFAULT_APPS_LABEL),
}
if (config.defaultAppsLabel?.includes('.') || /^[a-z2-7]{12}$/.test(config.defaultAppsLabel ?? '')) {
  fail('ROUTER_DEFAULT_APPS_LABEL must be one label, and not look like an account id')
}
if (config.defaultBackend && config.signupOpen && !config.defaultEmails.length) {
  console.warn('[router] sign-up is open to anyone and ROUTER_DEFAULT_EMAILS is not set: until you log in, someone else can sign up with your email')
}

const port = Number(env.PORT) || 3000
const server = createRouter(config)
server.listen(port, () => {
  console.log(`[router] listening on ${port}, sign-up ${config.signupOpen ? 'open' : 'by invitation'}, accounts from ${config.launcherSocket ?? `a pool of ${config.pool.length}`}, at most ${config.maxAccounts}`)
})
// Nothing to flush, and open streams never end by themselves: on stop, just go.
process.on('SIGTERM', () => process.exit(0))
