// HTTP/SSE client for the engine service — session API.
//
// The engine is a separate container that keeps one persistent `claude`
// process per conversation and feeds it user messages over stdin, so:
//   - sendMessage() never refuses a busy conversation — mid-turn messages are
//     steered/queued by the CLI itself
//   - streamConversation() spans turns; it ends only when the session closes
//   - interruptConversation() is a soft cancel (control protocol), the session
//     and its warm context survive

import type { EffortLevel } from './types.js'
import { config } from './config.js'
import { concreteModel, defaultSubagentModel, GATEWAY_DEFAULT_MODEL, LATEST } from './models.js'
import { OPENROUTER_URL, type AccessKind } from './model-access.js'
import { MODEL_GATEWAY } from './secrets.js'

// The engine authenticates every request against the shared internal secret
// (it runs arbitrary Claude prompts, so it must reject unknown callers).
const authHeader = (): Record<string, string> => ({
  Authorization: `Bearer ${config.internalSecret}`,
})

export type ClaudeEvent =
  | { type: 'thinking' }
  | { type: 'tool'; name: string; group?: number }
  // Main-loop narration and summarized reasoning — persisted, but shown rather
  // than collapsed with the tool steps. See the engine's shared.ts.
  | { type: 'note'; text: string; group?: number }
  | { type: 'chunk'; text: string; group?: number }
  // Live-only, never persisted: partial answer text for a turn in progress.
  // Forwarded to SSE and dropped at the turn boundary — the `chunk`/`done` pair
  // is the durable record. See shared.ts in the engine for the full contract.
  | { type: 'delta'; text: string }
  // pending: the turn ended but background subagents are still running — a
  // wake-up turn will follow, so the conversation isn't actually finished.
  | { type: 'done'; result: string; sessionId: string | null; pending?: boolean }
  | { type: 'error'; message: string }
  // Context fill after a main-loop assistant message, for the top-bar gauge.
  // contextWindow is null when the engine doesn't know it — stored and shown
  // as-is, never backfilled from a previous model's value.
  | { type: 'usage'; contextTokens: number; contextWindow: number | null }
  // The turn is parked on a question (AskUserQuestion) or a permission prompt
  // until someone answers through answerPrompt(). Replayed on re-attach.
  | {
      type: 'ask'
      requestId: string
      toolName: string
      toolUseId: string | null
      input: Record<string, unknown>
    }
  | { type: 'ask_done'; requestId: string; outcome: 'answered' | 'withdrawn' }

const ENGINE_URL = process.env.ENGINE_URL || 'http://engine:3010'

// ── sendMessage ──────────────────────────────────────────────────────────────

export interface SendMessageOptions {
  prompt: string
  sessionId: string | null
  conversationId: string
  model?: string
  effort?: EffortLevel
  envVars?: Record<string, string>
  // One-shot sessions (title generation) close after the first result instead
  // of lingering until the idle reaper gets them.
  oneShot?: boolean
}

/**
 * What the engine needs to spawn a session. Shared by /message and /warm: the
 * environment is fixed at spawn, so a warmed session must be spawned exactly
 * as the message would have spawned it.
 */
function sessionBody<T extends Omit<SendMessageOptions, 'prompt'>>(opts: T) {
  return {
    ...opts,
    // Every turn reaches the engine through here — chat, routines, titles — so
    // this is where a stored class (`opus`) becomes the model that runs.
    model: opts.model ? concreteModel(opts.model) : undefined,
    // 'default' means no --effort flag at all: the model decides.
    effort: opts.effort === 'high' ? 'high' : undefined,
    // Subagents run on a cheaper model than the main loop (see models.ts), on
    // the same provider as the turn itself. The engine forwards envVars into
    // the claude process environment.
    envVars: {
      CLAUDE_CODE_SUBAGENT_MODEL: defaultSubagentModel(opts.model),
      ...opts.envVars,
    },
  }
}

/**
 * Spawn the conversation's session ahead of its next message, so the CLI's
 * start and the transcript resume aren't paid after the person hits send. Best
 * effort: the engine skips it at its session cap and leaves a live session
 * alone, and a failure here only means the message pays the cold start.
 */
