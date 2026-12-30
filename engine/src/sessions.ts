// Persistent Claude sessions — one long-lived Agent SDK `query()` per
// conversation, fed user messages through an input queue.
//
// The SDK runs the `claude` CLI it ships with and owns the protocol:
// framing, permission prompts, interrupts. Messages sent mid-turn reach the CLI
// immediately (it steers or queues them), background subagents survive between
// turns, and model/effort changes apply in place.
//
// A session dies when: it has been idle past ENGINE_IDLE_TTL_MS, the oldest
// idle one is evicted to respect ENGINE_MAX_SESSIONS, the conversation crosses
// to another model access (credentials are per process), or the CLI
// exits. The claude session id is persisted by the backend after every turn,
// so any death is recoverable — the next message simply resumes.

import { randomUUID } from 'crypto'
import { chmodSync, closeSync, existsSync, fstatSync, openSync, readFileSync, readSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  createSdkMcpServer,
  query,
  tool,
  type EffortLevel,
  type PermissionResult,
  type Query,
  type SDKMessage,
  type SDKUserMessage,
} from '@anthropic-ai/claude-agent-sdk'
import { z } from 'zod'
import { recordLatency } from './latency.js'
import {
  type ClaudeEvent,
  WORKSPACE_DIR,
  MAX_EVENTS,
  internalSecret,
  providerEnv,
  accessOf,
  oneMcpServer,
} from './shared.js'
import type { AccessKind } from './model-access.js'

export type SessionEvent = ClaudeEvent | { type: 'end' }

/**
 * A prompt the CLI parked its turn on, waiting for the person: a question it
 * asked on purpose (AskUserQuestion) or a tool call its permission rules would
 * not decide alone. Answered through answerSession(); until then the turn is
 * suspended and the session counts as busy.
 */
export interface PendingAsk {
  requestId: string
  toolName: string
  toolUseId: string | null
  input: Record<string, unknown>
  askedAt: number
}

/**
 * The SDK pulls user messages from an async iterable; we push them as they
 * arrive over HTTP. Ending it closes the CLI's stdin — a graceful exit.
 */
class InputQueue implements AsyncIterable<SDKUserMessage> {
  private items: SDKUserMessage[] = []
  private wake: (() => void) | null = null
  private ended = false

  push(text: string): void {
    if (this.ended) return
    this.items.push({
      type: 'user',
      message: { role: 'user', content: [{ type: 'text', text }] },
      parent_tool_use_id: null,
    })
    this.wake?.()
  }

  end(): void {
    this.ended = true
    this.wake?.()
  }

  async *[Symbol.asyncIterator](): AsyncIterator<SDKUserMessage> {
    for (;;) {
      const item = this.items.shift()
      if (item) yield item
      else if (this.ended) return
      else await new Promise<void>((r) => (this.wake = r))
    }
  }
}

export interface Session {
  conversationId: string
  query: Query
  input: InputQueue
  // busy = a turn is in flight (user message written, result not yet seen)
  status: 'busy' | 'idle'
  // Claude session id, stable for the lifetime of the process. Captured from
  // the init event; reported to the backend on every done event.
  claudeSessionId: string | null
  // Current-turn ring buffer, cleared at each idle→busy transition so a
  // reconnecting subscriber replays only the turn in progress.
  events: ClaudeEvent[]
  subscribers: Set<(ev: SessionEvent) => void>
  model?: string
  // The model access its credentials are for, fixed at spawn.
  access: AccessKind
  effort?: string
  envVars?: Record<string, string>
  startedAt: number
  lastActivityAt: number
  // User texts written since spawn but not yet answered by a result — replayed
  // if --resume points at a session the CLI no longer knows about.
  unanswered: string[]
  allowResumeRetry: boolean
  // Prompts the CLI is waiting on, oldest first. Usually empty or one; several
  // when the model called more than one gated tool in the same message.
  pending: PendingAsk[]
  // How each pending prompt gets its answer back to the SDK's canUseTool.
  resolvers: Map<string, (r: PermissionResult) => void>
  // In-place model/effort switches in flight; user messages wait on it so
  // they run under the new settings.
  ready: Promise<void>
  // One-shot sessions (title generation, isolated cron/webhook runs) close
  // their input after the first result — or after the wake-up turn, when
  // background subagents were still running.
  oneShot: boolean
  // A graceful close was initiated (reap, eviction, provider change) — the
  // exit handler must not report it as an error.
  closing: boolean
  // The spawn-time config changed during its turn (recycleIdleSessions): the
  // turn finishes on the old one, and the next message gets a new process.
  outdated: boolean
  // Escalation timer armed by interrupt() and graceful closes.
  killTimer: NodeJS.Timeout | null
  stderrTail: string
  // Context window of the model in use, or null while still unknown. Seeded
  // from the model id and confirmed from the result event's modelUsage.
  contextWindow: number | null
  // Last usage figure actually reported, so unchanged ones can be skipped —
  // see recordUsage.
  lastUsage: { tokens: number; window: number | null } | null
  // For the `[latency]` log (see markLatency): when the turn in flight was
  // written, which of its milestones are already logged, how many turns this
  // process has answered (0 = the next one pays the cold start), and whether
  // the CLI's readiness was logged.
  turnStartedAt: number | null
  latencyMarks: Set<string>
  turnsAnswered: number
  readyLogged: boolean
  // Main-loop tool calls in flight (tool_use id → name, start), and the
  // turn's finished ones, for the `[latency] … tool` and `… turn` lines.
  toolStarts: Map<string, { name: string; at: number }>
  turnTools: { count: number; ms: number }
}

// Where the CLI compacts a conversation, whatever the model's own window
// (CLAUDE_CODE_AUTO_COMPACT_WINDOW: the effective window is the smaller of the
// two). Every model call re-reads the whole context, so a chat left to grow
// towards a 1M window costs more per question every day: measured on a long
// design chat, 155 of its 202 calls ran above 190k and made 90% of its cost.
// Past this, the CLI summarises and starts again from the summary; the backend
// then puts the topic brief and dossier memory back (see forgetSeen), and the
// full history stays readable through /internal/conversations/<id>/messages.
// Also what the context meter measures against, since it's the real ceiling.
const AUTO_COMPACT_WINDOW = parseInt(process.env.ENGINE_AUTO_COMPACT_WINDOW || '') || 200_000

// Known context windows, matched on the full model id. Anything not listed
// reports null — the CLI fills it in from the result event, which beats
// guessing. Matching by family name alone would be wrong: `opus` and `sonnet`
// span both 1M ids and the 200k 4.5-and-older ids that the picker no longer
// offers but old conversations still carry in their `model` column.
const MODEL_WINDOWS: [RegExp, number][] = [
  [/^claude-(fable|mythos|opus|sonnet|haiku)-5(-\d+)?$/i, 1_000_000],
  [/^claude-(opus|sonnet)-4-[678]$/i, 1_000_000],
  [/^claude-haiku-4-5/i, 200_000],
]

/**
 * Context window for a model id, or null when we don't recognise it.
 *
 * Seeding this at spawn matters: the CLI only reports the real window on the
 * result event, i.e. AFTER the turn's usage events. Without a seed, every
 * turn-1 reading would carry a placeholder — and since sessions are reaped on
 * idle, conversations that only ever run one turn per session (crons, mail
 * triage) would never get past it. Returning null rather than a default keeps
 * an unknown model from silently reporting against the wrong denominator.
 */
function windowForModel(model?: string): number | null {
  if (!model) return null
  const own = MODEL_WINDOWS.find(([pattern]) => pattern.test(model))?.[1]
  return own ? Math.min(own, AUTO_COMPACT_WINDOW) : null
}

// An hour, the prompt cache's TTL: a session reaped sooner makes the next
// message pay a cold spawn and a transcript resume for a prefix the API would
// still have served from cache. Memory stays bounded by MAX_SESSIONS (a CLI is
// ~250 MB), and idle sessions are what eviction takes first.
const IDLE_TTL_MS = parseInt(process.env.ENGINE_IDLE_TTL_MS || '') || 60 * 60 * 1000
const MAX_SESSIONS = parseInt(process.env.ENGINE_MAX_SESSIONS || '') || 8
// How long an interrupt or graceful close waits before closing the query.
const KILL_GRACE_MS = 8000

const sessions = new Map<string, Session>()

