// Hosts the agent proposes for a connector's secrets (CONNECTOR_SECRETS=swap), for
// the person to approve in one tap. A proposal binds nothing. Only the person's
// session can answer it (routes/connectors.ts), and only the one they were shown.
import { HOST, swapState } from './connector-swap.js'
import { getConnector, normalizeHosts, updateConnector } from './connectors.js'
import { getDb } from './db.js'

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
