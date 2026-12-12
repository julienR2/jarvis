// Threads — conversations under other conversations, and where routines run.
//
// Every conversation is the same thing. One may hang under another
// (`parent_id`), and may have been opened on one of its passages
// (`parent_message_id`); the sidebar shows it nested under its parent while it
// has something for you, and the parent's # list keeps all of them. Nesting
// goes as deep as it goes: a thread can have threads.
//
// A routine (cron or webhook) has a conversation of its own — the routine's
// `thread_id`. Under no chat, that is where it runs: a chat of its own (a
// share target, say). Under a chat (the routine's `conversation_id`), it is
// only where its settings live — `hidden`, never listed — and every run opens
// a thread of its own under the chat (runTarget): unlisted while it works,
// shown if the run has something to say, deleted if not (settleRunThread).
//
// Nothing a conversation does is written into its parent. Each counts its own
// unread, asks its own questions and pushes under its own notify mode. A
// parent hears what its threads did in its prompt (threadActivityPrompt), and
// a thread what its parent said (parentActivityPrompt) — never in the
// transcript.

import { getDb, uuid } from './db.js'
import { emitConversationEvent, emitGlobalEvent } from './sse.js'
import { pushForConversation } from './push.js'
import { isPrivateConversation } from './private.js'
import { UNTITLED } from './titles.js'
import type { ConvRow, RunRow } from './types.js'
import { NOTIFY_MODES, routineNotifyLines } from './notify.js'

export type RoutineTable = 'crons' | 'webhooks'

interface RoutineRef {
  id: string
  name: string
  conversation_id: string | null
  thread_id: string | null
}

function getConv(id: string | null | undefined): ConvRow | undefined {
  if (!id) return undefined
  return getDb().prepare('SELECT * FROM conversations WHERE id = ?').get(id) as ConvRow | undefined
}

/** True when `parentId` is `id` itself or one of its descendants: hanging `id` there would close a loop. */
export function wouldCycle(id: string, parentId: string | null): boolean {
  let cursor = parentId
  const seen = new Set<string>()
  while (cursor && !seen.has(cursor)) {
    if (cursor === id) return true
    seen.add(cursor)
    cursor = (getDb().prepare('SELECT parent_id FROM conversations WHERE id = ?').get(cursor) as { parent_id: string | null } | undefined)?.parent_id ?? null
  }
  return false
}

/**
 * The chat a conversation belongs to: itself when it sits at the top, else
 * its topmost ancestor. Threads go one level deep — a chat, its threads, and
 * nothing under a thread — so anything asked to hang under a thread hangs
 * under that thread's chat instead.
 */
export function chatOf(id: string | null | undefined): string | null {
  if (!id) return null
  let cursor: string = id
  const seen = new Set<string>()
  for (;;) {
    seen.add(cursor)
    const row = getDb().prepare('SELECT parent_id FROM conversations WHERE id = ?').get(cursor) as { parent_id: string | null } | undefined
    if (!row) return cursor === id ? null : cursor
    if (!row.parent_id || seen.has(row.parent_id)) return cursor
    cursor = row.parent_id
  }
}

/**
 * Bring the tree back to two levels: every thread under a thread goes up to
 * its chat, and every routine attached to a thread is attached to that
 * thread's chat. Run at start-up; what writes the tree keeps it so after.
 */
export function flattenThreads(): void {
  const db = getDb()
  const nested = db
    .prepare(
      `SELECT c.id FROM conversations c JOIN conversations p ON p.id = c.parent_id
        WHERE p.parent_id IS NOT NULL`,
    )
    .all() as { id: string }[]
  for (const { id } of nested) {
    const parent = (db.prepare('SELECT parent_id FROM conversations WHERE id = ?').get(id) as { parent_id: string }).parent_id
    db.prepare('UPDATE conversations SET parent_id = ? WHERE id = ?').run(chatOf(parent), id)
  }
  let moved = 0
  for (const table of ['crons', 'webhooks']) {
    const rows = db
      .prepare(
        `SELECT r.id, r.conversation_id FROM ${table} r JOIN conversations c ON c.id = r.conversation_id
          WHERE c.parent_id IS NOT NULL`,
      )
      .all() as { id: string; conversation_id: string }[]
    for (const r of rows) {
      db.prepare(`UPDATE ${table} SET conversation_id = ? WHERE id = ?`).run(chatOf(r.conversation_id), r.id)
      moved++
    }
  }
  if (nested.length || moved) console.log(`[threads] flattened: ${nested.length} thread(s) up to their chat, ${moved} routine(s) attached to a chat`)
}