export async function warmSession(
  opts: Omit<SendMessageOptions, 'prompt' | 'oneShot'>,
): Promise<'existing' | 'started' | 'skipped'> {
  const res = await fetch(`${ENGINE_URL}/warm`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeader() },
    body: JSON.stringify(sessionBody(opts)),
  })
  if (!res.ok) throw new Error(`engine /warm failed: ${res.status}`)
  return ((await res.json()) as { state: 'existing' | 'started' | 'skipped' }).state
}

/**
 * Feed a user message into the conversation's persistent session (the engine
 * spawns it on first use). Returns whether the session was already busy — in
 * that case the message was steered/queued into the running turn.
 */
export async function sendMessage(
  opts: SendMessageOptions,
): Promise<{ queued: boolean }> {
  const res = await fetch(`${ENGINE_URL}/message`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeader() },
    body: JSON.stringify(sessionBody(opts)),
  })
  if (!res.ok) {
    const text = await res.text().catch(() => '')
    throw new Error(`engine /message failed: ${res.status} ${text}`)
  }
  return (await res.json()) as { queued: boolean }
}

// ── streamConversation ───────────────────────────────────────────────────────

export interface StreamHandle {
  cancel: () => void
}

/**
 * Subscribe to a conversation's event stream (current-turn replay + live).
 * `onEnd` fires when the stream terminates server-side — session closed
 * (idle reap, process exit) — NOT on every done event. The caller should drop its attach guard there.
 */
export function streamConversation(
  conversationId: string,
  onEvent: (event: ClaudeEvent) => void,
  onEnd?: () => void,
): StreamHandle {
  const controller = new AbortController()
  let closed = false

  const finish = () => {
    if (closed) return
    closed = true
    controller.abort()
    onEnd?.()
  }

  ;(async () => {
    try {
      const res = await fetch(`${ENGINE_URL}/stream/${conversationId}`, {
        signal: controller.signal,
        headers: authHeader(),
      })
      if (!res.ok || !res.body) {
        if (!closed) {
          onEvent({ type: 'error', message: `engine /stream failed: ${res.status}` })
        }
        finish()
        return
      }

      const reader = res.body.getReader()
      const decoder = new TextDecoder()
      let buf = ''

      while (!closed) {
        const { done, value } = await reader.read()
        if (done) break
        buf += decoder.decode(value, { stream: true })

        // SSE frames are separated by a blank line
        let idx: number
        while ((idx = buf.indexOf('\n\n')) !== -1) {
          const frame = buf.slice(0, idx)
          buf = buf.slice(idx + 2)

          const dataLines = frame
            .split('\n')
            .filter((l) => l.startsWith('data:'))
            .map((l) => l.slice(5).trimStart())
          if (dataLines.length === 0) continue
          const payload = dataLines.join('\n')

          try {
            const ev = JSON.parse(payload) as ClaudeEvent | { type: 'end' }
            if (ev.type === 'end') {
              finish()
              return
            }
            onEvent(ev)
          } catch {
            // non-JSON frame (heartbeat comments already filtered above), ignore
          }
        }
      }
      finish()
    } catch (err: any) {
      if (!closed && err.name !== 'AbortError') {
        console.error('[engine client] stream error:', err)
        onEvent({
          type: 'error',
          message: `stream connection lost: ${err.message ?? err}`,
        })
      }
      finish()
    }
  })()

  return { cancel: finish }
}

// ── invokeAndWait ────────────────────────────────────────────────────────────

// Promise-based one-shot: send a message and resolve with the final result
// string. Used by generateTitle() with a synthetic conversationId, so its
// short-lived session never collides with the real conversation's. Errors
// resolve to an empty string.
export function invokeAndWait(opts: SendMessageOptions): Promise<string> {
  return new Promise((resolve) => {
    let accumulated = ''
    let settled = false
    const settle = (value: string) => {
      if (settled) return
      settled = true
      resolve(value)
    }
    sendMessage({ ...opts, oneShot: true })
      .then(() => {
        const handle = streamConversation(
          opts.conversationId,
          (ev) => {
            if (ev.type === 'chunk') accumulated += ev.text
            if (ev.type === 'done') {
              settle(ev.result || accumulated || '')
              handle.cancel()
            }
            if (ev.type === 'error') {
              settle(accumulated || '')
              handle.cancel()
            }
          },
          () => settle(accumulated || ''),
        )
      })
      .catch((err) => {
        console.error('[engine client] invokeAndWait error:', err)
        settle('')
      })
  })
}

// ── interrupt ────────────────────────────────────────────────────────────────

