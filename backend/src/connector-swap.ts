// Connector secrets the agent uses without holding them (CONNECTOR_SECRETS=swap,
// set for account stacks in accounts/compose.yml; docs/accounts.md).
//
// The agent gets a placeholder in place of each secret it can use that way. The
// account's way out (accounts/swap.mjs) puts the real value on requests to the
// hosts the secret is bound to, and nowhere else. It reads them from a file only it
// is given, written here.
//
// Bound to: the connector's own `hosts`, which only the person sets, or else what
// connector-hosts.ts or the connector's URL says. One with none is `pending`: the
// agent gets nothing of it, and proposes hosts for the person to approve
// (connector-proposals.ts). One that is never sent as it is (it signs, or opens a
// mailbox) cannot be swapped: the agent reads it, and whoever shows it can say so
// (`readable`).
import { randomInt } from 'crypto'
import { dirname, join } from 'path'
import { knownService } from './connector-hosts.js'
import { getAllConnectors, isSecretField, type Connector, type ConnectorField } from './connectors.js'
import { getDb } from './db.js'
import { oneSwapEntries } from './one.js'
import { mirror, SECRETS_PATH, SECRETS_SWAP } from './secrets.js'

const SWAP_CREDENTIALS_PATH = join(dirname(SECRETS_PATH), 'swap', 'credentials.json')

// ── Bound to what ────────────────────────────────────────────────────────────

// As in accounts/swap.mjs, which ignores an entry that does not match.
export const HOST = /^(?=.{1,253}$)([a-z0-9_-]{1,63}\.)+[a-z][a-z0-9-]{0,62}$/
const VALUE = /^[\x21-\x7e]{8,}$/

/** Computes with, rather than sent: a placeholder would only give a wrong signature. */
const SIGNS = /PRIVATE|SIGNING|SSH|SEED|MNEMONIC/
/** Typed in a page or a login form, where nothing puts the real one in. */
const LOGIN = /PASS|PWD|MDP|CONTRASE|(^|_)PIN(_|$)/

/** The hosts of a connector's https addresses. */
function ownHosts(conn: Connector): string[] {
  const out = new Set<string>()
  for (const f of conn.fields) {
    if (!URL.canParse(f.value)) continue
    const url = new URL(f.value)
    // Port 443: the only one opened on the way out.
    if (url.protocol === 'https:' && !url.port && !url.username && !url.password) out.add(url.hostname)
  }
  return [...out]
}

