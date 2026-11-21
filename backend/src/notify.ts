/**
 * How the person hears about a chat's answers.
 *
 * Each chat has a mode (`conversations.notify`), and only Auto hands the
 * decision to Jarvis:
 *
 *   auto         Jarvis decides, with its notify tool (engine: mcp__jarvis__notify).
 *                A person's chat shows its answers as unread and the tool adds a
 *                push; a routine's run is silent unless the tool is called.
 *   subscribe    Always: a badge and a push for every answer.
 *   unsubscribe  Badge: a badge for every answer, never a push.
 *   silent       Nothing: no badge, no push.
 *
 * Whatever the mode, a run that failed and a turn waiting on the person get
 * through — Silent must not hide a routine that is stuck.
 *
 * This replaces the `[quiet]` / `[push: …]` markers the model used to write at
 * the start of its answer: a tool call is an act, a marker is a few characters
 * it may forget or misplace. Markers still written by old prompts are removed
 * from the text and otherwise ignored.
 */
import { getDb, uuid } from './db.js'
import { emitConversationEvent, emitGlobalEvent } from './sse.js'
import { pushForConversation } from './push.js'
import { isPrivateConversation } from './private.js'
import type { ConvRow } from './types.js'

export type NotifyMode = ConvRow['notify']

export const NOTIFY_MODES: NotifyMode[] = ['auto', 'subscribe', 'unsubscribe', 'silent']

/** The name each mode carries in the chat's menu. */
export const NOTIFY_LABEL: Record<NotifyMode, string> = {
  auto: 'Auto',
  subscribe: 'Always',
  unsubscribe: 'Badge',
  silent: 'Silent',
}

export function isNotifyMode(v: unknown): v is NotifyMode {
  return NOTIFY_MODES.includes(v as NotifyMode)
}

// ── Old markers ──────────────────────────────────────────────────────────────

const MARKER_RE = /(^|\n)([ \t]*)(?:\[(?:quiet|push(?::[ \t]*[^\]\n]*)?)\][ \t]*)+/gi

/**
 * An answer without the `[quiet]` / `[push: …]` markers older prompts asked
 * for. Some routine prompts and skills still say to write them; they mean
 * nothing now, but must not reach the screen.
 */