// ── Introspection ────────────────────────────────────────────────────────────

export function getSession(conversationId: string): Session | undefined {
  return sessions.get(conversationId)
}

export function isBusy(conversationId: string): boolean {
  return sessions.get(conversationId)?.status === 'busy'
}

export function listSessions(): Array<{
  conversationId: string
  status: 'busy' | 'idle'
  startedAt: number
  lastActivityAt: number
  model?: string
  pending: PendingAsk[]
}> {
  return [...sessions.values()].map((s) => ({
    conversationId: s.conversationId,
    status: s.status,
    startedAt: s.startedAt,
    lastActivityAt: s.lastActivityAt,
    model: s.model,
    pending: s.pending,
  }))
}

// ── Events ───────────────────────────────────────────────────────────────────

function pushEvent(sess: Session, event: ClaudeEvent): void {
  sess.events.push(event)
  if (sess.events.length > MAX_EVENTS) sess.events.shift()
  emit(sess, event)
}

function emit(sess: Session, event: SessionEvent): void {
  for (const sub of sess.subscribers) {
    try {
      sub(event)
    } catch (err) {
      console.error('[session] subscriber error:', err)
    }
  }
}

// ── Lifecycle ────────────────────────────────────────────────────────────────

export interface EnsureOptions {
  conversationId: string
  // claude session id persisted by the backend, used for --resume on spawn.
  resumeSessionId?: string | null
  model?: string
  effort?: string
  envVars?: Record<string, string>
  oneShot?: boolean
  // Respawn only: the replaced session's subscriber set, adopted by reference
  // so open SSE streams survive the swap (see ensureSession).
  inheritSubscribers?: Set<(ev: SessionEvent) => void>
}

/**
 * The effort actually sent for a model. The backend sends 'high' when the
 * chat's "Think hard" switch is on, nothing otherwise — the model's own
 * default. Haiku before 5 uses classic extended thinking rather than adaptive
 * effort and errors if an effort is set, so it never gets one.
 */
function effortFor(model?: string, effort?: string): EffortLevel | undefined {
  if (!effort || /haiku(?!-[5-9])/i.test(model ?? '')) return undefined
  return effort as EffortLevel
}

export function ensureSession(opts: EnsureOptions): Session {
  const existing = sessions.get(opts.conversationId)
  if (!existing) return createSession(opts)
  // On its way out (one-shot done, reaped, evicted): its input is closed, so a
  // message written to it would vanish. Replace it; open streams follow.
  retireOutdated(existing)
  if (existing.closing) return createSession({ ...opts, inheritSubscribers: existing.subscribers })

  const model = opts.model ?? existing.model
  const modelChanged = model !== existing.model
  const effortChanged =
    effortFor(model, opts.effort) !== effortFor(existing.model, existing.effort)
  if (!modelChanged && !effortChanged) return existing

  // Crossing to another model access can't happen in place: the
  // credentials are the CLI's environment, fixed at spawn. Nor can the
  // transcript follow — the CLI references the previous response's message id,
  // and the new side never issued it ("previous_message_id must be the id
  // from a prior /v1/messages response"). So such a switch starts a fresh
  // CLI session. Jarvis keeps its own message history either way, so the
  // conversation is intact on screen; what is lost is the CLI's own context
  // carry-over.
  if (accessOf(model) !== existing.access) {
    console.log(`[session] ${opts.conversationId}: model access changed, starting a fresh session`)
    closeSession(existing, { graceful: false })
    // Hand the subscriber SET ITSELF (not a copy) to the replacement. The
    // backend attaches once per conversation and only re-attaches when the
    // stream emits `end` — which a respawn deliberately doesn't, since the
    // conversation lives on. Giving the new session a fresh empty set would
    // strand that subscriber on the dead object and silently drop every event
    // of the turn that triggered the respawn, and of every turn after it.
    // Sharing the reference also keeps the SSE handler's own
    // `subscribers.delete(handler)` cleanup pointing at the live set.
    return createSession({
      ...opts,
      resumeSessionId: null,
      inheritSubscribers: existing.subscribers,
    })
  }

  // Same access: switch in place — the process, its context and any
  // background subagents all survive.
  console.log(`[session] ${opts.conversationId}: switching to ${model ?? 'default'} / effort ${effortFor(model, opts.effort) ?? 'default'}`)
  existing.model = model
  existing.effort = opts.effort
  if (modelChanged) {
    existing.contextWindow = windowForModel(model)
    existing.lastUsage = null
  }
  const q = existing.query
  existing.ready = existing.ready
    .then(async () => {
      if (modelChanged) await q.setModel(model)
      if (effortChanged) await q.applyFlagSettings({ effortLevel: effortFor(model, opts.effort) ?? null })
    })
    .catch((err) => {
      console.error(`[session] ${opts.conversationId}: model/effort switch failed:`, err)
      pushEvent(existing, { type: 'error', message: `Couldn't switch model: ${err?.message ?? err}` })
    })
  return existing
}

function createSession(opts: EnsureOptions): Session {
  // Respect the session cap by evicting the stalest idle session. Busy
  // sessions are never evicted — going over the cap beats killing live work.
  if (sessions.size >= MAX_SESSIONS) {
    const idle = [...sessions.values()]
      .filter((s) => s.status === 'idle')
      .sort((a, b) => a.lastActivityAt - b.lastActivityAt)[0]
    if (idle) {
      console.log(`[session] evicting idle ${idle.conversationId} (cap ${MAX_SESSIONS})`)
      closeSession(idle, { graceful: true })
    }
  }

  const sess: Session = {
    conversationId: opts.conversationId,
    query: null as unknown as Query,
    input: null as unknown as InputQueue,
    status: 'idle',
    claudeSessionId: opts.resumeSessionId ?? null,
    events: [],
    subscribers: opts.inheritSubscribers ?? new Set(),
    model: opts.model,
    access: accessOf(opts.model),
    effort: opts.effort,
    envVars: opts.envVars,
    startedAt: Date.now(),
    lastActivityAt: Date.now(),
    unanswered: [],
    allowResumeRetry: true,
    pending: [],
    resolvers: new Map(),
    ready: Promise.resolve(),
    oneShot: opts.oneShot ?? false,
    closing: false,
    outdated: false,
    killTimer: null,
    stderrTail: '',
    contextWindow: windowForModel(opts.model),
    lastUsage: null,
    turnStartedAt: null,
    latencyMarks: new Set(),
    turnsAnswered: 0,
    readyLogged: false,
    toolStarts: new Map(),
    turnTools: { count: 0, ms: 0 },
  }
  sessions.set(sess.conversationId, sess)
  startQuery(sess, opts.resumeSessionId ?? null)
  return sess
}

/**
 * Spawn a conversation's session ahead of its next message, so the CLI's
 * start, its MCP connections and the transcript resume happen while the person
 * is still reading or typing rather than after they hit send.
 *
 * Never at the expense of another conversation: an existing session is left as
 * it is (the message itself applies any model switch), and at the cap nothing
 * is spawned rather than evicting someone's idle session for a maybe.
 */
export function warmSession(opts: EnsureOptions): 'existing' | 'started' | 'skipped' {
  const existing = sessions.get(opts.conversationId)
  if (existing) retireOutdated(existing)
  if (existing && !existing.closing) return 'existing'
  if (sessions.size >= MAX_SESSIONS) return 'skipped'
  console.log(`[session] ${opts.conversationId}: warming`)
  createSession(existing ? { ...opts, inheritSubscribers: existing.subscribers } : opts)
  return 'started'
}

/**
 * The provider id of the last real answer in a transcript, or null.
 *
 * Skips the CLI's `<synthetic>` entries — its own "API Error …" / "No response
 * requested" placeholders, which carry a plain uuid and say nothing about who
 * answered. They are also exactly what a wedged conversation accumulates, so
 * reading them would hide the very crossing this looks for.
 */
function lastAnswerId(sessionId: string): string | null {
  const projects = `${process.env.CLAUDE_CONFIG_DIR || '/jarvis/agent'}/projects`
  // The CLI keys a project dir by its cwd with the separators flattened:
  // /jarvis/agent/workspace → -jarvis-agent-workspace.
  const path = `${projects}/${WORKSPACE_DIR.replace(/\//g, '-')}/${sessionId}.jsonl`
  if (!existsSync(path)) return null
  // This runs on the engine's event loop before every resume, and transcripts
  // reach tens of MB. The answer is nearly always in the last few lines, so
  // read the tail first and the whole file only when the tail has none.
  try {
    return lastAnswerIn(readTail(path, TRANSCRIPT_TAIL_BYTES)) ?? lastAnswerIn(readFileSync(path, 'utf8'))
  } catch (err) {
    console.error(`[session] could not read transcript ${path}:`, err)
    return null
  }
}