/**
 * Only a chat at the top has an app (app-chat.ts): a side chat is drawn beside
 * its chat, where its own app would never show. One left from before — an
 * app built in a side chat — comes out to the top, filed where its chat is.
 * Run at start-up.
 */
export function liftAppThreads(): void {
  const rows = getDb()
    .prepare(
      `SELECT c.id, p.section_id FROM conversations c JOIN conversations p ON p.id = c.parent_id
        WHERE c.app_path IS NOT NULL`,
    )
    .all() as { id: string; section_id: string | null }[]
  for (const r of rows) {
    setParent(r.id, null)
    getDb().prepare('UPDATE conversations SET section_id = COALESCE(section_id, ?) WHERE id = ?').run(r.section_id, r.id)
  }
  if (rows.length) console.log(`[threads] ${rows.length} side chat(s) with an app of their own moved to the top`)
}

/**
 * Hang a conversation under another, or at the top (null). The routine that
 * runs in it, if any, follows — its `conversation_id` is the same fact — so
 * its next fire does not put it back. False when the parent is unknown, would
 * close a loop, or the conversation has an app (only a chat at the top has one).
 */
export function setParent(id: string, requested: string | null): boolean {
  const db = getDb()
  if (requested && !getConv(requested)) return false
  // Under a thread means under its chat: threads go one level deep.
  const parentId = chatOf(requested)
  if (parentId === id || wouldCycle(id, parentId)) return false
  if (parentId && getConv(id)?.app_path) return false
  // A chat that becomes a thread brings its threads along, beside it under
  // the new chat, and the routines attached to it are attached there too.
  if (parentId) {
    db.prepare('UPDATE conversations SET parent_id = ? WHERE parent_id = ?').run(parentId, id)
    for (const table of ['crons', 'webhooks']) {
      db.prepare(`UPDATE ${table} SET conversation_id = ? WHERE conversation_id = ?`).run(parentId, id)
    }
  }
  // Hung under a chat, it is no longer filed on its own: it sits where its parent is.
  db.prepare(`UPDATE conversations SET parent_id = ?${parentId ? ', section_id = NULL' : ''} WHERE id = ?`).run(parentId, id)
  for (const table of ['crons', 'webhooks']) {
    db.prepare(`UPDATE ${table} SET conversation_id = ? WHERE thread_id = ?`).run(parentId, id)
  }
  if (parentId === null) db.prepare('UPDATE conversations SET parent_message_id = NULL WHERE id = ?').run(id)
  emitGlobalEvent({ type: 'conversation_changed', conversation_id: id })
  return true
}

/**
 * The routine's conversation, opened on first use — or again after it was
 * deleted. Its parent is re-read from the routine on every fire, so
 * re-attaching a routine takes effect on its next run.
 */