export function stripNotifyMarkers(text: string): string {
  if (!/\[(?:quiet|push)\b/i.test(text)) return text
  return text.replace(MARKER_RE, '$1$2').trim()
}

// ── What a turn asked for ────────────────────────────────────────────────────

export interface NotifyAsk {
  push: boolean
  summary: string
}

/**
 * Calls of the notify tool on a chat's own answer, waiting for its turn to
 * end. Keyed by engine session (the stream key): two isolated runs reporting
 * into one chat have a session each, and must not read each other's call.
 */
const asks = new Map<string, NotifyAsk>()

function recordAsk(sessionKey: string, ask: NotifyAsk): void {
  const prev = asks.get(sessionKey)
  asks.set(sessionKey, { push: ask.push || !!prev?.push, summary: ask.summary || prev?.summary || '' })
}

/**
 * The lines the turn's notify calls leave under its answer ("🔔 Pushed · …").
 * The engine also shows them live, but a turn's activity lines are dropped once
 * it ends (conversations.ts answerOnly) — these are stamped on the answer's
 * metadata instead, so what was sent stays on record.
 */
const notes = new Map<string, string[]>()

/** What the turn on this session asked for, if anything — and forget it. */
export function takeAsk(sessionKey: string): NotifyAsk | null {
  const ask = asks.get(sessionKey) ?? null
  asks.delete(sessionKey)
  return ask
}

/** The lines the turn's notify calls left, oldest first — and forget them. */
export function takeNotes(sessionKey: string): string[] {
  const list = notes.get(sessionKey) ?? []
  notes.delete(sessionKey)
  return list
}

/** A turn that did not finish: what it asked for and noted goes with it. */
export function forgetTurn(sessionKey: string): void {
  asks.delete(sessionKey)
  notes.delete(sessionKey)
}

// ── The tool call ────────────────────────────────────────────────────────────

export interface NotifyCall {
  /** The engine session the call came from. */
  sessionKey: string
  /** The chat that session works for. */
  conversationId: string
  summary: string
  push: boolean
  /** Another chat to tell instead: its id or its exact title. */
  chat?: string | null
}

export type NotifyResult =
  | { ok: true; /** What the model reads back. */ outcome: string; /** The line left in the transcript. */ note: string }
  | { ok: false; error: string }

function getConv(id: string): ConvRow | undefined {
  return getDb().prepare('SELECT * FROM conversations WHERE id = ?').get(id) as ConvRow | undefined
}

/** A chat by id, else by title (exact, any case) when only one has it. Never a private one. */
function findChat(ref: string): ConvRow | undefined {
  const byId = getConv(ref)
  const found =
    byId ??
    (() => {
      const rows = getDb()
        .prepare('SELECT * FROM conversations WHERE lower(title) = lower(?) AND archived_at IS NULL')
        .all(ref.trim()) as ConvRow[]
      return rows.length === 1 ? rows[0] : undefined
    })()
  return found && !isPrivateConversation(found.id) ? found : undefined
}

/**
 * The notify tool, called by the model. On its own chat it only counts in
 * Auto; on another chat it posts a note there, which that chat's own mode
 * treats like any answer.
 */
export function handleNotifyCall(call: NotifyCall): NotifyResult {
  const result = notifyCall(call)
  if (result.ok) notes.set(call.sessionKey, [...(notes.get(call.sessionKey) ?? []), result.note])
  return result
}

function notifyCall(call: NotifyCall): NotifyResult {
  const summary = call.summary.replace(/\s+/g, ' ').trim().slice(0, 200)
  if (!summary) return { ok: false, error: 'summary is required' }
  const caller = getConv(call.conversationId)
  if (!caller) return { ok: false, error: 'Conversation not found' }

  const target = call.chat ? findChat(call.chat) : caller
  if (!target) return { ok: false, error: `No chat matches "${call.chat}". Pass its id, or its exact title.` }

  if (target.id === caller.id) {
    if (caller.notify !== 'auto') {
      const label = NOTIFY_LABEL[caller.notify]
      return {
        ok: true,
        outcome: `Nothing sent: the user set this chat to ${label}, so that setting decides how they hear about it. Carry on; there is nothing to do about it.`,
        note: `🔕 Not sent — this chat is on ${label}`,
      }
    }
    recordAsk(call.sessionKey, { push: call.push, summary })
    if (call.push) {
      pushForConversation(caller.id, caller.title, summary).catch((err) => console.error('[notify] push failed:', err))
    }
    return call.push
      ? { ok: true, outcome: `Pushed to the user's phone: "${summary}". Your answer will also show as unread.`, note: `🔔 Pushed · ${summary}` }
      : { ok: true, outcome: 'Your answer will show as unread in this chat. No phone notification.', note: `● Badged · ${summary}` }
  }

  // Another chat: the note is what carries the badge there.
  const silent = target.notify === 'silent'
  const id = uuid()
  getDb()
    .prepare('INSERT INTO messages (id, conversation_id, role, content, result, metadata) VALUES (?, ?, ?, ?, ?, ?)')
    .run(id, target.id, 'assistant', '', `↪ From "${caller.title}" · ${summary}`, silent ? '{"quiet":true}' : null)
  const row = getDb().prepare('SELECT m.*, m.rowid AS seq FROM messages m WHERE m.id = ?').get(id)
  emitConversationEvent(target.id, { type: 'message', message: row })
  if (silent) {
    return {
      ok: true,
      outcome: `Added to "${target.title}" without a badge: the user set that chat to Silent.`,
      note: `🔕 Added to ${target.title}, no badge — it is on Silent`,
    }
  }
  getDb().prepare('UPDATE conversations SET updated_at = unixepoch() WHERE id = ?').run(target.id)
  emitGlobalEvent({ type: 'new_message', conversation_id: target.id })
  const pushes = target.notify === 'subscribe' || (target.notify === 'auto' && call.push)
  if (pushes) {
    pushForConversation(target.id, target.title, summary).catch((err) => console.error('[notify] push failed:', err))
  }
  return pushes
    ? { ok: true, outcome: `Posted in "${target.title}" and pushed to the user's phone.`, note: `🔔 Pushed ${target.title} · ${summary}` }
    : { ok: true, outcome: `Posted in "${target.title}"; it shows as unread there.`, note: `● Badged ${target.title} · ${summary}` }
}

// ── Prompts ──────────────────────────────────────────────────────────────────

/** Told to the model on a person's turn in an Auto chat. Null in any other mode: the setting decides. */
export function chatNotifyPrompt(mode: NotifyMode): string | null {
  if (mode !== 'auto') return null
  return [
    '<article data-jarvis="notify-prompt">',
    'Your reply shows as unread in this chat. If it is also worth a phone notification — something the user is waiting on,',
    'time-sensitive, or that needs them — call the notify tool with push: true and a one-line summary, which becomes the notification text.',
    'Otherwise do not call it. Do not mention this in your reply.',
    '</article>',
  ].join('\n')
}

/** The part of a routine run's prompt that says how the user hears about it. */
export function routineNotifyLines(mode: NotifyMode): string[] {
  if (mode === 'auto') {
    return [
      'Nobody is told about this run unless you call the notify tool. When something deserves the user\'s attention, call it with a one-line',
      'summary: it shows the run as unread; add push: true when it is time-sensitive or they must act, and the summary becomes a phone notification.',
      'When your work shows somewhere else (an app, a dashboard), pass `chat` to tell that chat instead. When nothing is worth their attention,',
      'just finish. Errors and questions reach the user on their own.',
    ]
  }
  if (mode === 'silent') {
    return [
      'The user set this routine to Silent: nobody reads its answer, so keep it to a line or two on what was done.',
      'Errors and questions still reach them. The notify tool only works for another chat here (its `chat` field), e.g. a dashboard you updated.',
    ]
  }
  return [
    `The user set this routine to ${NOTIFY_LABEL[mode]}: every run shows as unread${mode === 'subscribe' ? ' and sends a phone notification' : ''}.`,
    'Lead your answer with what matters. You do not need the notify tool, except to tell another chat (its `chat` field).',
  ]
}