const TRANSCRIPT_TAIL_BYTES = 512 * 1024

/** The last `bytes` of a file. Its first line may be cut — a cut line fails JSON.parse and is skipped. */
function readTail(path: string, bytes: number): string {
  const fd = openSync(path, 'r')
  try {
    const size = fstatSync(fd).size
    const length = Math.min(size, bytes)
    const buf = Buffer.alloc(length)
    readSync(fd, buf, 0, length, size - length)
    return buf.toString('utf8')
  } finally {
    closeSync(fd)
  }
}

function lastAnswerIn(text: string): string | null {
  const lines = text.split('\n')
  // From the end: the first real assistant message wins, so the scan stops
  // within a few lines on a healthy transcript.
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].includes('"assistant"')) continue
    let entry: any
    try {
      entry = JSON.parse(lines[i])
    } catch {
      continue
    }
    const msg = entry?.message
    if (msg?.role !== 'assistant' || !msg.id || msg.model === '<synthetic>') continue
    return String(msg.id)
  }
  return null
}

/**
 * Whether a transcript can be handed to `--resume` while running `model`.
 *
 * The CLI cites the previous answer's message id on the next request
 * (`diagnostics.previous_message_id`), and a provider only accepts ids it
 * issued itself: Anthropic wants `msg_…`, OpenRouter issues its own shape
 * (`gen-…`). A transcript whose last answer came from the other
 * side is therefore unresumable — every turn dies with "previous_message_id
 * must be the `id` from a prior /v1/messages response".
 *
 * ensureSession already refuses to resume across a live model switch, but the
 * crossing outlives the process: it is baked into the file on disk. A cold
 * session rebuilt from the backend's stored id resumes it again and wedges the
 * conversation for good — which is what happened to a conversation whose cron
 * ran it on an OpenRouter model back when crons shared the conversation's session.
 * The conversation's own model never changed, so no switch guard could see it.
 * Reading the transcript is the only way to know. It tells Anthropic from the
 * rest, not one kind of Claude access from another.
 */
function resumableUnder(sessionId: string, model?: string): boolean {
  const id = lastAnswerId(sessionId)
  // Nothing to cite (fresh or unreadable transcript): let the CLI decide.
  if (!id) return true
  const fromAnthropic: AccessKind[] = ['claude-subscription', 'claude-api-key']
  return id.startsWith('msg_') === fromAnthropic.includes(accessOf(model))
}

/**
 * The `--mcp-config` value for a spawn: the agent's mcp.json as is, or — when
 * One is plugged in — that file's servers plus `one`, written to a 0600 file
 * whose path is passed. Never inlined as JSON: the config carries the One key,
 * and a command line is readable by every process in the container (`ps`).
 * Null when there is nothing to load.
 */
const ONE_MCP_CONFIG = join(tmpdir(), 'jarvis-mcp-one.json')

function mcpConfigArg(path: string): string | null {
  const one = oneMcpServer()
  if (!one) return existsSync(path) ? path : null
  let servers: Record<string, unknown> = {}
  try {
    servers = JSON.parse(readFileSync(path, 'utf8')).mcpServers ?? {}
  } catch {
    // No mcp.json (or unreadable): One alone.
  }
  // Rewritten per spawn so a changed key or mcp.json applies at once.
  writeFileSync(ONE_MCP_CONFIG, JSON.stringify({ mcpServers: { ...servers, one: { type: 'stdio', ...one } } }), { mode: 0o600 })
  chmodSync(ONE_MCP_CONFIG, 0o600)
  return ONE_MCP_CONFIG
}

const UNUSED_HARNESS_TOOLS = [
  'ScheduleWakeup', 'ReportFindings', 'ShareOnboardingGuide', 'Workflow', 'ListAgents',
  'SendMessage', 'CronCreate', 'CronDelete', 'CronList', 'EnterPlanMode', 'ExitPlanMode',
  'EnterWorktree', 'ExitWorktree', 'RemoteTrigger', 'DesignSync', 'PushNotification',
  'NotebookEdit',
]

function startQuery(sess: Session, resumeSessionId: string | null): void {
  const BASE_TOOLS = ['Bash', 'Read', 'Write', 'Edit', 'Glob', 'Grep', 'WebSearch', 'WebFetch', 'Skill']
  // mcp__jarvis is in-process (jarvisServer): its review tool asks the person
  // itself, so it is pre-approved — see the note there.
  const MCP_TOOLS = ['mcp__playwright', 'mcp__one', 'mcp__jarvis']

  // Drop a resume the current provider would reject (see resumableUnder). The
  // reassignment matters: the retry in onExit closes over this parameter, and
  // it must not re-resume it either.
  if (resumeSessionId && !resumableUnder(resumeSessionId, sess.model)) {
    console.warn(
      `[session] ${sess.conversationId}: transcript ${resumeSessionId} was last written by another provider — starting fresh`,
    )
    sess.claudeSessionId = null
    resumeSessionId = null
  }

  const mcpConfig = mcpConfigArg(`${process.env.CLAUDE_CONFIG_DIR || '/jarvis/agent'}/mcp.json`)

  // Curate the child env. The agent runs arbitrary Bash and fetches untrusted web
  // pages, so it must not inherit secrets it never needs — a prompt-injected page
  // could otherwise exfiltrate them. Stripped:
  //   JWT_SECRET      — the backend's token-signing key; with it the agent could forge
  //                     a valid token for any user, bypassing login entirely.
  //   ADMIN_PASSWORD/ — the owner's login. No skill needs it: the agent reaches the
  //   ADMIN_EMAIL       backend via INTERNAL_SECRET and writes to services (CopyParty)
  //                     directly with connector credentials, never by logging in.
  const { JWT_SECRET, ADMIN_PASSWORD, ADMIN_EMAIL, ...inheritedEnv } = process.env
  void JWT_SECRET; void ADMIN_PASSWORD; void ADMIN_EMAIL

  const input = new InputQueue()
  sess.input = input
  sess.stderrTail = ''

  console.log(
    `[session] ${sess.conversationId}: starting query (model ${sess.model ?? 'default'}, resume ${resumeSessionId ?? 'none'})`,
  )

  const q = query({
    prompt: input,
    options: {
      cwd: WORKSPACE_DIR,
      // Left unset, the SDK sends an EMPTY system prompt, not Claude Code's.
      systemPrompt: { type: 'preset', preset: 'claude_code' },
      // settingSources unset = load every source, as `claude -p` does.
      allowedTools: [...BASE_TOOLS, ...MCP_TOOLS],
      // Harness tools Jarvis has no use for, out of every request's prompt
      // (docs/token-overhead.md, cut #2): Jarvis has its own routines, so no
      // in-session crons or wake-ups; no plan mode, worktrees or notebooks.
      // Monitor and TaskStop stay — watching a background job is real work.
      disallowedTools: UNUSED_HARNESS_TOOLS,
      // Token-level stream events, or text only lands once a message is done.
      includePartialMessages: true,
      // Permission prompts come to us instead of being denied on the spot.
      // This is what makes AskUserQuestion work: the tool is the prompt, and
      // its answers travel back as updatedInput. It is NOT in allowedTools on
      // purpose — pre-approving it would run the tool with no answers.
      canUseTool: (toolName, toolInput, { signal, toolUseID }) =>
        parkAsk(sess, toolName, toolInput, toolUseID ?? null, signal),
      ...(sess.model ? { model: sess.model } : {}),
      ...(effortFor(sess.model, sess.effort) ? { effort: effortFor(sess.model, sess.effort) } : {}),
      ...(resumeSessionId ? { resume: resumeSessionId } : {}),
      // Inlined by the SDK as a second --mcp-config next to the file below;
      // the CLI merges every one it is given.
      mcpServers: { jarvis: jarvisServer(sess) },
      extraArgs: {
        ...(mcpConfig ? { 'mcp-config': mcpConfig } : {}),
      },
      env: {
        ...inheritedEnv,
        INTERNAL_SECRET: internalSecret() ?? inheritedEnv.INTERNAL_SECRET,
        // Provider credentials, resolved fresh per spawn. Which one depends on
        // the model: a namespaced id (openai/gpt-…) goes to OpenRouter, a bare
        // one to Claude. See shared.ts.
        ...providerEnv(sess.model),
        // With the tools above gone, the Workflow machinery is dead weight in
        // the prompt (token-overhead.md, cut #3). Bundled skills stay: never
        // disable them without this, which inlines Workflow's whole reference.
        CLAUDE_CODE_DISABLE_WORKFLOWS: '1',
        // Compact at 200k rather than near the model's 1M (see AUTO_COMPACT_WINDOW).
        CLAUDE_CODE_AUTO_COMPACT_WINDOW: String(AUTO_COMPACT_WINDOW),
        // Before sess.envVars, so a caller can override it. An isolated run
        // (cron/webhook with inherit_context = 0) keys its session by a
        // throwaway `cron-*`/`hook-*` id, but its output lands in a real
        // conversation — and skills build paths and API calls out of this
        // variable (uploads/, apps/, reading the conversation back). Left as
        // the session key it would point at a conversation that never existed.
        JARVIS_CONVERSATION_ID: sess.conversationId,
        ...sess.envVars,
      },
      stderr: (data) => {
        const text = data.trimEnd()
        sess.stderrTail = (sess.stderrTail + text + '\n').slice(-4000)
        console.error(`[session stderr ${sess.conversationId.slice(0, 8)}]`, text)
      },
    },
  })
  sess.query = q

  const handle = messageHandler(sess)
  ;(async () => {
    let error: unknown = null
    try {
      for await (const msg of q) handle(msg)
    } catch (err) {
      error = err
    }
    onExit(sess, q, resumeSessionId, error)
  })()
}