export function ensureThread(
  table: RoutineTable,
  entry: RoutineRef,
  notify: ConvRow['notify'] = 'auto',
): ConvRow {
  // A routine belongs to a chat: attached to a thread, it runs under that thread's chat.
  const parentId = chatOf(entry.conversation_id)
  const existing = getConv(entry.thread_id)
  // Under a chat the routine's own conversation only holds its settings.
  const hidden = parentId ? 1 : 0
  if (existing && existing.hidden !== hidden) {
    getDb().prepare('UPDATE conversations SET hidden = ? WHERE id = ?').run(hidden, existing.id)
    existing.hidden = hidden
  }
  if (existing) {
    if (existing.parent_id !== parentId && !wouldCycle(existing.id, parentId)) {
      if (parentId) getDb().prepare('UPDATE conversations SET parent_id = ? WHERE parent_id = ?').run(parentId, existing.id)
      getDb().prepare('UPDATE conversations SET parent_id = ? WHERE id = ?').run(parentId, existing.id)
      return getConv(existing.id)!
    }
    return existing
  }

  const id = uuid()
  getDb()
    .prepare(
      // Explicit NULL model: the column default is a stale id, and NULL means
      // "the instance default" — what talking in it should use. The routine's
      // own model is passed per run.
      `INSERT INTO conversations (id, title, model, effort, last_read_at, notify, parent_id, hidden)
       VALUES (?, ?, NULL, 'default', unixepoch(), ?, ?, ?)`,
    )
    .run(id, entry.name, notify, parentId, hidden)
  getDb().prepare(`UPDATE ${table} SET thread_id = ? WHERE id = ?`).run(id, entry.id)
  entry.thread_id = id
  return getConv(id)!
}

/** Re-point a routine's conversation at the chat it now hangs under. */
export function syncThreadParent(threadId: string | null, parentId: string | null): void {
  if (!threadId) return
  const conv = getConv(threadId)
  if (!conv || conv.parent_id === parentId || wouldCycle(threadId, parentId)) return
  // Its own threads (one per call, while it was under no chat) come along,
  // beside it under the chat: nothing hangs under a thread.
  if (parentId) getDb().prepare('UPDATE conversations SET parent_id = ? WHERE parent_id = ?').run(parentId, threadId)
  getDb().prepare('UPDATE conversations SET parent_id = ? WHERE id = ?').run(parentId, threadId)
  emitGlobalEvent({ type: 'conversation_changed', conversation_id: threadId })
}

/**
 * Where a run of a routine happens. Under no chat: the routine's own
 * conversation, run after run. Under a chat: a new thread there, unlisted
 * (`run_pending`) until the run says something — or, for a call whose `key`
 * was seen before (a reply in the same email exchange), the thread that key
 * opened, brought back from the Archive if need be, its session resumed.
 * A webhook under no chat set to open a thread per call gets the same, under
 * its own conversation.
 */
export function runTarget(
  table: RoutineTable,
  entry: RoutineRef & { thread_per_fire?: number },
  home: ConvRow,
  key: string | null,
  /** archive.ts's, passed in: it imports from here. */
  unarchive?: (id: string) => unknown,
): { conv: ConvRow; resume: boolean } {
  const perRun = !!home.hidden || (table === 'webhooks' && !!entry.thread_per_fire)
  if (!perRun) return { conv: home, resume: false }
  const db = getDb()
  const fireKey = key ? `${entry.id}:${key}` : null
  if (fireKey) {
    const existing = db.prepare('SELECT * FROM conversations WHERE fire_key = ? ORDER BY created_at DESC LIMIT 1').get(fireKey) as ConvRow | undefined
    if (existing) {
      if (existing.archived_at) unarchive?.(existing.id)
      return { conv: { ...existing, archived_at: null }, resume: !!existing.claude_session_id }
    }
  }
  const parentId = chatOf(entry.conversation_id) ?? home.id
  const id = uuid()
  db.prepare(
    `INSERT INTO conversations (id, title, model, effort, last_read_at, notify, parent_id, fire_key, run_pending, routine_of)
     VALUES (?, ?, NULL, 'default', unixepoch(), ?, ?, ?, 1, ?)`,
  ).run(id, UNTITLED, home.notify, parentId, fireKey, `${table === 'crons' ? 'cron' : 'webhook'}:${entry.id}`)
  return { conv: getConv(id)!, resume: false }
}

/** A run's thread is shown: it asked, reported or failed. */
export function revealRunThread(conversationId: string): void {
  const r = getDb().prepare('UPDATE conversations SET run_pending = 0 WHERE id = ? AND run_pending = 1').run(conversationId)
  if (r.changes) emitGlobalEvent({ type: 'conversation_changed', conversation_id: conversationId })
}