/**
 * Stop the conversation's current work: a soft interrupt — context survives,
 * the next message continues warm.
 */
export async function interruptConversation(conversationId: string): Promise<void> {
  await fetch(`${ENGINE_URL}/cancel/${conversationId}`, {
    method: 'POST',
    headers: authHeader(),
  }).catch((err) => {
    console.error('[engine client] interrupt failed:', err)
  })
}

// ── answerPrompt ─────────────────────────────────────────────────────────────

export type PromptAnswer =
  | { behavior: 'allow'; updatedInput?: Record<string, unknown> }
  | { behavior: 'deny'; message?: string }

/**
 * Answer a parked prompt on `sessionKey` (a run's key or a conversation id).
 * `gone` means the engine has nothing by that request id — the session died,
 * the prompt was withdrawn, or it was answered already — and nothing will ever
 * consume an answer: the caller should drop the pending state.
 */
export async function answerPrompt(
  sessionKey: string,
  requestId: string,
  answer: PromptAnswer,
): Promise<{ ok: true } | { ok: false; gone: boolean; error: string }> {
  try {
    const res = await fetch(`${ENGINE_URL}/answer/${sessionKey}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeader() },
      body: JSON.stringify({ requestId, ...answer }),
    })
    if (res.ok) return { ok: true }
    const text = await res.text().catch(() => '')
    return { ok: false, gone: res.status === 404, error: `engine /answer failed: ${res.status} ${text}` }
  } catch (err: any) {
    return { ok: false, gone: false, error: `could not reach engine: ${err?.message ?? err}` }
  }
}

// ── isRunning / status ───────────────────────────────────────────────────────

export async function isRunning(conversationId: string): Promise<boolean> {
  try {
    const res = await fetch(`${ENGINE_URL}/running/${conversationId}`, {
      headers: authHeader(),
    })
    if (!res.ok) return false
    const data = (await res.json()) as { running: boolean }
    return data.running
  } catch (err) {
    console.error('[engine client] isRunning failed:', err)
    return false
  }
}

/**
 * Ask the engine to actually run `claude` with a candidate credential set.
 * Format checks can't tell a valid token from an expired one — only a real
 * round-trip can, and that is exactly the failure that otherwise bricks an
 * instance with no way to correct it from the UI.
 */
export async function verifyConnection(kind: AccessKind, key: string): Promise<{ ok: boolean; error?: string }> {
  if (kind === 'claude-api-key') return verifyClaudeApiKey(key)
  if (MODEL_GATEWAY) return verifyKey(kind, key)
  try {
    const res = await fetch(`${ENGINE_URL}/verify-connection`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeader() },
      body: JSON.stringify({ kind, key }),
    })
    if (!res.ok) {
      return { ok: false, error: `engine returned ${res.status}` }
    }
    return (await res.json()) as { ok: boolean; error?: string }
  } catch (err: any) {
    return { ok: false, error: `could not reach engine: ${err?.message ?? err}` }
  }
}

/**
 * A Claude API key is tested from here on every install: listing models needs a
 * valid key and costs nothing, where a CLI turn would be billed. Only what
 * Anthropic refuses is a wrong key; anything else says nothing about it.
 */
async function verifyClaudeApiKey(key: string): Promise<{ ok: boolean; error?: string }> {
  // Another kind of key (a subscription token, an admin key), or a bad paste.
  if (!/^sk-ant-api[\w-]+$/.test(key)) {
    return { ok: false, error: 'This is not a Claude API key: they start with sk-ant-api.' }
  }
  let res: Response
  try {
    res = await fetch('https://api.anthropic.com/v1/models?limit=1', {
      headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01' },
      redirect: 'manual',
      signal: AbortSignal.timeout(45_000),
    })
  } catch (err: any) {
    return { ok: false, error: `Could not reach api.anthropic.com, so the key was not checked: ${err?.cause?.message ?? err?.message ?? err}` }
  }
  if (res.ok) return { ok: true }
  const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null
  const answer = `${res.status} ${body?.error?.message ?? ''}`.trim().slice(0, 500)
  return res.status === 401 || res.status === 403
    ? { ok: false, error: `Anthropic refused this key (${answer}).` }
    : { ok: false, error: `Anthropic could not check the key (${answer}). Try again later.` }
}

/**
 * The same as the engine's test, from here, for account stacks: a key on trial must not reach the
 * engine any more than a saved one. One request rather than a CLI turn. For
 * Claude, a token count: free, and accepted from a subscription token. For
 * OpenRouter, a very short message: it lists its models to anyone, so that
 * would prove nothing about the key.
 */
async function verifyKey(kind: AccessKind, key: string): Promise<{ ok: boolean; error?: string }> {
  const messages = [{ role: 'user', content: 'Reply with the single word: ok' }]
  const [url, payload] = kind === 'openrouter'
    ? [`${OPENROUTER_URL}/v1/messages`, { model: GATEWAY_DEFAULT_MODEL, max_tokens: 16, messages }]
    : ['https://api.anthropic.com/v1/messages/count_tokens', { model: LATEST.haiku, messages }]
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${key}`,
        'anthropic-version': '2023-06-01',
        ...(kind === 'openrouter' ? {} : { 'anthropic-beta': 'oauth-2025-04-20' }),
      },
      body: JSON.stringify(payload),
      redirect: 'manual',
      signal: AbortSignal.timeout(45_000),
    })
    const text = await res.text()
    if (res.ok) return { ok: true }
    let message = ''
    try {
      message = JSON.parse(text).error?.message ?? ''
    } catch { /* not an API's answer */ }
    return { ok: false, error: `${res.status} ${message}`.trim().slice(0, 500) }
  } catch (err: any) {
    return { ok: false, error: `Could not reach ${new URL(url).host}: ${err?.cause?.message ?? err?.message ?? err}` }
  }
}