/** The CLI exited: retry, graceful end, or a failure to report. */
function onExit(sess: Session, q: Query, resumeSessionId: string | null, error: unknown): void {
  const message = error instanceof Error ? error.message : error ? String(error) : null
  console.log(`[session] ${sess.conversationId}: query ended${message ? ` (${message})` : ''}`)
  if (sess.killTimer) {
    clearTimeout(sess.killTimer)
    sess.killTimer = null
  }
  // Withdraw anything still waiting on an answer from the dead process.
  for (const ask of [...sess.pending]) resolveAsk(sess, ask.requestId, 'withdrawn')
  // Replaced by a newer session (provider switch) or query (retry below).
  if (sessions.get(sess.conversationId) !== sess || sess.query !== q) return

  // --resume pointed at a session the CLI no longer has: retry once from
  // scratch and replay the messages that never got an answer.
  const notFound = 'No conversation found with session ID'
  if (
    sess.allowResumeRetry &&
    resumeSessionId &&
    (sess.stderrTail.includes(notFound) || message?.includes(notFound))
  ) {
    console.warn(
      `[session] ${sess.conversationId}: session ${resumeSessionId} not found — retrying fresh`,
    )
    sess.allowResumeRetry = false
    sess.claudeSessionId = null
    startQuery(sess, null)
    for (const text of sess.unanswered) sess.input.push(text)
    return
  }

  if (sess.closing) {
    // Graceful end (reap, eviction, one-shot completion).
    endSession(sess)
    return
  }

  if (sess.status === 'busy') {
    pushEvent(sess, {
      type: 'error',
      message: `Claude exited: ${sess.stderrTail.trim() || message || 'no stderr output'}`,
    })
  }
  endSession(sess)
}

/**
 * Report how full the context is, from an assistant message's usage block.
 *
 * The three input counters are the whole prompt the model just received, split
 * by how it was billed (fresh / cache write / cache read) — so their sum IS the
 * context size at that moment. Deliberately NOT the result event's usage, which
 * aggregates every API call of the turn and would read several times the window
 * on a long tool-heavy turn.
 */
function recordUsage(sess: Session, usage: any): void {
  if (!usage) return
  const contextTokens =
    (usage.input_tokens ?? 0) +
    (usage.cache_read_input_tokens ?? 0) +
    (usage.cache_creation_input_tokens ?? 0)
  // Zeros come from messages the CLI produced without a real API call (error
  // paths, local replies) — reporting them would blank the gauge mid-turn.
  if (contextTokens <= 0) return
  // The prompt is unchanged for most messages of a tool loop, so the same figure
  // arrives over and over — measured at 62 usage events, nearly all identical,
  // in a single turn. Each one costs the backend a conversations UPDATE and an
  // SSE frame for a gauge that didn't move, so only report movement.
  const last = sess.lastUsage
  if (last && last.tokens === contextTokens && last.window === sess.contextWindow) {
    return
  }
  sess.lastUsage = { tokens: contextTokens, window: sess.contextWindow }
  pushEvent(sess, {
    type: 'usage',
    contextTokens,
    contextWindow: sess.contextWindow,
  })
}

/**
 * Human-readable label for a tool call, for the activity trail.
 *
 * The generic `Using <ToolName>...` fallback this replaces was near-useless in
 * the UI: "Using Skill..." says nothing about *which* skill, and the tools that
 * hit the fallback (Skill, Task, WebSearch, WebFetch, MCP) are exactly the ones
 * whose input carries the interesting part. Tools that pass an explicit
 * `description` keep it — the model wrote it for a reader.
 */
function toolLabel(name: string, input: any): string {
  if (input?.description) return input.description

  // Read by the person next to the loader, so plain words, not tool names:
  // "Browsing the web", not "playwright: browser navigate".
  switch (name) {
    case 'Skill':
      return input?.skill ? `Using ${String(input.skill).replace(/[-_]/g, ' ')}` : 'Working on it'
    case 'Task':
    case 'Agent':
      return 'Working on it in the background'
    case 'WebSearch':
      return input?.query ? `Searching: ${input.query}` : 'Searching the web'
    case 'WebFetch':
      return input?.url ? `Reading ${hostOf(input.url)}` : 'Reading a page'
    case 'TodoWrite':
      return 'Planning the steps'
  }

  if (name === REVIEW_TOOL) return input?.note ? `Text for you to review: ${input.note}` : 'Text for you to review'
  if (name === HOSTS_TOOL) return 'Asking where a key may be sent'
  if (name === SECRETS_TOOL) return 'Asking you for a secret'

  // MCP tools arrive as mcp__<server>__<action>.
  const mcp = /^mcp__([^_]+(?:_[^_]+)*?)__(.+)$/.exec(name)
  if (mcp) {
    const [, server, action] = mcp
    if (server === 'playwright' || server === 'browser') return 'Browsing the web'
    if (server === 'one') return 'Using a connected app'
    return `Using ${server}: ${action.replace(/_/g, ' ')}`
  }

  return 'Working on it'
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname
  } catch {
    return url.slice(0, 60)
  }
}

/**
 * Log one latency milestone of the turn in flight, once per turn:
 *
 *   [latency] <conv> cold|warm first-byte 3120ms (spawned 2900ms before; cache read 31k, write 0, fresh 1.2k)
 *   [latency] <conv> cold|warm first-text 5480ms
 *
 * first-byte is the API's message_start (the CLI's own start, MCP connections,
 * resume and prefill are all behind it); first-text is the first answer token
 * the person sees, so the gap between the two is mostly thinking. `cold` is the
 * first turn of a process: spawn plus resume. Measured from the moment the
 * message was written to the session. `docker compose logs engine | grep latency`.
 */
function markLatency(sess: Session, mark: 'first-byte' | 'first-text', usage?: any): void {
  if (sess.turnStartedAt === null || sess.latencyMarks.has(mark)) return
  sess.latencyMarks.add(mark)
  const cold = sess.turnsAnswered === 0
  const k = (n: unknown) => (typeof n === 'number' ? (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n)) : '?')
  const extra: string[] = []
  if (cold) extra.push(`spawned ${sess.turnStartedAt - sess.startedAt}ms before`)
  if (usage) {
    extra.push(
      `cache read ${k(usage.cache_read_input_tokens)}, write ${k(usage.cache_creation_input_tokens)}, fresh ${k(usage.input_tokens)}`,
    )
  }
  console.log(
    `[latency] ${sess.conversationId} ${cold ? 'cold' : 'warm'} ${mark} ${Date.now() - sess.turnStartedAt}ms` +
      (extra.length ? ` (${extra.join('; ')})` : '') +
      ` model=${sess.model ?? 'default'}`,
  )
  recordLatency({
    conv: sess.conversationId,
    kind: mark,
    ms: Date.now() - sess.turnStartedAt,
    cold,
    model: sess.model ?? 'default',
    ...(cold ? { spawnedBefore: sess.turnStartedAt - sess.startedAt } : {}),
    ...(usage
      ? { cacheRead: usage.cache_read_input_tokens, cacheWrite: usage.cache_creation_input_tokens, fresh: usage.input_tokens }
      : {}),
  })
}

