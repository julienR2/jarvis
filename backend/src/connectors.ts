import { syncSwapSecrets } from './connector-swap.js'
import { getDb } from './db.js'
import type { ConnectorRow } from './types.js'

// ── Connector model ──────────────────────────────────────────────────────────
// A connector is a single DB row: a human name + icon + a list of {label, value}
// fields (each with a stable machine `key`), plus an optional proxy config. There
// is no hardcoded catalog — every connector, built-in or not, is just a row.

export interface ConnectorField {
  key: string                       // stable machine key (auto-derived from label)
  label: string                     // human label shown in the UI
  value: string                     // the secret / value
  type?: 'text' | 'password' | 'email'
}

// Lets a connector expose its internal HTTP service through jarvis-backend at
// `/api/connectors/:id/proxy/*`, using a stored base URL and auth. Used for
// inline content (e.g. drive images) that <img> tags can't authenticate for.
//
// It is also how the agent uses a connector whose values are hidden from it
// (`hideValues`): it calls the proxy, and the backend adds the credential.
export interface ConnectorProxy {
  baseUrlField: string                               // field key holding the internal base URL
  // header name + field key holding its value, sent as `${prefix}${value}`
  // (prefix e.g. "Bearer ")
  authHeader?: { name: string; valueField: string; prefix?: string }
  cookieField?: { name: string; valueField: string } // cookie name + field key holding its value
  authQuery?: { name: string; valueField: string }   // query parameter + field key holding its value (`?apiKey=`)
}

export interface Connector {
  id: string
  name: string
  description: string
  icon: string
  fields: ConnectorField[]
  proxy?: ConnectorProxy
  // Secret fields are withheld from the agent; it reaches the service through
  // the proxy instead. Non-secret fields (a URL, an address) stay readable.
  hideValues: boolean
  // Where its secrets may be sent: in the agent's sandbox, a connector with
  // hosts has its secrets masked, and the real value goes only to these
  // (agent-sandbox.ts). Set by the person, never by the agent — a steered agent
  // could otherwise bind a key to a host it controls. Empty: not masked.
  hosts: string[]
  created_at: number
  updated_at: number
}

export interface ConnectorInput {
  name?: string
  description?: string
  icon?: string
  fields?: Array<{ key?: string; label: string; value: string; type?: ConnectorField['type'] }>
  proxy?: ConnectorProxy | null
  hideValues?: boolean
  hosts?: string[]
}

// ── Secrets kept from the agent ──────────────────────────────────────────────

/**
 * Account stacks (accounts/compose.yml): the agent gets a placeholder in place of
 * each secret that can be used that way (connector-swap.ts). Unset, it gets the
 * values. Either way, a connector set to hide its values gives none.
 */
export const SECRETS_SWAP = process.env.CONNECTOR_SECRETS === 'swap'
// A misspelt value would hand out every secret.
if (process.env.CONNECTOR_SECRETS && !SECRETS_SWAP) throw new Error('CONNECTOR_SECRETS can only be "swap", or unset')

/** The values the proxy puts on a request. */
const injectedFields = (p?: ConnectorProxy) =>
  [p?.authHeader?.valueField, p?.cookieField?.valueField, p?.authQuery?.valueField].filter((k): k is string => !!k)

/**
 * With SECRETS_SWAP: everything is secret unless its type says otherwise —
 * and even then when the proxy sends it as the credential, or it is a URL with a
 * password in it.
 */