/** Whether a field's value can be put in at all. If not, the agent reads it. */
function swappable(conn: Connector, f: ConnectorField): boolean {
  if (!VALUE.test(f.value) || /^[a-z][a-z0-9+.-]*:\/\//i.test(f.value)) return false
  const service = knownService(conn.id)
  return conn.hosts.length > 0 || !(SIGNS.test(f.key) || ((!service || service.mail) && LOGIN.test(f.key)))
}

/** Where a connector's secrets may go. Empty: nowhere yet. */
const boundHosts = (conn: Connector): string[] =>
  (conn.hosts.length ? conn.hosts : knownService(conn.id)?.hosts ?? ownHosts(conn)).filter((h) => HOST.test(h))

export interface SwapState {
  /** Fields the agent gets a placeholder for: key → placeholder. */
  placeholders: Map<string, string>
  /** Secret fields it gets the real value of. */
  readable: string[]
  /** Secret fields it gets nothing of, until the person approves a host for them. */
  pending: string[]
  hosts: string[]
}

/** What the agent gets of a connector's secrets. One that hides its values gives none, as anywhere. */
export function swapState(conn: Connector): SwapState {
  const state: SwapState = { placeholders: new Map(), readable: [], pending: [], hosts: [] }
  if (conn.hideValues) return state
  const hosts = boundHosts(conn)
  for (const f of conn.fields) {
    if (!f.value || !isSecretField(conn, f)) continue
    if (!swappable(conn, f)) { state.readable.push(f.key); continue }
    if (!hosts.length) { state.pending.push(f.key); continue }
    state.placeholders.set(f.key, placeholderOf(conn.id, f))
    state.hosts = hosts
  }
  return state
}

export interface SecretUse {
  /** The agent will read the value. */
  readable: boolean
  /** Host names it may be sent to, and the proxy's origin when the proxy sends it. Empty: nowhere yet. */
  hosts: string[]
}

/**
 * What becomes of a secret field once it holds `value`; without one, a value like
 * most keys. For the person to know before they type it, on any install.
 */
export function secretUse(conn: Connector, f: ConnectorField, value = 'a-key-like-most'): SecretUse {
  const readable = SECRETS_SWAP
    ? !conn.hideValues && !swappable(conn, { ...f, value })
    : !conn.hideValues || (f.type ?? 'password') !== 'password'
  const hosts = new Set(conn.hideValues ? [] : boundHosts(conn))
  const { proxy } = conn
  if (proxy && [proxy.authHeader, proxy.cookieField, proxy.authQuery].some((a) => a?.valueField === f.key)) {
    const base = conn.fields.find((x) => x.key === proxy.baseUrlField)?.value
    if (base) {
      if (!URL.canParse(base)) throw new Error(`${proxy.baseUrlField} is not a web address: its proxy would send the secret there.`)
      const url = new URL(base)
      hosts.add(url.protocol === 'https:' && !url.port ? url.hostname : url.origin)
    }
  }
  return { readable, hosts: [...hosts] }
}

// ── Placeholders ─────────────────────────────────────────────────────────────

// Longest first. Only what a vendor documents as fixed: the rest is secret.
const PREFIXES = [
  'github_pat_', 'sk-ant-api03-', 'sk-ant-oat01-', 'sk-proj-', 'sk-or-v1-', 'lin_api_', 'lin_oauth_', 'sk_live_',
  'sk_test_', 'xoxb-', 'xoxp-', 'xapp-1-', 'xoxe-', 'ghp_', 'gho_', 'ghu_', 'ghs_', 'ghr_', 'glpat-', 'ntn_',
  'secret_', 'sk_', 'sk-',
]
const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'
const MARK = 'jvs'
const MIN_RANDOM = 24

/**
 * Stands for `value`: same vendor prefix and length, so that a format check passes,
 * the rest drawn at random. Separators are kept only where the format has fixed
 * ones; elsewhere they are part of the secret. `jvs` tells whoever reads it what it
 * is. Longer than a short value, so that it cannot be guessed or met by chance.
 */
export function makePlaceholder(value: string): string {
  const prefix = PREFIXES.find((p) => value.startsWith(p)) ?? ''
  const slack = /^x(ox|app)/.test(prefix)
  let shape = value.slice(prefix.length)
  if (!(slack || prefix === 'github_pat_') || !/^[\w-]*$/.test(shape)) shape = 'a'.repeat(shape.length)
  shape += 'a'.repeat(Math.max(0, MIN_RANDOM + MARK.length - shape.replace(/[_-]/g, '').length))
  const longest = shape.split(/[_-]/).reduce((a, b) => (b.length > a.length ? b : a))
  const start = shape.indexOf(longest)
  const pick = (from: string) => from[randomInt(from.length)]
  return prefix + [...shape].map((c, i) => {
    if (c === '_' || c === '-') return c
    if (i >= start && i < start + MARK.length) return MARK[i - start]
    return pick(slack && /\d/.test(c) ? '0123456789' : LETTERS)
  }).join('')
}

/** Made the first time, then the same for good, whatever becomes of the value: scripts and chats hold it. */
function placeholderOf(connectorId: string, f: ConnectorField): string {
  const db = getDb()
  const find = db.prepare('SELECT placeholder FROM connector_placeholders WHERE connector_id = ? AND field_key = ?').pluck()
  const add = db.prepare('INSERT OR IGNORE INTO connector_placeholders (connector_id, field_key, placeholder) VALUES (?, ?, ?)')
  for (;;) {
    const found = find.get(connectorId, f.key) as string | undefined
    if (found) return found
    add.run(connectorId, f.key, makePlaceholder(f.value)) // ignored if another field had it: again
  }
}

// ── What the way out is given ────────────────────────────────────────────────

/** Rewrites its file. At start, and after every change to a connector or to the One key. */
export function syncSwapSecrets(): void {
  if (!SECRETS_SWAP) return
  const entries = getAllConnectors().flatMap((conn) => {
    const { placeholders, hosts } = swapState(conn)
    return conn.fields.filter((f) => placeholders.has(f.key)).map((f) => ({
      connector: conn.id,
      field: f.key,
      placeholder: placeholders.get(f.key),
      value: f.value,
      hosts,
      query: conn.proxy?.authQuery?.valueField === f.key,
      body: !!knownService(conn.id)?.body,
    }))
  })
  mirror('swap', SWAP_CREDENTIALS_PATH, [...entries, ...oneSwapEntries()])
}
