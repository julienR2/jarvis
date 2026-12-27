// Event types, credentials and provider config shared by the engine's modules.

import { existsSync, readFileSync } from 'fs'
import { fileURLToPath } from 'url'
import { timingSafeEqual } from 'crypto'

/**
 * Which assistant message an activity event came from.
 *
 * Monotonic per engine process, one value per assistant message. It exists so a
 * reader can tell `note, tool, tool` (one message: the note labels both tools)
 * from `note, tool | tool` (two messages: the note labels only the first) — a
 * distinction the flat event stream cannot otherwise express, and which decides
 * whether a note is really the label of the steps under it.
 *
 * Optional in the type: consumers must treat a missing group as "unknown",
 * not as group 0.
 */
export type ActivityGroup = number

export type ClaudeEvent =
  | { type: 'thinking' }
  | { type: 'tool'; name: string; group?: ActivityGroup }
  // Prose written for a human reader, as opposed to the mechanical steps `tool`
  // records. Two sources: the main loop narrating what its subagents are up to,
  // and its own summarized reasoning. Persisted like `tool`, but kept a separate
  // type so the UI can show it instead of hiding it behind the step toggle.
  //
  // Notes are deliberately durable. Reasoning was first tried as a live,
  // self-replacing status line and rejected — it flickered past faster than it
  // could be read. If it's worth showing, it's worth keeping.
  | { type: 'note'; text: string; group?: ActivityGroup }
  | { type: 'chunk'; text: string; group?: ActivityGroup }
  // ── Live-only event ────────────────────────────────────────────────────────
  // Emitted straight to subscribers, never pushed to the replay ring buffer and
  // never persisted: it describes a turn *in progress*, and the authoritative
  // record is the `chunk`/`done` pair that follows. A client that misses these
  // (reconnect, cron with nobody watching) loses nothing durable.
  //
  // Partial answer text, as the model writes it. The complete text arrives
  // again in a `chunk` once the block closes — consumers must replace their
  // accumulated deltas with it rather than append, since a partial can be
  // retracted (refusal, stale message_start) and re-issued.
  | { type: 'delta'; text: string }
  // pending: the turn ended but the conversation isn't actually finished —
  // background subagents are still running and a wake-up turn will follow.
  // The backend keeps the thinking indicator on for these.
  | { type: 'done'; result: string; sessionId: string | null; pending?: boolean }
  | { type: 'error'; message: string }
  // How full the model's context is right now. Emitted after every main-loop
  // assistant message, since that's where the CLI reports token counts.
  // contextWindow is null when the window is unknown (unrecognised model, not
  // yet confirmed by a result event) — consumers should show no gauge rather
  // than fall back to a window learned for some earlier model.
  | { type: 'usage'; contextTokens: number; contextWindow: number | null }
  // The CLI parked its turn on a question (AskUserQuestion) or a permission
  // prompt and waits for the person. Replayed like tool/note events, so a
  // backend re-attaching after a restart learns what is being waited on.
  | {
      type: 'ask'
      requestId: string
      toolName: string
      toolUseId: string | null
      input: Record<string, unknown>
    }
  // The prompt was answered (by the person, through the backend) or withdrawn
  // (the CLI cancelled it — an interrupt, or the turn ended another way).
  | { type: 'ask_done'; requestId: string; outcome: 'answered' | 'withdrawn' }

export const WORKSPACE_DIR =
  process.env.WORKSPACE_DIR || '/jarvis/agent/workspace'
export const MAX_EVENTS = 1000

// Where the engine reads its credentials. Not secrets.json: that lives in the
// backend's data directory, which is hidden from this container. The backend
// mirrors the handful of values the engine needs into a directory of their own
// and compose mounts it here read-only (backend/src/secrets.ts). The agent can
// read all of it, so it holds no more than that.
const CREDENTIALS_PATH = process.env.SECRETS_PATH || '/run/jarvis/credentials.json'

// Set in account stacks: a service of the account that holds the model keys and
// puts them on the CLI's requests (accounts/gateway.mjs). The credentials above
// then say which routes are connected, without the keys. The CLI still needs a
// credential to start; and which variable it is in decides the headers it sends,
// so each route keeps the one it has without the gateway.
const MODEL_GATEWAY_URL = process.env.MODEL_GATEWAY_URL?.replace(/\/+$/, '')
const PLACEHOLDER = 'held-by-the-gateway'

function readCredentials(): Record<string, any> {
  return JSON.parse(readFileSync(CREDENTIALS_PATH, 'utf8'))
}