/**
 * One main-loop tool call, once its result is back:
 *
 *   [latency] <conv> tool mcp__playwright__browser_navigate 2140ms
 */
function logToolTime(sess: Session, toolUseId: string): void {
  const start = sess.toolStarts.get(toolUseId)
  if (!start) return
  sess.toolStarts.delete(toolUseId)
  const ms = Date.now() - start.at
  sess.turnTools.count++
  sess.turnTools.ms += ms
  console.log(`[latency] ${sess.conversationId} tool ${start.name} ${ms}ms`)
  recordLatency({ conv: sess.conversationId, kind: 'tool', ms, tool: start.name })
}

/**
 * The whole turn, at its result, from the message being written to the answer
 * being complete — what the person waited — with the CLI's own split:
 *
 *   [latency] <conv> warm turn 14210ms (api 9800ms; 3 tools 3900ms; 4 api calls) model=…
 *
 * Turns the CLI starts on its own (a subagent's wake-up) have no start and are
 * not logged. Tools run in parallel can add up to more than the turn.
 */
function logTurnTime(sess: Session, ev: any): void {
  if (sess.turnStartedAt === null) return
  const ms = Date.now() - sess.turnStartedAt
  const cold = sess.turnsAnswered === 0
  const extra: string[] = []
  if (typeof ev.duration_api_ms === 'number') extra.push(`api ${ev.duration_api_ms}ms`)
  if (sess.turnTools.count) extra.push(`${sess.turnTools.count} tools ${sess.turnTools.ms}ms`)
  if (typeof ev.num_turns === 'number') extra.push(`${ev.num_turns} api calls`)
  console.log(
    `[latency] ${sess.conversationId} ${cold ? 'cold' : 'warm'} turn ${ms}ms` +
      (extra.length ? ` (${extra.join('; ')})` : '') +
      ` model=${sess.model ?? 'default'}`,
  )
  recordLatency({
    conv: sess.conversationId,
    kind: 'turn',
    ms,
    cold,
    model: sess.model ?? 'default',
    apiMs: ev.duration_api_ms,
    tools: sess.turnTools.count,
    toolMs: sess.turnTools.ms,
    apiCalls: ev.num_turns,
  })
  sess.toolStarts.clear()
}