/**
 * A run closed in a thread opened for it. With something to say (or a
 * failure), the thread shows. With nothing — quiet, or stopped by the person —
 * it goes: the run's line stays in the routine's log, kept on the chat, and
 * the thread and its messages are deleted. Returns true when it went.
 */
export function settleRunThread(run: RunRow, quiet: boolean): boolean {
  const conv = getConv(run.conversation_id)
  if (!conv?.run_pending) return false
  // Another run still working here (a follow-up landed meanwhile): leave it.
  const others = getDb()
    .prepare(`SELECT 1 FROM runs WHERE conversation_id = ? AND id != ? AND status IN ('running', 'needs_you') LIMIT 1`)
    .get(conv.id, run.id)
  if (others) return false
  if (!quiet && run.status !== 'stopped') {
    revealRunThread(conv.id)
    return false
  }
  const db = getDb()
  const chat = conv.parent_id
  if (!chat) {
    revealRunThread(conv.id)
    return false
  }
  db.transaction(() => {
    db.prepare('UPDATE runs SET conversation_id = ? WHERE conversation_id = ?').run(chat, conv.id)
    db.prepare('DELETE FROM conversations WHERE id = ?').run(conv.id)
  })()
  emitGlobalEvent({ type: 'conversations_removed', ids: [conv.id] })
  return true
}

/**
 * Boot: what changed on 2026-12-05. A routine under a chat used to run in its
 * own conversation, listed under the chat; it is now only where its settings
 * live. What it said there moves to a conversation of its own, put away in
 * the Archive (which deletes it after a week), and it is hidden. Threads left
 * unlisted by a run the restart cut short are shown: that run failed.
 */
export function retireRoutineConversations(): void {
  const db = getDb()
  let moved = 0
  for (const table of ['crons', 'webhooks'] as const) {
    const rows = db
      .prepare(
        `SELECT r.id, r.name, r.thread_id, c.parent_id FROM ${table} r JOIN conversations c ON c.id = r.thread_id
          WHERE r.conversation_id IS NOT NULL AND c.hidden = 0`,
      )
      .all() as { id: string; name: string; thread_id: string; parent_id: string | null }[]
    for (const r of rows) {
      db.transaction(() => {
        const has = db.prepare('SELECT 1 FROM messages WHERE conversation_id = ? LIMIT 1').get(r.thread_id)
        if (has) {
          const id = uuid()
          db.prepare(
            `INSERT INTO conversations (id, title, model, effort, last_read_at, notify, parent_id, archived_at, routine_of)
             SELECT ?, ?, NULL, 'default', unixepoch(), notify, parent_id, unixepoch(), ? FROM conversations WHERE id = ?`,
          ).run(id, `${r.name} — earlier runs`, `${table === 'crons' ? 'cron' : 'webhook'}:${r.id}`, r.thread_id)
          db.prepare('UPDATE messages SET conversation_id = ? WHERE conversation_id = ?').run(id, r.thread_id)
          db.prepare('UPDATE runs SET conversation_id = ? WHERE conversation_id = ?').run(id, r.thread_id)
          db.prepare('UPDATE conversations SET claude_session_id = NULL, pending_question = NULL WHERE id = ?').run(r.thread_id)
          moved++
        }
        db.prepare('UPDATE conversations SET hidden = 1 WHERE id = ?').run(r.thread_id)
      })()
    }
  }
  const stale = db
    .prepare(
      `UPDATE conversations SET run_pending = 0 WHERE run_pending = 1
         AND NOT EXISTS (SELECT 1 FROM runs WHERE conversation_id = conversations.id AND status IN ('running', 'needs_you'))`,
    )
    .run()
  if (moved || stale.changes) console.log(`[threads] routine conversations retired: ${moved}; run threads shown after a restart: ${stale.changes}`)
}