// The shared INTERNAL_SECRET is the auth token for this service AND is needed by
// Claude subprocesses to call the backend's /internal/* API. Read it fresh (not
// cached at module load) so that on a cold boot — where the backend generates and
// persists the secret only after the engine has started — the engine picks it up
// as soon as secrets.json appears, without a restart.
export function internalSecret(): string | undefined {
  const env = process.env.INTERNAL_SECRET
  if (env && env !== 'internal') return env
  try {
    return readCredentials().internal || undefined
  } catch {
    return undefined
  }
}

// Provider config: which Anthropic-compatible endpoint the CLI talks to.
// Stored in secrets.json (mirrored, see CREDENTIALS_PATH) and read fresh on every spawn (never cached), so
// switching provider from the UI applies to the next turn with no restart.
//
// `baseUrl` unset  → Anthropic direct, authenticated with the OAuth token.
// `baseUrl` set    → a gateway (OpenRouter, LiteLLM, a proxy). The OAuth token
//                    is deliberately withheld in that case: it is an Anthropic
//                    credential and must not be sent to a third-party host.
export interface ProviderConfig {
  baseUrl?: string
  authToken?: string
}

export function providerConfig(): ProviderConfig {
  try {
    const s = readCredentials()
    if (MODEL_GATEWAY_URL) {
      return s.providerConnected ? { baseUrl: `${MODEL_GATEWAY_URL}/provider`, authToken: PLACEHOLDER } : {}
    }
    const baseUrl = s.providerBaseUrl || process.env.ANTHROPIC_BASE_URL
    const authToken = s.providerAuthToken || process.env.ANTHROPIC_AUTH_TOKEN
    return { baseUrl: baseUrl || undefined, authToken: authToken || undefined }
  } catch {
    return {
      baseUrl: process.env.ANTHROPIC_BASE_URL || undefined,
      authToken: process.env.ANTHROPIC_AUTH_TOKEN || undefined,
    }
  }
}

// One (withone.ai): managed connectors. While a key is set and One is switched
// on in Customize › One, every session gets One's MCP server — three tools
// (list connections, find actions, execute one) over every app connected in
// the One account. The key goes to that server's env, not the agent's own
// (though the agent, running as the same user, can read that process's env).
// In an account stack it is a placeholder: the account's way out, which that
// server goes through like any other program here, puts the real key on.
// Read fresh per spawn, like the provider config, so plugging or
// unplugging applies to the next session. See backend/src/one.ts.
export function oneMcpServer(): { command: string; args: string[]; env: Record<string, string> } | null {
  try {
    const s = readCredentials()
    if (typeof s.oneApiKey !== 'string' || !s.oneApiKey || s.oneEnabled === false) return null
    // Pinned in package.json and run from node_modules rather than `npx -y`,
    // which asked the registry for the latest version on every spawn — in
    // front of the session's first message — and kept an npm wrapper process
    // (~50 MB) alive beside each server. npx stays as the fallback until the
    // engine has installed the pin.
    const entry = fileURLToPath(new URL('../node_modules/@withone/mcp/build/index.js', import.meta.url))
    if (existsSync(entry)) return { command: process.execPath, args: [entry], env: { ONE_SECRET: s.oneApiKey } }
    return { command: 'npx', args: ['-y', '@withone/mcp@2.3.1'], env: { ONE_SECRET: s.oneApiKey } }
  } catch {
    return null
  }
}

/**
 * Whether a model id belongs to a gateway rather than Anthropic directly.
 *
 * Gateways namespace every model by vendor — `openai/gpt-5.6`,
 * `anthropic/claude-opus-5` — while Anthropic's own ids never contain a slash.
 * That shape is the discriminator, which is what lets both credentials be
 * configured at once and the chosen model decide where the turn is sent.
 */
export function isGatewayModel(model?: string | null): boolean {
  return !!model && !isLocalModel(model) && model.includes('/')
}

/**
 * A model of the Local provider (`local:gemma-4-e4b`). The backend runs those
 * directly against the local server; the engine must never see one (see
 * POST /message). Tested before the `/` rule: a local id may contain a slash.
 */
export function isLocalModel(model?: string | null): boolean {
  return !!model && model.startsWith('local:')
}