/**
 * Close idle sessions so the next turn picks up changed provider config. Busy
 * conversations keep their current process (and old config) until their turn
 * ends; they come back in `busy` so the UI can say so.
 */
export async function recycleSessions(): Promise<{ recycled: string[]; busy: string[] }> {
  try {
    const res = await fetch(`${ENGINE_URL}/recycle`, {
      method: 'POST',
      headers: authHeader(),
    })
    if (!res.ok) return { recycled: [], busy: [] }
    return (await res.json()) as { recycled: string[]; busy: string[] }
  } catch (err) {
    console.error('[engine client] recycle failed:', err)
    return { recycled: [], busy: [] }
  }
}

export interface SlashCommand {
  name: string
  description: string
  argumentHint: string
  builtin: boolean
}

/**
 * The slash commands a chat can run — the same for every model, since every
 * provider runs the same CLI. Empty when the engine cannot say: the `/` menu
 * then shows nothing, and a typed command still goes through.
 */
export async function listCommands(): Promise<SlashCommand[]> {
  try {
    const res = await fetch(`${ENGINE_URL}/commands`, { headers: authHeader() })
    if (!res.ok) return []
    return ((await res.json()) as { commands?: SlashCommand[] }).commands ?? []
  } catch (err) {
    console.error('[engine client] commands failed:', err)
    return []
  }
}

export async function listBusyConversations(): Promise<string[]> {
  return (await engineStatus())?.busy ?? []
}

/**
 * The engine's view of what is alive: which session keys are mid-turn (a turn
 * parked on a question counts). Null when the engine cannot be reached —
 * distinct from "nothing is running".
 */
export async function engineStatus(): Promise<{ busy: string[] } | null> {
  try {
    const res = await fetch(`${ENGINE_URL}/status`, { headers: authHeader() })
    if (!res.ok) return null
    const data = (await res.json()) as {
      conversations?: Array<{ conversationId: string; busy: boolean }>
    }
    return {
      busy: (data.conversations ?? []).filter((c) => c.busy).map((c) => c.conversationId),
    }
  } catch (err) {
    console.error('[engine client] status failed:', err)
    return null
  }
}

/**
 * Fork a Claude session: a new session holding a copy of its transcript, for a
 * thread that starts from where a conversation is. Null when the engine could
 * not (no such transcript any more) — the thread then starts fresh.
 */
export async function forkEngineSession(sessionId: string): Promise<string | null> {
  try {
    const res = await fetch(`${ENGINE_URL}/fork`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeader() },
      body: JSON.stringify({ sessionId }),
    })
    if (!res.ok) {
      console.warn(`[engine] fork of ${sessionId} failed: ${res.status} ${await res.text()}`)
      return null
    }
    const { sessionId: forked } = (await res.json()) as { sessionId?: string }
    return forked ?? null
  } catch (err) {
    console.warn('[engine] fork failed:', err)
    return null
  }
}
