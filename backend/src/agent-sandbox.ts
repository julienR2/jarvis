// What the agent's sandbox masks (docs/agent-sandbox-and-connectors.md).
//
// With AGENT_SANDBOX=1 the engine runs every Bash command the agent issues in
// Claude Code's sandbox, whose proxy swaps a per-session placeholder for the
// real value of a masked variable — only on requests to that variable's hosts.
// This module decides, per connector, whether its secrets can be masked and to
// which hosts they may go. The engine receives the list with each message and
// uses it when it spawns the CLI.
//
// A connector is masked when its secrets are sent as-is over HTTPS to hosts we
// know: an API key in a header, a password in a login body. HTTPS, not plain
// HTTP: the proxy substitutes only inside traffic it decrypts, so a self-hosted
// service reached as http://name:port can't be masked — point its connector at
// its https:// address and it can. One whose secret is
// used to compute something (a signature, a JWT), or spoken in a protocol the
// proxy doesn't read (IMAP, SMTP), or typed into a website, can't be: it stays
// readable ("values") until an adapter or a broker takes it over.

import type { Connector } from './connectors.js'
import { getAllConnectors } from './connectors.js'

export const AGENT_SANDBOX = process.env.AGENT_SANDBOX === '1'

export interface MaskedVar {
  name: string
  value: string
  hosts: string[]
}

// Hosts of well-known APIs, matched against the connector's id. An instance of
// one of these (`brevo-work`, `github`) gets its secrets bound to them.
const KNOWN_HOSTS: Array<[RegExp, string[]]> = [
  [/github/, ['api.github.com', 'github.com', 'uploads.github.com']],
  [/slack/, ['slack.com']],
  [/linear/, ['api.linear.app']],
  [/notion/, ['api.notion.com']],
  [/elevenlabs/, ['api.elevenlabs.io']],
  [/imagerouter/, ['api.imagerouter.io']],
  [/fathom/, ['api.fathom.ai']],
  [/brevo/, ['api.brevo.com']],
  [/posthog/, ['us.posthog.com', 'eu.posthog.com', 'app.posthog.com']],
  [/lunch-?money/, ['dev.lunchmoney.app']],
]

// Field keys holding where the service lives: their host is where its secrets
// may go (PocketBase, WAHA, Copyparty, Immich — all self-hosted).
const URL_FIELD = /(URL|HOST)$/

function hostOf(value: string): string | null {
  const v = value.trim()
  if (!v) return null
  try {
    return new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(v) ? v : `https://${v}`).hostname || null
  } catch {
    return null
  }
}

/** The hosts a connector's secrets may be sent to; empty means it can't be masked. */
export function connectorHosts(conn: Connector): string[] {
  const hosts = new Set<string>()
  for (const [re, list] of KNOWN_HOSTS) if (re.test(conn.id)) list.forEach((h) => hosts.add(h))
  for (const f of conn.fields) {
    if ((f.type ?? 'password') !== 'password' && URL_FIELD.test(f.key)) {
      // Reached over plain HTTP: no substitution there, so not masked at all.
      if (/^http:\/\//i.test(f.value.trim())) return []
      const h = hostOf(f.value)
      if (h) hosts.add(h)
    }
  }
  return [...hosts]
}

const isSecret = (f: { type?: string }) => (f.type ?? 'password') === 'password'

/**
 * Every masked variable, named after its field key — or, when two connectors
 * share a key (`API_KEY`), prefixed with the connector's id so each keeps its
 * own (`BREVO_WORK_API_KEY`).
 */
export function maskedVars(connectors: Connector[] = getAllConnectors()): Map<string, MaskedVar & { connector: string; key: string }> {
  const masked = connectors.filter((c) => connectorHosts(c).length > 0)
  const count = new Map<string, number>()
  for (const c of masked) for (const f of c.fields) if (isSecret(f)) count.set(f.key, (count.get(f.key) ?? 0) + 1)
  const out = new Map<string, MaskedVar & { connector: string; key: string }>()
  for (const c of masked) {
    const hosts = connectorHosts(c)
    for (const f of c.fields) {
      if (!isSecret(f) || !f.value) continue
      const name = (count.get(f.key) ?? 0) > 1 ? `${c.id.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}_${f.key}` : f.key
      out.set(`${c.id}/${f.key}`, { name, value: f.value, hosts, connector: c.id, key: f.key })
    }
  }
  return out
}

/** The list the engine spawns with, or undefined when the sandbox is off. */
export function sandboxVars(): MaskedVar[] | undefined {
  if (!AGENT_SANDBOX) return undefined
  return [...maskedVars().values()].map(({ name, value, hosts }) => ({ name, value, hosts }))
}