/**
 * The prompt block a routine's run starts with. A run is nobody's message, so
 * the model is told what it is and, by its chat's notify mode, how the user
 * hears about it (notify.ts) — in Auto, a routine that fires hourly stays
 * silent unless it calls the notify tool.
 */
export function routineRunPrompt(
  name: string,
  kind: 'cron' | 'webhook',
  parent: { id: string; title: string } | null | undefined,
  mode: ConvRow['notify'],
  id?: string,
): string {
  // The run's own session starts empty: without this it could not know which
  // chat it works for, let alone read what was said there.
  const attached = parent
    ? [
        `It runs in a thread under the chat "${parent.title}" (conversation ${parent.id}). You do not remember that chat; when the task depends on what was said there, read it:`,
        `curl -s -H "X-Internal-Secret: $INTERNAL_SECRET" "$BACKEND_URL/internal/conversations/${parent.id}/messages?limit=20"`,
      ]
    : []
  return [
    '<article data-jarvis="routine-run">',
    `This is a run of the routine "${name}" (${kind === 'cron' ? 'on a schedule' : 'triggered by a webhook'}), not a message typed by the user.`,
    ...attached,
    // Each run starts from nothing, in a thread of its own: what earlier runs
    // saw and did is in the routine's log, not in a conversation to read.
    ...(id
      ? [
          'You do not remember earlier runs, and they are not in this conversation. Their log is — what each was sent and what it answered, newest first; `contains` searches both (an email\'s messageId, say, to tell whether it was already handled):',
          `curl -s -H "X-Internal-Secret: $INTERNAL_SECRET" "$BACKEND_URL/internal/runs?source_id=${id}&limit=20"`,
        ]
      : []),
    ...(parent
      ? ['If this run has something for the user, it becomes a thread under that chat, titled from your answer: make its first line the outcome, in a few words.']
      : []),
    ...routineNotifyLines(mode),
    '</article>',
  ].join('\n')
}