/** Translate one query's message stream into Jarvis events. */
function messageHandler(sess: Session): (msg: SDKMessage) => void {
  let accumulated = ''
  // Every live background task — subagents AND backgrounded Bash. Keeps the
  // session alive: a wake-up turn is coming, the idle reaper must not kill it,
  // and the backend must re-attach to it after a restart.
  const runningTasks = new Set<string>()
  // Subagent tasks only. While one runs, the main loop's text is narration
  // between agent results ("spawning the verifier now") and reads better as an
  // activity step than as a chat bubble. A backgrounded Bash is different: the
  // main loop is talking straight to the user, so its text stays chat text.
  const narratingTasks = new Set<string>()
  const QUIET_TOOLS = new Set(['Bash', 'Read', 'Write', 'Edit', 'Glob', 'Grep'])
  // tool_use ids already surfaced as an activity line, so the task_started that
  // follows a backgrounded Bash doesn't announce the same description twice.
  const announcedToolIds = new Set<string>()
  // Which assistant message the activity events being emitted belong to — see
  // ActivityGroup. Keyed off message.id rather than counting events: the CLI
  // emits one `assistant` event PER CONTENT BLOCK, so a message that thinks and
  // then calls two tools arrives as three events sharing one id. Counting
  // events instead would put the reasoning in a different group from the tools
  // it introduces — precisely the pairing this exists to record.
  let activityGroup = 0
  let activityMessageId: string | null = null

  /**
   * Partial-message events (`includePartialMessages`): one per token.
   *
   * Answer text only. Thinking deltas are ignored — reasoning isn't surfaced.
   *
   * Everything here goes out via emit(), never pushEvent() — these must stay out
   * of the replay ring buffer, which holds MAX_EVENTS and would otherwise be
   * flushed of every real event by a single paragraph of streamed text.
   */
  function handleStreamEvent(ev: any): void {
    // Subagent internals are dropped. The main loop already narrates what its
    // agents are doing (the narratingTasks path below), and that reads far
    // better than raw subagent text. Belt and braces: forwardSubagentText is
    // off by default, so these normally never arrive at all.
    if (ev.parent_tool_use_id) return
    const inner = ev.event
    if (inner?.type === 'message_start') markLatency(sess, 'first-byte', inner.message?.usage)
    if (!inner || inner.type !== 'content_block_delta') return
    const delta = inner.delta

    if (delta?.type === 'text_delta' && delta.text) {
      markLatency(sess, 'first-text')
      // Same gate as `chunk`: while subagents run, main-loop text is narration
      // between agent results and belongs in the activity trail, not streamed
      // as answer text.
      if (narratingTasks.size === 0) {
        emit(sess, { type: 'delta', text: delta.text })
      }
    }
  }

  return (msg: SDKMessage) => {
    // Read defensively: the SDK's union of shapes moves with the CLI.
    const ev: any = msg

    // Handled before the raw-event log on purpose: at one event per token,
    // logging these would churn the container's 10MB/3-file log rotation in
    // minutes and bury the events worth debugging.
    if (ev.type === 'stream_event') {
      sess.lastActivityAt = Date.now()
      handleStreamEvent(ev)
      return
    }

    // Log raw event for debugging (omit large content)
    const logEv = { ...ev }
    if (logEv.message?.content) {
      logEv.message = {
        ...logEv.message,
        content: `[${logEv.message.content.length} blocks]`,
      }
    }
    if (logEv.result && logEv.result.length > 100) {
      logEv.result = logEv.result.slice(0, 100) + '...'
    }
    console.log('[session event]', JSON.stringify(logEv))

    if (ev.session_id) sess.claudeSessionId = ev.session_id
    sess.lastActivityAt = Date.now()

    if (ev.type === 'system' && ev.subtype === 'init' && !sess.readyLogged) {
      sess.readyLogged = true
      console.log(`[latency] ${sess.conversationId} cli ready ${Date.now() - sess.startedAt}ms after spawn`)
      recordLatency({ conv: sess.conversationId, kind: 'ready', ms: Date.now() - sess.startedAt })
    }

    // Track sub-agent lifecycle for progress detection
    if (ev.type === 'system') {
      if (ev.subtype === 'task_started' && ev.task_id) {
        runningTasks.add(ev.task_id)
        if (ev.task_type !== 'local_bash') narratingTasks.add(ev.task_id)
        const alreadyAnnounced =
          ev.tool_use_id && announcedToolIds.has(ev.tool_use_id)
        if (ev.description && !alreadyAnnounced) {
          console.log('[session] -> agent started:', ev.description)
          // Attributed to the message still being processed: this is the
          // Task tool_use that message just made, arriving by another route.
          pushEvent(sess, {
            type: 'tool',
            name: ev.description,
            group: activityGroup,
          })
        }
      }
      // Any notification means the task reached a terminal state
      // (completed, failed, killed) — a task left in this set keeps the
      // session busy forever, so err on the side of removing.
      if (ev.subtype === 'task_notification' && ev.task_id) {
        runningTasks.delete(ev.task_id)
        narratingTasks.delete(ev.task_id)
      }
      // The CLI summarising a long conversation (AUTO_COMPACT_WINDOW, or a
      // /compact): up to a minute of silence otherwise. Said as a step, so it
      // is the live status line while it runs and one line in the trail after,
      // in words that don't need "compaction" explained.
      if (ev.subtype === 'status' && ev.status === 'compacting') {
        console.log('[session] -> compacting')
        markBusy(sess)
        pushEvent(sess, { type: 'tool', name: 'Summarising the conversation so far…', group: activityGroup })
      }
      if (ev.subtype === 'compact_boundary') {
        const m = ev.compact_metadata
        console.log(`[session] -> compacted (${m?.trigger}): ${m?.pre_tokens} → ${m?.post_tokens ?? '?'} tokens`)
      }
    }

    if (ev.type === 'assistant' && ev.message?.content) {
      // No id to group by (shouldn't happen, but the shape isn't ours to
      // guarantee) — treat the event as its own message rather than
      // silently merging it into the previous one.
      const messageId: string | null = ev.message.id ?? null
      if (messageId === null || messageId !== activityMessageId) {
        activityGroup++
        activityMessageId = messageId
      }
      // Any assistant activity means a turn is in flight — covers turns the
      // CLI starts on its own (queued messages, subagent wake-ups).
      markBusy(sess)
      // Subagents carry their own (much smaller) context and stream through
      // here with parent_tool_use_id set — only the main loop's usage says
      // anything about how full THIS conversation is.
      if (!ev.parent_tool_use_id) recordUsage(sess, ev.message.usage)
      for (const block of ev.message.content) {
        // Thinking blocks are not surfaced: reasoning summaries were
        // removed — a chat reads as a conversation, not as a trail of
        // "let me check the skill first".
        if (block.type === 'tool_use') {
          if (block.id && !ev.parent_tool_use_id) sess.toolStarts.set(block.id, { name: block.name, at: Date.now() })
          if ((QUIET_TOOLS.has(block.name) && !block.input?.description) || block.name === NOTIFY_TOOL) {
            console.log('[session] -> tool (quiet):', block.name)
          } else {
            const label = toolLabel(block.name, block.input)
            console.log('[session] -> tool:', label)
            if (block.id) announcedToolIds.add(block.id)
            pushEvent(sess, {
              type: 'tool',
              name: label,
              group: activityGroup,
            })
          }
        }
        if (block.type === 'text' && block.text) {
          if (narratingTasks.size > 0) {
            // Progress text while sub-agents run. Not answer text — but not
            // a mechanical step either, so it goes out as `note` and stays
            // visible in the trail rather than collapsing with the tools.
            console.log('[session] -> progress:', block.text.trim().slice(0, 80))
            pushEvent(sess, {
              type: 'note',
              text: block.text.trim(),
              group: activityGroup,
            })
          } else {
            accumulated += block.text
            console.log(
              '[session] -> chunk:',
              block.text.slice(0, 80) + (block.text.length > 80 ? '...' : ''),
            )
            pushEvent(sess, {
              type: 'chunk',
              text: block.text + '\n',
              group: activityGroup,
            })
          }
        }
      }
    }

    // Tool result comes as a "user" event with tool_use_result.
    //
    // Deliberately NOT surfaced in the activity trail any more. It used to
    // push `→ <first line of stdout, cut at 120 chars>`, which for anything
    // structured was the opening brace of a JSON blob — pure noise in a list
    // meant to say what Jarvis is doing. The full result is still in the
    // engine's raw `[session event]` log for debugging.
    if (ev.type === 'user' && ev.tool_use_result) {
      pushEvent(sess, { type: 'thinking' })
    }
    if (ev.type === 'user' && Array.isArray(ev.message?.content)) {
      for (const block of ev.message.content) {
        if (block?.type === 'tool_result' && block.tool_use_id) logToolTime(sess, block.tool_use_id)
      }
    }

    if (ev.type === 'result') {
      // modelUsage is keyed by model id and can hold more than one entry
      // (the main loop plus whatever ran side queries). Only the entry for
      // our own model describes THIS conversation's window — when it's
      // missing we keep the spawn-time seed rather than falling back to the
      // other entries, since that would happily overwrite a correct 200k
      // seed with a subagent's 1M window.
      const own = sess.model
        ? (ev.modelUsage ?? {})[sess.model]?.contextWindow
        : undefined
      if (typeof own === 'number' && own > 0) sess.contextWindow = Math.min(own, AUTO_COMPACT_WINDOW)

      const result =
        (typeof ev.result === 'string' && ev.result.trim()) ||
        accumulated.trim()
      console.log(
        '[session] -> result, length:', result.length,
        runningTasks.size > 0 ? `(${runningTasks.size} background task(s) pending)` : '',
      )
      accumulated = ''
      // One result answers every message steered into the turn, so clear
      // rather than shift — a leftover entry would read as a pending turn.
      sess.unanswered.length = 0
      // A turn cannot end with a prompt still open; anything left here was
      // abandoned by the CLI without a cancel (an interrupt racing the
      // answer, say). Say so, or the backend keeps a card up for nothing.
      for (const ask of [...sess.pending]) resolveAsk(sess, ask.requestId, 'withdrawn')
      // Background subagents keep the session busy: a wake-up turn is
      // coming, the idle reaper must not kill it, and a backend restart
      // must re-attach to it.
      sess.status = runningTasks.size > 0 ? 'busy' : 'idle'
      sess.lastActivityAt = Date.now()
      logTurnTime(sess, ev)
      sess.turnsAnswered++
      sess.turnStartedAt = null
      if (sess.killTimer) {
        clearTimeout(sess.killTimer)
        sess.killTimer = null
      }
      pushEvent(sess, {
        type: 'done',
        result: result || '(no response)',
        sessionId: sess.claudeSessionId,
        pending: runningTasks.size > 0,
      })
      // Reset the replay buffer at the turn boundary here, not only at the
      // next user message: turns the CLI starts on its own (background
      // subagent wake-ups) never pass through sendUserMessage, and their
      // replay must not drag the previous turn along.
      sess.events.length = 0
      // Background subagents mean a wake-up turn is still coming: ending the
      // input now would strand it. Stay open and close at the result that
      // finally lands with nothing running.
      if (sess.oneShot && runningTasks.size === 0) {
        sess.closing = true
        sess.input.end()
        armKillTimer(sess)
      }
    }
  }
}

// ── Prompts ──────────────────────────────────────────────────────────────────

/**
 * canUseTool: park the turn until answerSession() resolves it. An aborted
 * signal means the CLI withdrew the prompt (interrupt, turn ended).
 */
function parkAsk(
  sess: Session,
  toolName: string,
  input: Record<string, unknown>,
  toolUseId: string | null,
  signal: AbortSignal,
): Promise<PermissionResult> {
  const requestId = `ask_${randomUUID()}`
  const ask: PendingAsk = {
    requestId,
    toolName,
    toolUseId,
    input: input && typeof input === 'object' ? input : {},
    askedAt: Date.now(),
  }
  return new Promise<PermissionResult>((resolve) => {
    sess.resolvers.set(requestId, resolve)
    signal.addEventListener(
      'abort',
      () => {
        if (resolveAsk(sess, requestId, 'withdrawn')) {
          resolve({ behavior: 'deny', message: 'The prompt was withdrawn.' })
        }
      },
      { once: true },
    )
    sess.pending.push(ask)
    markBusy(sess)
    sess.lastActivityAt = Date.now()
    console.log(`[session] ${sess.conversationId}: waiting on ${toolName} (${requestId})`)
    pushEvent(sess, {
      type: 'ask',
      requestId,
      toolName,
      toolUseId,
      input: ask.input,
    })
  })
}

// ── Review before sending ────────────────────────────────────────────────────

/** The tool's full name as the CLI reports it — the backend and UI key on it. */
export const REVIEW_TOOL = 'mcp__jarvis__review_text'
/** Asks where a connector's secret may be sent; same. */
const HOSTS_TOOL = 'mcp__jarvis__propose_hosts'
/** Asks the person to type a connector's secret; same. */
const SECRETS_TOOL = 'mcp__jarvis__request_secrets'
/** The notify tool: it leaves its own line (the outcome), so its call gets none. */
const NOTIFY_TOOL = 'mcp__jarvis__notify'

/**
 * Jarvis's own tools, served in-process: review_text, a text the person is
 * about to send or publish, shown in the chat to edit and approve; notify, the
 * model asking for a badge or a push (backend notify.ts); request_secrets, a card
 * to type a connector's secret into; and, where connectors' secrets are
 * placeholders, propose_hosts (both backend connector-proposals.ts).
 *
 * review_text parks itself rather than going through canUseTool: in `auto` permission
 * mode the classifier may wave an MCP call through without asking, and this
 * call is worthless unanswered. So it is pre-approved, and the handler raises
 * the same `ask` a question does and waits on its answer — the person's
 * version arrives as `updatedInput.text`, a reply or a discard as a deny.
 */