export function isSecretField(conn: Connector, f: ConnectorField): boolean {
  if (f.type !== 'text' && f.type !== 'email') return true
  return injectedFields(conn.proxy).includes(f.key) || /^[a-z][a-z0-9+.-]*:\/\/[^/?#]*@/i.test(f.value)
}

export const holdsSecret = (conn: Connector) => conn.fields.some((f) => f.value && isSecretField(conn, f))

/** Whether `url` is the connector's service: same origin, under the base URL's path. */
export function underBase(base: string, url: URL): boolean {
  const b = new URL(base)
  return (b.protocol === 'https:' || b.protocol === 'http:') && !/[?#]/.test(base)
    && url.origin === b.origin && !url.username && !url.password
    && `${url.pathname}/`.startsWith(`${b.pathname.replace(/\/+$/, '')}/`)
}

/**
 * Where a request to `/api/connectors/<id>/proxy/<path>` goes, or null if that is
 * not under the base URL. The path is taken as it was sent: decoded, a `%3F` in
 * it would start the query, and move a credential sent there into a parameter of
 * the caller's choosing.
 */
export function proxyTarget(base: string, requestUrl: string, query: string): string | null {
  const path = /^\/api\/connectors\/[^/?#]+\/proxy\/([^?#]*)/.exec(requestUrl)?.[1]
  if (path === undefined) return null
  // `..` however it is written: the service may decode what URL() leaves alone.
  let decoded = path
  for (let i = 0; /%[0-9a-f]{2}/i.test(decoded); i++) {
    if (i === 5) return null
    decoded = decoded.replace(/%([0-9a-f]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
  }
  if (decoded.split(/[\\/]/).some((segment) => segment.split(';')[0].trim() === '..')) return null
  try {
    const url = new URL(`${base}/${path}${query}`)
    return underBase(base, url) ? url.href : null
  } catch {
    return null
  }
}

/** `text` without the credential the proxy sent: APIs repeat it in `Link` and `Location`. */
export function redactCredential(conn: Connector, text: string): string {
  for (const key of injectedFields(conn.proxy)) {
    const value = conn.fields.find((f) => f.key === key)?.value
    if (!value) continue
    for (const form of [value, encodeURIComponent(value), new URLSearchParams({ v: value }).toString().slice(2)]) {
      text = text.replaceAll(form, 'REDACTED')
    }
  }
  return text
}

// ── Helpers ──────────────────────────────────────────────────────────────────

export function slugifyId(name: string): string {
  return name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
}

// Derive a stable UPPER_SNAKE key from a label, deduping within a connector.
function deriveKey(label: string, taken: Set<string>): string {
  let base = label.trim().toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_|_$/g, '')
  if (!base) base = 'FIELD'
  let key = base
  let n = 2
  while (taken.has(key)) key = `${base}_${n++}`
  taken.add(key)
  return key
}

function normalizeFields(input: ConnectorInput['fields']): ConnectorField[] {
  const taken = new Set<string>()
  return (input ?? [])
    .filter((f) => f.label?.trim())
    .map((f) => {
      const key = f.key?.trim() ? f.key.trim().toUpperCase().replace(/[^A-Z0-9_]/g, '_') : deriveKey(f.label, taken)
      taken.add(key)
      return { key, label: f.label.trim(), value: (f.value ?? '').trim(), type: f.type || 'password' }
    })
}

// Keep only the known shape, so nothing unexpected is stored and replayed into
// the proxy's outgoing requests.
function normalizeProxy(p: ConnectorProxy): ConnectorProxy {
  const key = (v: unknown) => (typeof v === 'string' ? v.trim() : '')
  const out: ConnectorProxy = { baseUrlField: key(p.baseUrlField) }
  if (p.authHeader && key(p.authHeader.name) && key(p.authHeader.valueField)) {
    out.authHeader = { name: key(p.authHeader.name), valueField: key(p.authHeader.valueField) }
    if (typeof p.authHeader.prefix === 'string' && p.authHeader.prefix) out.authHeader.prefix = p.authHeader.prefix
  }
  if (p.cookieField && key(p.cookieField.name) && key(p.cookieField.valueField)) {
    out.cookieField = { name: key(p.cookieField.name), valueField: key(p.cookieField.valueField) }
  }
  if (p.authQuery && key(p.authQuery.name) && key(p.authQuery.valueField)) {
    out.authQuery = { name: key(p.authQuery.name), valueField: key(p.authQuery.valueField) }
  }
  return out
}

/** Bare hostnames, lowercased, deduplicated: `https://API.github.com/x` → `api.github.com`. */
export function normalizeHosts(input: unknown): string[] {
  if (!Array.isArray(input)) return []
  const out = new Set<string>()
  for (const v of input) {
    if (typeof v !== 'string' || !v.trim()) continue
    const raw = v.trim()
    let host: string
    try {
      host = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`).hostname
    } catch {
      throw new Error(`Not a host: ${raw}`)
    }
    if (!host || host.includes('*')) throw new Error(`Not a host: ${raw}`)
    out.add(host.toLowerCase())
  }
  return [...out]
}

function rowToConnector(row: ConnectorRow): Connector {
  let fields: ConnectorField[] = []
  let proxy: ConnectorProxy | undefined
  try { fields = JSON.parse(row.fields_json) } catch { /* */ }
  try { proxy = row.proxy_json ? JSON.parse(row.proxy_json) as ConnectorProxy : undefined } catch { /* */ }
  let hosts: string[] = []
  try { hosts = row.hosts_json ? JSON.parse(row.hosts_json) : [] } catch { /* */ }
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    icon: row.icon,
    fields,
    proxy,
    hideValues: !!row.hide_values,
    hosts,
    created_at: row.created_at,
    updated_at: row.updated_at,
  }
}

// ── CRUD ─────────────────────────────────────────────────────────────────────

export function getAllConnectors(): Connector[] {
  return (getDb().prepare('SELECT * FROM connectors ORDER BY created_at ASC').all() as ConnectorRow[])
    .map(rowToConnector)
}

export function getConnector(id: string): Connector | undefined {
  const row = getDb().prepare('SELECT * FROM connectors WHERE id = ?').get(id) as ConnectorRow | undefined
  return row ? rowToConnector(row) : undefined
}

export function createConnector(input: ConnectorInput): Connector {
  const name = (input.name ?? '').trim()
  if (!name) throw new Error('Name is required')
  const id = slugifyId(name)
  if (!id) throw new Error('Name must contain alphanumeric characters')
  if (getConnector(id)) throw new Error('A connector with this name already exists')

  const fields = normalizeFields(input.fields)
  const hosts = normalizeHosts(input.hosts)
  getDb().prepare(`
    INSERT INTO connectors (id, name, description, icon, fields_json, proxy_json, hide_values, hosts_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id,
    name,
    (input.description ?? '').trim(),
    input.icon || 'Plug',
    JSON.stringify(fields),
    input.proxy ? JSON.stringify(normalizeProxy(input.proxy)) : null,
    input.hideValues ? 1 : 0,
    JSON.stringify(hosts),
  )
  syncSwapSecrets()
  return getConnector(id)!
}

export function updateConnector(id: string, input: ConnectorInput): Connector | null {
  const existing = getConnector(id)
  if (!existing) return null

  const fields = input.fields ? normalizeFields(input.fields) : existing.fields
  const proxy = input.proxy === undefined ? existing.proxy : (input.proxy ? normalizeProxy(input.proxy) : undefined)
  const hideValues = input.hideValues === undefined ? existing.hideValues : !!input.hideValues
  const hosts = input.hosts === undefined ? existing.hosts : normalizeHosts(input.hosts)
  // A proposal was made for the connector as it was: any change drops it.
  getDb().prepare(`
    UPDATE connectors
    SET name = ?, description = ?, icon = ?, fields_json = ?, proxy_json = ?, hide_values = ?, hosts_json = ?, hosts_proposal_json = NULL, updated_at = unixepoch()
    WHERE id = ?
  `).run(
    input.name?.trim() || existing.name,
    input.description !== undefined ? input.description.trim() : existing.description,
    input.icon ?? existing.icon,
    JSON.stringify(fields),
    proxy ? JSON.stringify(proxy) : null,
    hideValues ? 1 : 0,
    JSON.stringify(hosts),
    id,
  )
  syncSwapSecrets()
  return getConnector(id)!
}

/** What the agent may change on a connector whose values it already reads. */
export interface AgentConnectorInput {
  /** Added, or matched to an existing field by `key` and changed. Nothing is removed. */
  fields?: Array<{ key?: string; label?: string; value?: string; type?: ConnectorField['type'] }>
  proxy?: ConnectorProxy | null
}

/**
 * A change the agent makes itself (PATCH /internal/connectors/:id): a field
 * added or given a new value, the proxy set or removed. Only on a connector
 * it can already read in full — there it holds every value, so nothing new
 * comes within its reach. One whose values are hidden is the person's to
 * change: a proxy pointed elsewhere would carry the secret there. Name, icon,
 * whether the values are hidden and where its secrets may go (`hosts`) stay
 * the person's too.
 *
 * With SECRETS_SWAP, one that holds a secret is the person's to change: a URL
 * can say where the secret goes, even one the agent reads today.
 */
export function agentUpdateConnector(id: string, input: AgentConnectorInput): Connector | null {
  const existing = getConnector(id)
  if (!existing) return null
  if (existing.hideValues) throw new Error('This connector hides its values from you: only the user changes it, in Settings → Connectors.')
  if (SECRETS_SWAP && holdsSecret(existing)) throw new Error('This connector holds a secret: only the user changes it, in Settings → Connectors.')

  const fields = existing.fields.map((f) => ({ ...f }))
  for (const f of input.fields ?? []) {
    const key = f.key?.trim().toUpperCase()
    const current = key ? fields.find((x) => x.key === key) : undefined
    if (current) {
      if (typeof f.value === 'string') current.value = f.value.trim()
      if (f.label?.trim()) current.label = f.label.trim()
      if (f.type) current.type = f.type
    } else {
      if (!f.label?.trim()) throw new Error('A new field needs a label.')
      fields.push({ key: key ?? '', label: f.label.trim(), value: (f.value ?? '').trim(), type: f.type })
    }
  }
  const merged = normalizeFields(fields)
  const keys = new Set(merged.map((f) => f.key))
  if (keys.size !== merged.length) throw new Error('Two fields would share a key.')

  let proxy: ConnectorProxy | null | undefined
  if (input.proxy !== undefined) {
    proxy = input.proxy ? normalizeProxy(input.proxy) : null
    if (proxy) {
      const named = [proxy.baseUrlField, proxy.authHeader?.valueField, proxy.cookieField?.valueField, proxy.authQuery?.valueField]
      const missing = named.filter((k): k is string => k !== undefined && !keys.has(k))
      if (!proxy.baseUrlField || missing.length) {
        throw new Error(`The proxy names a field that is not there: ${missing.join(', ') || 'baseUrlField'}. Fields: ${[...keys].join(', ')}.`)
      }
    }
  }
  return updateConnector(id, { fields: merged, proxy })
}

export function deleteConnector(id: string): boolean {
  const deleted = getDb().prepare('DELETE FROM connectors WHERE id = ?').run(id).changes > 0
  syncSwapSecrets()
  return deleted
}

// Flat { key: value } map for a connector — used by the proxy handler and the
// internal secrets endpoint.
export function getConnectorValues(id: string): Record<string, string> | null {
  const conn = getConnector(id)
  if (!conn) return null
  const out: Record<string, string> = {}
  for (const f of conn.fields) out[f.key] = f.value
  return out
}