const plain = (text: string) =>
  text
    .replace(/#{1,6}\s+/g, '')
    .replace(/\*{1,3}([^*]+)\*{1,3}/g, '$1')
    .replace(/`{1,3}[^`]*`{1,3}/g, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/^[-*>]\s+/gm, '')
    .replace(/\n+/g, ' ')
    .trim()
    .slice(0, 200)

/**
 * A routine's run closed: tell the person, if it is worth it.
 *
 * `quiet` is the chat's mode speaking (runs.ts finishRun): a quiet run neither
 * moves the conversation up nor counts as unread. A failure always does, and
 * always pushes — Silent must not hide a routine that is stuck. Otherwise only
 * Always pushes here; in Auto the notify tool already pushed when it was
 * called. Stopped runs are the person's own doing and say nothing.
 */
export function reportRun(run: RunRow, quiet: boolean): void {
  const conv = getConv(run.conversation_id)
  if (!conv || run.status === 'stopped') return
  const failed = run.status === 'error' || run.status === 'interrupted'
  const worthy = failed || (run.status === 'done' && !quiet)
  const text = failed ? run.error || 'The run failed.' : (run.result ?? '').trim() || 'Done.'
  if (worthy) {
    getDb().prepare('UPDATE conversations SET updated_at = unixepoch() WHERE id = ?').run(conv.id)
    emitGlobalEvent({ type: 'new_message', conversation_id: conv.id })
  }
  const pushes = failed || (worthy && conv.notify === 'subscribe')
  if (!pushes) return
  pushForConversation(conv.id, conv.title, plain(text).slice(0, 200)).catch((err) =>
    console.error('[push] run push failed:', err),
  )
}

// ── A chat and its threads ─────────────────────────────────────────────
//
// A thread runs on its own session — forked from its chat when it was opened
// on a passage, fresh for a routine — and neither sees the other. Work done in
// one went unnoticed in the other: the same document drafted twice, a decision
// taken in a thread re-asked in the chat. Each now hears, on its next turn,
// what the other said meanwhile.

/** Absolute paths an answer mentions — what a thread made is usually linked in it. */
function pathsIn(text: string): string[] {
  return [...new Set(text.match(/\/jarvis\/[^\s)"'`\]>]+/g) ?? [])].slice(0, 10)
}

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}…` : text)

/** Before the person's turn in a chat: what its threads did since they last wrote here. */
export function threadActivityPrompt(conversationId: string): string | null {
  const db = getDb()
  const since = (db.prepare(
    `SELECT MAX(created_at) AS t FROM messages WHERE conversation_id = ? AND role = 'user'`,
  ).get(conversationId) as { t: number | null }).t ?? 0
  const threads = db.prepare(
    `SELECT id, title FROM conversations WHERE parent_id = ?`,
  ).all(conversationId) as { id: string; title: string }[]
  const blocks: string[] = []
  for (const t of threads) {
    // A private thread's work never reaches another chat's prompt (private.ts).
    if (isPrivateConversation(t.id)) continue
    const answers = db.prepare(
      `SELECT result, created_at FROM messages
        WHERE conversation_id = ? AND role = 'assistant' AND type IS NULL AND result IS NOT NULL AND created_at > ?
          AND COALESCE(metadata, '') NOT LIKE '%"quiet":true%'
        ORDER BY created_at ASC, rowid ASC`,
    ).all(t.id, since) as { result: string; created_at: number }[]
    if (!answers.length) continue
    const last = answers[answers.length - 1]
    const asked = db.prepare(
      `SELECT content FROM messages WHERE conversation_id = ? AND role = 'user' ORDER BY created_at DESC, rowid DESC LIMIT 1`,
    ).get(t.id) as { content: string } | undefined
    const files = pathsIn(answers.map((a) => a.result).join('\n'))
    blocks.push([
      `### Thread "${t.title}" (conversation ${t.id}) — ${answers.length} answer${answers.length > 1 ? 's' : ''}, last at ${new Date(last.created_at * 1000).toISOString()}`,
      ...(asked ? [`Last asked there: ${clip(asked.content.trim(), 300)}`] : []),
      `Last answer: ${clip(last.result.trim(), 1500)}`,
      ...(files.length ? [`Files it mentions: ${files.join(', ')}`] : []),
    ].join('\n'))
  }
  if (!blocks.length) return null
  return [
    '<article data-jarvis="thread-activity">',
    "Threads of this chat (side chats, and routines running under it) moved on since the user last wrote here. They ran in their own sessions: you have not seen this work. Build on it — don't redo a document or a decision a thread already made; read a thread in full with GET /internal/conversations/<id>/messages.",
    '',
    clip(blocks.join('\n\n'), 8000),
    '</article>',
  ].join('\n')
}

/** Before the person's turn in a thread: what was said in its chat since the thread last spoke. */
export function parentActivityPrompt(conv: ConvRow): string | null {
  if (!conv.parent_id) return null
  const db = getDb()
  const parent = getConv(conv.parent_id)
  // Nor does a private chat's reach its threads' (they are made private with
  // it, but one opened before the chat went private is not).
  if (!parent || isPrivateConversation(parent.id)) return null
  // The fork carried the chat up to the thread's opening; after that, the
  // thread knows the chat as of its own last turn.
  const since = Math.max(
    conv.created_at,
    (db.prepare(`SELECT MAX(created_at) AS t FROM messages WHERE conversation_id = ? AND role = 'user'`).get(conv.id) as { t: number | null }).t ?? 0,
  )
  // The latest of it: a thread quiet for months must not be handed its
  // chat's whole history, oldest first, cut off before the part that matters.
  const rows = (db.prepare(
    `SELECT role, content, result FROM messages
      WHERE conversation_id = ? AND type IS NULL AND created_at > ?
        AND (role = 'user' OR result IS NOT NULL)
        AND COALESCE(metadata, '') NOT LIKE '%"quiet":true%'
      ORDER BY created_at DESC, rowid DESC LIMIT 20`,
  ).all(parent.id, since) as { role: string; content: string; result: string | null }[]).reverse()
  if (!rows.length) return null
  const lines = rows.map((r) => `**${r.role === 'user' ? 'User' : 'Jarvis'}:** ${clip(((r.role === 'user' ? r.content : r.result) ?? '').trim(), 1200)}`)
  const files = pathsIn(rows.map((r) => r.result ?? '').join('\n'))
  return [
    '<article data-jarvis="parent-chat-activity">',
    `This thread hangs under the chat "${parent.title}" (conversation ${parent.id}). Since this thread last spoke, the chat went on without it — here is what was said there. Build on it rather than redoing it.`,
    '',
    clip(lines.join('\n\n'), 8000),
    ...(files.length ? ['', `Files mentioned there: ${files.join(', ')}`] : []),
    '</article>',
  ].join('\n')
}