function jarvisServer(sess: Session) {
  return createSdkMcpServer({
    name: 'jarvis',
    alwaysLoad: true,
    tools: [
      tool(
        'review_text',
        'Show the user a text they are about to send or publish on their behalf — an email, a WhatsApp or ' +
          'other message, a social post, a blog post, a comment — so they can edit it and approve it. Use it ' +
          'every time instead of pasting the draft in the chat and asking "shall I send?". The text is shown ' +
          'editable above their input; they either approve it (possibly after editing it), reply with what to ' +
          'change, or discard it. Pass exactly the text that would go out in `text`, nothing around it. Who it ' +
          'goes to, the subject and the attached files go in their own fields, shown above the text in full: ' +
          'fill every one that applies, so what they approve is the whole message, not just its body. ' +
          'The card shows only the message. Your report goes in the chat before you call it: what came in, ' +
          'what you found or did, why this reply. Write it as fully as you would have without the tool, ' +
          'because nothing you write after the call is seen until they answer.',
        {
          text: z.string().min(1).describe('The exact text that would be sent or published.'),
          note: z
            .string()
            .optional()
            .describe('A few words on what it is and where it goes, e.g. "WhatsApp to Sam" or "Reply to the accountant". Not a place for recipients, subject or attachments — they have their fields.'),
          to: z
            .string()
            .optional()
            .describe('Who receives it, with the address or number when there is one, e.g. "Billing team <billing@example.com>" or "Sam (WhatsApp)". Several: comma-separated.'),
          cc: z.string().optional().describe('Copied recipients, for an email.'),
          subject: z.string().optional().describe('The subject line, for an email; the title, for a post.'),
          attachments: z
            .array(z.string())
            .optional()
            .describe('The files that go with it, one entry each, by their full path (e.g. "/jarvis/agent/workspace/Taxes/receipt-2026.pdf") so the person can open them from the card; the card shows the file name. A few words in parentheses after the path are fine.'),
        },
        async (args, extra) => {
          const signal = (extra as { signal?: AbortSignal } | undefined)?.signal ?? new AbortController().signal
          const answer = await parkAsk(sess, REVIEW_TOOL, args, null, signal)
          return { content: [{ type: 'text' as const, text: reviewOutcome(args.text, answer) }] }
        },
      ),
      tool(
        'notify',
        'Tell the user about this answer: it shows as unread, and with push: true it also sends a notification to ' +
          'their phone. Only works where their notification setting for the chat is Auto; elsewhere the setting decides ' +
          'and the call says so. Call it at most once per answer, when something deserves their attention, and say ' +
          'nothing about it in your answer. With `chat`, it tells another chat instead (a dashboard or app chat your ' +
          'work updated): a short note is posted there, and that chat\'s own setting decides on its badge and push.',
        {
          summary: z
            .string()
            .min(1)
            .describe('One line: what happened or what they need to do. It is the notification text, so it must make sense on its own.'),
          push: z.boolean().optional().describe('Also send a phone notification: time-sensitive, or something they must act on.'),
          chat: z.string().optional().describe('Another chat to tell instead of this one: its conversation id, or its exact title.'),
        },
        async (args) => {
          const { text, note } = await callNotify(sess, args)
          if (note) pushEvent(sess, { type: 'note', text: note })
          return { content: [{ type: 'text' as const, text }] }
        },
      ),
      secretsTool(sess),
      ...(process.env.CONNECTOR_SECRETS === 'swap' ? [hostsTool(sess)] : []),
    ],
  })
}

/**
 * Records the proposal with the backend, then waits for the person. Their answer
 * here binds nothing: the card approves with their own session, which the engine,
 * next to the agent, never holds. So the model is told to look, not that it worked.
 */
const hostsTool = (sess: Session) =>
  tool(
    'propose_hosts',
    'Ask the user where a connector\'s secret may be sent, when GET /internal/connectors/<id> says it is `pending`, ' +
      'or when its service also needs a host that is not in `hosts`. They approve or refuse in one tap.',
    {
      connector: z.string().min(1).describe('The connector\'s id.'),
      hosts: z.array(z.string()).min(1).max(5).describe('Full host names the service\'s own documentation gives, e.g. ["api.example.com"].'),
      reason: z.string().max(200).optional().describe('One short sentence, in their language: what it is needed for.'),
    },
    async (args, extra) => askAbout(sess, HOSTS_TOOL, 'hosts', args, extra, (answer) => {
      const said = answer.behavior === 'allow' ? 'The user answered.' : answer.message || 'The user refused.'
      return `${said}\n\nRead the connector again: \`hosts\` says where its secrets may go now. Do not propose a refused host again unless they ask.`
    }),
  )

/** The same for empty secrets: the card sends them to the backend, and nothing of them comes back here. */
const secretsTool = (sess: Session) =>
  tool(
    'request_secrets',
    'Ask the user to type a connector\'s secret (an API key, a token, a password) in a card in the chat. It goes straight ' +
      'to the connector, never through you. Use it every time instead of asking them to paste one in the chat. Only for ' +
      'fields of an existing connector that are still empty.',
    {
      connector: z.string().min(1).describe('The connector\'s id.'),
      fields: z.array(z.string()).min(1).max(5).describe('The keys of its empty secret fields, e.g. ["API_KEY"].'),
      reason: z.string().max(200).optional().describe('One short sentence, in their language: what it is for. Where to find it goes in the chat, before the call.'),
    },
    async (args, extra) => askAbout(sess, SECRETS_TOOL, 'secrets', args, extra, (answer) =>
      answer.behavior === 'allow'
        ? 'The user typed it and it is saved. Read the connector again: its answer says how to use it.'
        : `${answer.message || 'The user declined.'}\n\nDo not ask for the value in the chat, and do not show this card again unless they want it.`),
  )

/** Records a request about a connector with the backend, then waits for the person. */
async function askAbout(
  sess: Session,
  toolName: string,
  what: 'hosts' | 'secrets',
  args: { connector: string } & Record<string, unknown>,
  extra: unknown,
  outcome: (answer: PermissionResult) => string,
) {
  const refused = await recordRequest(what, args).catch((err: Error) => err.message)
  if (refused !== null) return { content: [{ type: 'text' as const, text: `Not asked: ${refused}` }] }
  const signal = (extra as { signal?: AbortSignal } | undefined)?.signal ?? new AbortController().signal
  const answer = await parkAsk(sess, toolName, args, null, signal)
  return { content: [{ type: 'text' as const, text: outcome(answer) }] }
}