// The credential env for a claude spawn, given the model being run. Callers
// spread this over the child env; keys set to '' are cleared rather than
// inherited, so a stale value in the engine's own environment can't leak into
// a gateway request.
//
// Both credentials may be configured. The model decides: a namespaced id goes
// to the gateway, a bare one to Anthropic — so a conversation on GPT and one on
// Claude can run side by side on the same instance.
/**
 * The model each of Claude Code's internal roles resolves to on a gateway.
 *
 * The CLI doesn't only run the model you picked: it reaches for a role — opus,
 * sonnet, haiku — for its own work, like summarising or a cheap subagent. Left
 * unmapped those resolve to bare Anthropic ids, which a gateway has no reason
 * to recognise. OpenRouter publishes `~`-prefixed aliases that track the latest
 * of each line, which is what its Claude Code guide recommends pinning to.
 */
const GATEWAY_ROLE_MODELS: Record<string, string> = {
  ANTHROPIC_DEFAULT_FABLE_MODEL: '~anthropic/claude-fable-latest',
  ANTHROPIC_DEFAULT_OPUS_MODEL: '~anthropic/claude-opus-latest',
  ANTHROPIC_DEFAULT_SONNET_MODEL: '~anthropic/claude-sonnet-latest',
  ANTHROPIC_DEFAULT_HAIKU_MODEL: '~anthropic/claude-haiku-latest',
}

/**
 * Credentials the agent's own tools need, as opposed to the CLI's.
 *
 * The gateway key is useful to skills regardless of which model the
 * conversation runs on: generating an image is an HTTP call to OpenRouter's
 * /v1/images, and wanting one while chatting to Claude is entirely normal. So
 * this is set whenever a key exists, not only on gateway turns.
 *
 * Never with MODEL_GATEWAY_URL: the key is not here, and the base URL is not
 * OpenRouter's.
 */
function agentCredentials(): Record<string, string> {
  const { baseUrl, authToken } = providerConfig()
  // Match the host, not the whole URL: an anchored pattern never fires against
  // "https://openrouter.ai/api", because the character before the host is a
  // slash from the scheme.
  let host = ''
  try {
    host = baseUrl ? new URL(baseUrl).hostname : ''
  } catch {
    host = ''
  }
  const isOpenRouter = host === 'openrouter.ai' || host.endsWith('.openrouter.ai')
  return isOpenRouter && authToken
    ? { OPENROUTER_API_KEY: authToken }
    : { OPENROUTER_API_KEY: '' }
}

export function providerEnv(model?: string | null): Record<string, string> {
  const { baseUrl, authToken } = providerConfig()
  if (baseUrl && isGatewayModel(model)) {
    return {
      ANTHROPIC_BASE_URL: baseUrl,
      ...(authToken ? { ANTHROPIC_AUTH_TOKEN: authToken } : {}),
      // Blanked, not set to the key. OpenRouter's guide is explicit: the token
      // goes in ANTHROPIC_AUTH_TOKEN and ANTHROPIC_API_KEY must be empty, or
      // the two conflict.
      ANTHROPIC_API_KEY: '',
      CLAUDE_CODE_OAUTH_TOKEN: '',
      ...GATEWAY_ROLE_MODELS,
      ...agentCredentials(),
    }
  }
  const oauth = claudeOauthToken()
  return {
    ...(oauth ? { CLAUDE_CODE_OAUTH_TOKEN: oauth } : {}),
    ANTHROPIC_BASE_URL: MODEL_GATEWAY_URL ? `${MODEL_GATEWAY_URL}/claude` : '',
    ANTHROPIC_AUTH_TOKEN: '',
    ANTHROPIC_API_KEY: '',
    // Cleared so a gateway's role pins can't follow a conversation back to the
    // Anthropic route, where those ids mean nothing.
    ...Object.fromEntries(Object.keys(GATEWAY_ROLE_MODELS).map((k) => [k, ''])),
    ...agentCredentials(),
  }
}

// Constant-time comparison for the Bearer secret check.
export function secureEquals(a: string, b: string): boolean {
  const ab = Buffer.from(a)
  const bb = Buffer.from(b)
  if (ab.length !== bb.length) {
    timingSafeEqual(ab, ab)
    return false
  }
  return timingSafeEqual(ab, bb)
}

// Back-fill the Claude OAuth token from the persisted secrets file when it is
// not already in the environment. Read fresh (not cached) so a token saved via
// the onboarding flow is usable immediately, without a container restart.
export function claudeOauthToken(): string | undefined {
  if (process.env.CLAUDE_CODE_OAUTH_TOKEN)
    return process.env.CLAUDE_CODE_OAUTH_TOKEN
  try {
    if (MODEL_GATEWAY_URL) return readCredentials().claudeConnected ? PLACEHOLDER : undefined
    return (
      readCredentials().claudeOauthToken ||
      undefined
    )
  } catch {
    return undefined
  }
}