export function validNotify(v: unknown): ConvRow['notify'] {
  return NOTIFY_MODES.includes(v as ConvRow['notify']) ? (v as ConvRow['notify']) : 'auto'
}

/** A webhook's legacy notify word, as the thread's mode. */
export function threadNotifyOf(v: unknown): ConvRow['notify'] {
  return v === 'never' ? 'unsubscribe' : v === 'always' ? 'subscribe' : 'auto'
}

/** Set the notify mode of a routine's conversation. */
export function setThreadNotify(threadId: string | null, notify: ConvRow['notify']): void {
  if (!threadId) return
  getDb()
    .prepare(`UPDATE conversations SET notify = ? WHERE id = ?`)
    .run(notify, threadId)
}

/**
 * Boot: every routine has its thread, so its settings (the thread's notify
 * mode) and its page have somewhere to live before its first run.
 */
export function ensureRoutineThreads(): void {
  for (const table of ['crons', 'webhooks'] as const) {
    const rows = getDb()
      .prepare(
        `SELECT * FROM ${table} r
          WHERE r.thread_id IS NULL
             OR NOT EXISTS (SELECT 1 FROM conversations c WHERE c.id = r.thread_id)`,
      )
      .all() as (RoutineRef & { notify?: string })[]
    for (const row of rows) {
      ensureThread(table, row, table === 'webhooks' ? threadNotifyOf(row.notify) : 'auto')
    }
    if (rows.length) console.log(`[threads] opened ${rows.length} thread(s) for ${table}`)
  }
}

/** A routine renamed: its conversation follows, unless someone renamed it by hand. */
export function renameThread(threadId: string | null, from: string, to: string): void {
  if (!threadId || from === to) return
  // Untitled (a chat made a routine before it said anything): the routine names it.
  const r = getDb()
    .prepare(`UPDATE conversations SET title = ? WHERE id = ? AND title IN (?, ?)`)
    .run(to, threadId, from, UNTITLED)
  if (r.changes) emitConversationEvent(threadId, { type: 'conversation', id: threadId, title: to })
}

/** The routine a thread belongs to, if any. */
export function routineOfThread(threadId: string):
  | { table: RoutineTable; row: Record<string, unknown> & { id: string; name: string } }
  | null {
  for (const table of ['crons', 'webhooks'] as const) {
    const row = getDb().prepare(`SELECT * FROM ${table} WHERE thread_id = ?`).get(threadId) as
      | (Record<string, unknown> & { id: string; name: string })
      | undefined
    if (row) return { table, row }
  }
  return null
}

/**
 * What a person's turn in a routine's conversation is told about it. Talking
 * there is how a routine is changed: the model gets the routine as it stands
 * and the skill that edits it. Small,
 * and sent every turn — the routine can change between two messages, from the
 * Routines page or another chat.
 */
