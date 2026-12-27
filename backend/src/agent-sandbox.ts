// What the agent's sandbox masks (docs/agent-sandbox-and-connectors.md).
//
// With AGENT_SANDBOX=1 the engine runs every Bash command the agent issues in
// Claude Code's sandbox, whose proxy swaps a per-session placeholder for the
// real value of a masked variable — only on requests to that variable's hosts.
// This module decides, per connector, whether its secrets can be masked and to
// which hosts they may go. The engine receives the list with each message and
// uses it when it spawns the CLI.
//
// A connector is masked when the person has said where its secrets go (its
// `hosts`, in Settings → Connectors) — they are sent as-is over HTTP(S) there:
// an API key in a header, a password in a login body. Plain HTTP too —
// a self-hosted service reached by its container name on a Docker network (the
// engine turns on the proxy's plaintext injection for that). One whose secret is
// used to compute something (a signature, a JWT), or spoken in a protocol the
// proxy doesn't read (IMAP, SMTP), or typed into a website, can't be: it stays
// readable ("values") until an adapter or a broker takes it over.

import type { Connector } from './connectors.js'
import { getAllConnectors, SECRETS_SWAP } from './connectors.js'

/** Not with SECRETS_SWAP: it would send the values to the engine. */
export const AGENT_SANDBOX = process.env.AGENT_SANDBOX === '1' && !SECRETS_SWAP

export interface MaskedVar {
  name: string
  value: string
  hosts: string[]
}

const isSecret = (f: { type?: string }) => (f.type ?? 'password') === 'password'

/**
 * Every masked variable, named after its field key — or, when two connectors
 * share a key (`API_KEY`), prefixed with the connector's id so each keeps its
 * own (`BREVO_WORK_API_KEY`).
 */
export function maskedVars(connectors: Connector[] = getAllConnectors()): Map<string, MaskedVar & { connector: string; key: string }> {
  const masked = connectors.filter((c) => c.hosts.length > 0)
  const count = new Map<string, number>()
  for (const c of masked) for (const f of c.fields) if (isSecret(f)) count.set(f.key, (count.get(f.key) ?? 0) + 1)
  const out = new Map<string, MaskedVar & { connector: string; key: string }>()
  for (const c of masked) {
    const hosts = c.hosts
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