/** Null once recorded, or why it was not. */
async function recordRequest(what: 'hosts' | 'secrets', { connector, ...body }: { connector: string } & Record<string, unknown>): Promise<string | null> {
  const backend = process.env.BACKEND_URL || 'http://backend:3005'
  const res = await fetch(`${backend}/internal/connectors/${encodeURIComponent(connector)}/${what}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Internal-Secret': internalSecret() ?? '' },
    body: JSON.stringify(body),
  })
  if (res.ok) return null
  const answer = (await res.json().catch(() => ({}))) as { error?: string }
  return answer.error ?? `the backend answered ${res.status}`
}

/** Hand a notify call to the backend, which knows the chat's mode. */
async function callNotify(
  sess: Session,
  args: { summary: string; push?: boolean; chat?: string },
): Promise<{ text: string; note: string | null }> {
  const backend = process.env.BACKEND_URL || 'http://backend:3005'
  try {
    const res = await fetch(`${backend}/internal/notify-call`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Internal-Secret': internalSecret() ?? '' },
      body: JSON.stringify({
        session_key: sess.conversationId,
        // An isolated run's session is keyed by a throwaway id; the chat it
        // works for is the one its env names (see the spawn's env).
        conversation_id: sess.envVars?.JARVIS_CONVERSATION_ID ?? sess.conversationId,
        summary: args.summary,
        push: args.push === true,
        chat: args.chat ?? null,
      }),
    })
    const body = (await res.json().catch(() => ({}))) as { outcome?: string; note?: string; error?: string }
    if (!res.ok) return { text: `Not sent: ${body.error ?? `the backend answered ${res.status}`}`, note: null }
    return { text: body.outcome ?? 'Done.', note: body.note ?? null }
  } catch (err) {
    return { text: `Not sent: ${(err as Error).message}`, note: null }
  }
}

/** What the model reads back from review_text. */
function reviewOutcome(shown: string, answer: PermissionResult): string {
  if (answer.behavior !== 'allow') {
    return answer.message || 'The user did not approve this text. Do not send it.'
  }
  const final = typeof answer.updatedInput?.text === 'string' ? answer.updatedInput.text : shown
  if (answer.updatedInput?.polish === true) {
    return (
      'The user pressed Polish: they want you to look this version over before anything is sent' +
      (final.trim() === shown.trim() ? '' : ' (they edited it)') +
      '. Their version:\n\n' +
      final +
      '\n\nThis is not approval to send. Fix errors, tidy the formatting for where it goes, and improve ' +
      'wording or tone where it helps, keeping their intent and anything they deliberately wrote. Say in a ' +
      'line or two what you changed, then call review_text again with the result.'
    )
  }
  if (final.trim() === shown.trim()) {
    return 'The user approved the text exactly as shown. Send or publish it now, unchanged.'
  }
  return (
    'The user edited the text and pressed Send. Their version:\n\n' +
    final +
    '\n\nIf it needs at most small mechanical fixes (typos, spelling, grammar, punctuation, formatting ' +
    'for where it goes), make them without touching their wording, tone or meaning, send or publish it ' +
    'right away, and say in one line what you fixed. If it needs more than that (a change of tone or ' +
    'wording, a factual or content problem, anything they might disagree with), do not send: call ' +
    'review_text again with your proposed version, saying briefly what you changed and why.'
  )
}

/** Forget a pending prompt and tell subscribers how it ended. */
function resolveAsk(sess: Session, requestId: string, outcome: 'answered' | 'withdrawn'): boolean {
  const idx = sess.pending.findIndex((a) => a.requestId === requestId)
  if (idx === -1) return false
  sess.pending.splice(idx, 1)
  const resolver = sess.resolvers.get(requestId)
  sess.resolvers.delete(requestId)
  // Release the SDK's pending canUseTool too, or it hangs.
  if (outcome === 'withdrawn') resolver?.({ behavior: 'deny', message: 'The prompt was withdrawn.' })
  pushEvent(sess, { type: 'ask_done', requestId, outcome })
  return true
}

export type AskAnswer =
  | { behavior: 'allow'; updatedInput?: Record<string, unknown> }
  | { behavior: 'deny'; message?: string }

/**
 * Answer a parked prompt. `allow` lets the tool run — with `updatedInput` in
 * place of what the model sent, which is how AskUserQuestion's answers travel
 * (`{...input, answers}`); `deny` fails the tool call with `message` as the
 * reason the model reads. Returns false when nothing by that id is waiting.
 */
export function answerSession(conversationId: string, requestId: string, answer: AskAnswer): boolean {
  const sess = sessions.get(conversationId)
  if (!sess) return false
  const ask = sess.pending.find((a) => a.requestId === requestId)
  const resolve = sess.resolvers.get(requestId)
  if (!ask || !resolve) return false
  console.log(`[session] ${conversationId}: ${answer.behavior} ${ask.toolName} (${requestId})`)
  resolve(
    answer.behavior === 'allow'
      ? { behavior: 'allow', updatedInput: answer.updatedInput ?? ask.input }
      : { behavior: 'deny', message: answer.message || 'Denied by the user.' },
  )
  sess.lastActivityAt = Date.now()
  resolveAsk(sess, requestId, 'answered')
  return true
}

// ── Messages in ──────────────────────────────────────────────────────────────

function markBusy(sess: Session): void {
  sess.status = 'busy'
}

/**
 * Feed a user message into the session. If a turn is already running the CLI
 * receives it immediately and decides (steer into the current turn or queue a
 * new one) — that's the whole point of the persistent process.
 * Returns whether the session was busy when the message arrived.
 */
export function sendUserMessage(sess: Session, text: string): boolean {
  const wasBusy = sess.status === 'busy'
  if (!wasBusy) {
    // Fresh turn: reset the replay buffer so late subscribers only see the
    // turn in progress, never a stale finished one.
    sess.events.length = 0
    markBusy(sess)
    sess.turnStartedAt = Date.now()
    sess.latencyMarks.clear()
    sess.turnTools = { count: 0, ms: 0 }
  }
  sess.unanswered.push(text)
  sess.lastActivityAt = Date.now()
  // After any in-place model/effort switch, so the message runs under it.
  void sess.ready.then(() => sess.input.push(text))
  return wasBusy
}

// ── Interrupt / close ────────────────────────────────────────────────────────

function armKillTimer(sess: Session): void {
  if (sess.killTimer) clearTimeout(sess.killTimer)
  sess.killTimer = setTimeout(() => {
    console.warn(`[session] ${sess.conversationId}: grace expired, closing the query`)
    sess.query.close()
  }, KILL_GRACE_MS)
}

/**
 * Soft-cancel the current turn. The session and its context survive; only the
 * in-flight turn stops (the CLI answers with a result event). Escalates to
 * closing the query if nothing comes back in time.
 */
export function interruptSession(conversationId: string): boolean {
  const sess = sessions.get(conversationId)
  if (!sess || sess.status !== 'busy') return false
  console.log(`[session] ${conversationId}: interrupt`)
  // cancelQueued: without it, messages queued mid-turn survive the interrupt
  // and run right after it — Stop means stop everything. The runtime takes
  // the option; the published type doesn't declare it yet, hence the cast.
  const interrupt = sess.query.interrupt as (opts?: { cancelQueued?: boolean }) => Promise<unknown>
  interrupt.call(sess.query, { cancelQueued: true }).catch((err) => {
    console.error(`[session] ${conversationId}: interrupt failed:`, err)
  })
  armKillTimer(sess)
  return true
}

export function killSession(conversationId: string): boolean {
  const sess = sessions.get(conversationId)
  if (!sess) return false
  closeSession(sess, { graceful: false })
  return true
}

/**
 * Close every idle session so the next message respawns it.
 *
 * Used after a config change the CLI only reads at spawn time — installing or
 * a provider switch, say. Nothing is lost: the backend keeps the claude session
 * id and the replacement starts with --resume, so the conversation picks up
 * where it left off, now with the new config. Busy sessions finish their turn
 * (killing it would strand it), are replaced at the message after it, and are
 * reported back to the caller.
 */
export function recycleIdleSessions(): { recycled: string[]; busy: string[] } {
  const recycled: string[] = []
  const busy: string[] = []
  for (const sess of sessions.values()) {
    if (sess.closing) continue
    if (sess.status === 'busy') {
      sess.outdated = true
      busy.push(sess.conversationId)
      continue
    }
    closeSession(sess, { graceful: true })
    recycled.push(sess.conversationId)
  }
  if (recycled.length || busy.length) {
    console.log(
      `[session] recycled ${recycled.length} idle session(s), skipped ${busy.length} busy`,
    )
  }
  return { recycled, busy }
}

/** Close a session whose config changed during its turn, now that the turn is over. */
function retireOutdated(sess: Session): void {
  if (sess.outdated && !sess.closing && sess.status === 'idle') closeSession(sess, { graceful: true })
}

function closeSession(sess: Session, opts: { graceful: boolean }): void {
  sess.closing = true
  if (opts.graceful) {
    // Ending the input lets the CLI finish cleanly; closing the query is the
    // backstop.
    sess.input.end()
    armKillTimer(sess)
  } else {
    sess.query.close()
  }
}

/** Final teardown: notify subscribers and drop the session. */
function endSession(sess: Session): void {
  if (sessions.get(sess.conversationId) === sess) {
    sessions.delete(sess.conversationId)
  }
  emit(sess, { type: 'end' })
  sess.subscribers.clear()
}

// ── Idle reaper ──────────────────────────────────────────────────────────────

setInterval(() => {
  const now = Date.now()
  for (const sess of sessions.values()) {
    if (
      sess.status === 'idle' &&
      !sess.closing &&
      now - sess.lastActivityAt > IDLE_TTL_MS
    ) {
      console.log(`[session] ${sess.conversationId}: idle TTL, closing`)
      closeSession(sess, { graceful: true })
    }
  }
}, 60_000).unref()
