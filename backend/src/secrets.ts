import { mkdirSync, readFileSync, renameSync, watchFile, writeFileSync } from 'fs'
import { dirname, join } from 'path'

/**
 * secrets.json, and the much smaller copy of it the engine is given.
 *
 * secrets.json holds everything: the JWT signing key, the setup code, the
 * Claude OAuth token, gateway and One keys. It lives in `agent/data/`, which
 * only the backend mounts — the engine, where the agent's shell runs, has that
 * directory hidden behind an empty tmpfs.
 *
 * The engine still needs four values to run the agent: the internal secret (to
 * check the backend's calls, and for the agent's own calls to /internal), the
 * Claude OAuth token, the provider's URL and key, and the One key. The agent
 * can read every one of those: they end up in its environment or in a child
 * process's. The mirror holds exactly those, and nothing else.
 *
 * With MODEL_GATEWAY_URL set (account stacks, accounts/compose.yml), the model
 * keys are not among them: they go to a second mirror, `agent/data/gateway/`,
 * mounted only in the container that puts them on the engine's calls
 * (accounts/gateway.mjs). The engine is told which routes are connected.
 *
 * With CONNECTOR_SECRETS=swap (same stacks), the One key is a placeholder there, as
 * connectors' secrets are (connector-swap.ts).
 *
 * The mirror is a file in a directory of its own (`agent/data/engine/`), which
 * compose mounts read-only into the engine. A directory rather than the file,
 * because the write below is a rename and a file bind mount would stay pinned
 * to the old inode.
 */

export const SECRETS_PATH = process.env.SECRETS_PATH || '/jarvis/agent/data/secrets.json'
export const ENGINE_CREDENTIALS_PATH =
  process.env.ENGINE_CREDENTIALS_PATH || join(dirname(SECRETS_PATH), 'engine', 'credentials.json')

/** Whether model keys are kept out of the engine, in the gateway. */
export const MODEL_GATEWAY = !!process.env.MODEL_GATEWAY_URL
const GATEWAY_CREDENTIALS_PATH = join(dirname(SECRETS_PATH), 'gateway', 'credentials.json')

/**
 * Account stacks (accounts/compose.yml): the agent gets a placeholder in place of
 * each connector secret that can be used that way (connector-swap.ts), and of the
 * One key. Unset, it gets the values. Either way, a connector set to hide its values
 * gives none.
 */
export const SECRETS_SWAP = process.env.CONNECTOR_SECRETS === 'swap'
// A misspelt value would hand out every secret.
if (process.env.CONNECTOR_SECRETS && !SECRETS_SWAP) throw new Error('CONNECTOR_SECRETS can only be "swap", or unset')

export function readSecrets(): Record<string, unknown> {
  try {
    return JSON.parse(readFileSync(SECRETS_PATH, 'utf8'))
  } catch {
    return {}
  }
}

function writeJsonAtomic(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true })
  const tmp = `${path}.${process.pid}.tmp`
  writeFileSync(tmp, JSON.stringify(value, null, 2), { mode: 0o600 })
  renameSync(tmp, path)
}

export function writeSecrets(secrets: Record<string, unknown>): void {
  writeJsonAtomic(SECRETS_PATH, secrets)
  syncEngineCredentials()
}

const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined)

/**
 * Rewrite the engine's copy, and the gateway's if there is one. Values are resolved the way the engine used to
 * resolve them for itself — environment first where it did that — because the
 * engine no longer receives the backend's `.env`.
 */
export function syncEngineCredentials(): void {
  const s = readSecrets()
  const model = {
    claudeOauthToken: process.env.CLAUDE_CODE_OAUTH_TOKEN || str(s.claudeOauthToken),
    providerBaseUrl: str(s.providerBaseUrl) || process.env.ANTHROPIC_BASE_URL,
    providerAuthToken: str(s.providerAuthToken) || process.env.ANTHROPIC_AUTH_TOKEN,
  }
  // The gateway's first: once the engine reads that a route is connected, it is.
  if (MODEL_GATEWAY) mirror('gateway', GATEWAY_CREDENTIALS_PATH, model)
  mirror('engine', ENGINE_CREDENTIALS_PATH, {
    internal: process.env.INTERNAL_SECRET || str(s.internal),
    ...(MODEL_GATEWAY
      ? {
          claudeConnected: !!model.claudeOauthToken,
          providerConnected: !!(model.providerBaseUrl && model.providerAuthToken),
        }
      : model),
    // None until its placeholder is made (one.ts), rather than the key.
    oneApiKey: str(s.oneApiKey) && str(SECRETS_SWAP ? s.onePlaceholder : s.oneApiKey),
    oneEnabled: s.oneEnabled !== false,
  })
}

/** Writes one reader's file, if what it holds changed. */
export function mirror(reader: string, path: string, creds: object): void {
  let current = ''
  try {
    current = readFileSync(path, 'utf8')
  } catch { /* first write */ }
  if (current === JSON.stringify(creds, null, 2)) return
  try {
    writeJsonAtomic(path, creds)
  } catch (err) {
    console.error(`[secrets] could not write the ${reader} credentials:`, err)
  }
}

/**
 * Keep the mirror current when secrets.json is edited by hand on the host, and
 * whatever else `onChange` writes from it. Polling, because inotify does not see
 * through every bind mount.
 */
export function watchSecrets(onChange: () => void): void {
  syncEngineCredentials()
  watchFile(SECRETS_PATH, { interval: 2000 }, () => {
    syncEngineCredentials()
    onChange()
  })
}
