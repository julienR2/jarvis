// What the agent asks the person about a connector's secrets: hosts to approve in one
// tap (CONNECTOR_SECRETS=swap), and empty secrets to type (any install). Asking changes
// nothing. Only the person's session can answer (routes/connectors.ts), and only what
// they were shown.
import { HOST, secretUse, swapState, type SecretUse } from './connector-swap.js'
import { getConnector, isSecretField, normalizeHosts, updateConnector, type Connector } from './connectors.js'
import { getDb, uuid } from './db.js'

export interface HostsProposal {
  hosts: string[]
  /** The agent's words: shown as such, never as Jarvis's interface speaking. */
  reason: string
}

const MAX_HOSTS = 5
const MAX_REASON = 200

/** Taken as written or not at all: what is shown is what is stored, and what gets bound. */
function isHost(h: unknown): h is string {
  if (typeof h !== 'string' || !HOST.test(h)) return false
  try {
    return normalizeHosts([h])[0] === h // what updateConnector will make of it
  } catch {
    return false
  }
}

/** One line, without control or invisible characters (a right-to-left mark can disguise text). */
const plainText = (s: string) =>
  [...s.replace(/[\p{C}\p{Z}]+/gu, ' ').trim()].slice(0, MAX_REASON).join('')

export function getProposal(id: string): HostsProposal | null {
  const raw = getDb().prepare('SELECT hosts_proposal_json FROM connectors WHERE id = ?').pluck().get(id) as string | null | undefined
  return raw ? JSON.parse(raw) as HostsProposal : null
}

/** Records a proposal in place of any other. Throws, for the agent to read, when it cannot be one. */
export function proposeHosts(id: string, input: { hosts?: unknown; reason?: unknown }): HostsProposal {
  const conn = getConnector(id)
  if (!conn) throw new Error('Unknown connector')
  const { placeholders, pending, hosts: bound } = swapState(conn)
  if (!placeholders.size && !pending.length) throw new Error('This connector has no secret that a host could be approved for.')

  const { hosts, reason } = input
  if (!Array.isArray(hosts) || !hosts.length || hosts.length > MAX_HOSTS || !hosts.every(isHost)) {
    throw new Error(`hosts: 1 to ${MAX_HOSTS} full host names in lower case, like api.example.com. No address, port, path, IP or wildcard.`)
  }
  if (reason !== undefined && typeof reason !== 'string') throw new Error('reason: a short sentence.')
  if (hosts.every((h) => bound.includes(h))) throw new Error('Its secrets may already go there.')

  const proposal = { hosts: [...new Set(hosts)], reason: plainText(reason ?? '') }
  getDb().prepare('UPDATE connectors SET hosts_proposal_json = ? WHERE id = ?').run(JSON.stringify(proposal), id)
  return proposal
}

/**
 * The person's answer to the proposal they were shown, `hosts`. False when that is
 * not the one waiting: the agent replaced it, or the connector changed meanwhile.
 */
export function answerProposal(id: string, hosts: unknown, approve: boolean): boolean {
  const conn = getConnector(id)
  const proposal = getProposal(id)
  if (!conn || !proposal || JSON.stringify(hosts) !== JSON.stringify(proposal.hosts)) return false
  if (approve) {
    // Added to where they may go today: the connector's own hosts replace those of
    // the catalogue, or of its address. Saving it drops the proposal.
    updateConnector(id, { hosts: [...new Set([...conn.hosts, ...swapState(conn).hosts, ...proposal.hosts])] })
  } else {
    getDb().prepare('UPDATE connectors SET hosts_proposal_json = NULL WHERE id = ?').run(id)
  }
  return true
}

// ── Secrets to type ──────────────────────────────────────────────────────────

interface SecretRequest {
  /** New each time: the answer names it, so it is about what was shown. */
  id: string
  fields: string[]
  reason: string
}

/** A request as the person sees it: each field, and what becomes of what they type. */
export interface ShownSecretRequest {
  id: string
  reason: string
  fields: Array<{ key: string; label: string } & SecretUse>
}

const MAX_SECRETS = 5

function getSecretRequest(id: string): SecretRequest | null {
  const raw = getDb().prepare('SELECT secret_request_json FROM connectors WHERE id = ?').pluck().get(id) as string | null | undefined
  return raw ? JSON.parse(raw) as SecretRequest : null
}

export function shownSecretRequest(conn: Connector): ShownSecretRequest | null {
  const request = getSecretRequest(conn.id)
  return request && {
    id: request.id,
    reason: request.reason,
    fields: conn.fields.filter((f) => request.fields.includes(f.key))
      .map((f) => ({ key: f.key, label: plainText(f.label) || f.key, ...secretUse(conn, f) })),
  }
}

/** Records a request in place of any other. Throws, for the agent to read, when it cannot be one. */
export function requestSecrets(id: string, input: { fields?: unknown; reason?: unknown }): void {
  const conn = getConnector(id)
  if (!conn) throw new Error('Unknown connector')
  const { fields, reason } = input
  if (!Array.isArray(fields) || !fields.length || fields.length > MAX_SECRETS) throw new Error(`fields: 1 to ${MAX_SECRETS} field keys.`)
  if (reason !== undefined && typeof reason !== 'string') throw new Error('reason: a short sentence.')
  for (const key of fields) {
    const f = conn.fields.find((x) => x.key === key)
    if (!f) throw new Error(`No such field: ${String(key)}. Fields: ${conn.fields.map((x) => x.key).join(', ') || 'none'}.`)
    if (f.value) throw new Error(`${key} already has a value: only the user changes it, in Settings → Connectors.`)
    if (!isSecretField(conn, f)) throw new Error(`${key} is no secret, by its type: ask for it in the chat.`)
    secretUse(conn, f)
  }
  const request: SecretRequest = { id: uuid(), fields: [...new Set(fields as string[])], reason: plainText(reason ?? '') }
  getDb().prepare('UPDATE connectors SET secret_request_json = ? WHERE id = ?').run(JSON.stringify(request), id)
}

/**
 * The person's answer to request `requestId`: a value for each of its fields. False
 * when that is not the one waiting. Throws, for them to read and without the value,
 * when one is missing, or would be readable where the card said it would not.
 */
export function fillSecrets(id: string, requestId: unknown, values: unknown): boolean {
  const conn = getConnector(id)
  const request = getSecretRequest(id)
  if (!conn || !request || requestId !== request.id) return false
  const given = (values && typeof values === 'object' ? values : {}) as Record<string, unknown>
  const fields = conn.fields.map((f) => {
    if (!request.fields.includes(f.key)) return f
    const value = Object.hasOwn(given, f.key) ? given[f.key] : undefined
    if (typeof value !== 'string' || !value.trim()) throw new Error(`${f.label} is empty.`)
    if (secretUse(conn, f, value.trim()).readable && !secretUse(conn, f).readable) {
      throw new Error(`${f.label}: Jarvis would be able to read this one (it is under 8 characters, a web address, or has a space or an accent). Check it, or save it in Settings → Connectors.`)
    }
    return { ...f, value }
  })
  updateConnector(id, { fields }) // drops the request
  return true
}