export function threadContextPrompt(conv: ConvRow): string | null {
  const found = routineOfThread(conv.id)
  if (!found) return reportContextPrompt(conv)
  const parent = getConv(conv.parent_id)
  const where = parent
    ? `It hangs under the chat "${parent.title}" (conversation ${parent.id}).`
    : 'It hangs under no chat.'
  const { table, row } = found
  const settings: Record<string, unknown> = {
    kind: table === 'crons' ? 'cron' : 'webhook',
    id: row.id,
    name: row.name,
    ...(table === 'crons' ? { schedule: row.schedule, once: !!row.once } : {}),
    enabled: !!row.enabled,
    prompt: row.prompt,
    model: row.model ?? 'instance default',
    attached_to: parent ? { conversation_id: parent.id, title: parent.title } : null,
    notify: conv.notify,
  }
  return [
    '<article data-jarvis="routine-thread">',
    `This conversation is the routine "${row.name}": every run of it happens here. ${where}`,
    'Its current settings:',
    JSON.stringify(settings, null, 2),
    'If the user asks to change, pause, re-target or delete it, use the `routine-setup` skill. Otherwise this is an ordinary conversation about its runs.',
    '</article>',
  ].join('\n')
}

/** A thread a routine's run opened: the person is answering a report. */
function reportContextPrompt(conv: ConvRow): string | null {
  const [kind, id] = (conv.routine_of ?? '').split(':')
  if (!id) return null
  const row = getDb().prepare(`SELECT id, name FROM ${kind === 'cron' ? 'crons' : 'webhooks'} WHERE id = ?`).get(id) as { id: string; name: string } | undefined
  if (!row) return null
  return [
    '<article data-jarvis="routine-report">',
    `This thread was opened by a run of the routine "${row.name}" (id ${row.id}), to report or ask something; the user is now answering it. Its earlier runs: GET /internal/runs?source_id=${row.id}. To change the routine itself, use the \`routine-setup\` skill.`,
    '</article>',
  ].join('\n')
}

/** Why a routine write points somewhere it can't, or null. */
export function checkRoutineRefs(body: { conversation_id?: string | null; thread_id?: string; notify?: string }): string | null {
  if (body.conversation_id && !getConv(body.conversation_id)) {
    return 'conversation_id must be an existing conversation'
  }
  if (body.thread_id && !getConv(body.thread_id)) {
    return 'thread_id must be an existing conversation'
  }
  if (body.conversation_id && body.thread_id && wouldCycle(body.thread_id, body.conversation_id)) {
    return 'conversation_id cannot be the routine\'s own conversation or one under it'
  }
  if (body.notify !== undefined && !NOTIFY_MODES.includes(body.notify as ConvRow['notify'])) {
    return 'notify must be auto, subscribe, unsubscribe or silent'
  }
  return null
}

/**
 * After a routine was created or changed through the agent's API: give it its
 * thread (the one it was set up in, or a new one), keep the thread's name,
 * parent and notify mode in step, and tell open screens.
 */
export function afterRoutineWrite(
  table: RoutineTable,
  id: string,
  previousName: string | null,
  body: { thread_id?: string; notify?: string },
): Record<string, unknown> & RoutineRef {
  const db = getDb()
  const attached = (db.prepare(`SELECT conversation_id FROM ${table} WHERE id = ?`).get(id) as { conversation_id: string | null } | undefined)?.conversation_id
  // Under a chat, the routine's own conversation is a hidden settings holder:
  // never one the person was writing in, which would vanish from their list.
  if (body.thread_id && !attached) db.prepare(`UPDATE ${table} SET thread_id = ? WHERE id = ?`).run(body.thread_id, id)
  const row = db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id) as Record<string, unknown> & RoutineRef
  const notify = body.notify !== undefined ? validNotify(body.notify) : undefined
  const thread = ensureThread(table, row, notify ?? (table === 'webhooks' ? threadNotifyOf(row.notify) : 'auto'))
  if (notify) setThreadNotify(thread.id, notify)
  renameThread(thread.id, previousName ?? 'New routine', row.name)
  emitGlobalEvent({ type: 'routine_changed', thread_id: thread.id })
  emitGlobalEvent({ type: 'conversation_changed', conversation_id: thread.id })
  return db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id) as Record<string, unknown> & RoutineRef
}
