// Runs — the lifecycle of one cron/webhook fire, persisted.
//
// A run is the missing noun that made background work unmanageable. It ties
// three things together that used to live in three different places (or
// nowhere at all):
//
//   run_key         → which engine session to interrupt, so Stop works
//   conversation_id → where the output lands, so the UI can show it in context
//   status          → whether it is still going, so a refresh doesn't lie
//
// Everything here is deliberately synchronous and small: the run row is written
// on the same tick as the fire, so a crash between "fired" and "recorded" is
// not a state the rest of the code has to reason about.

import { getDb, uuid } from './db.js'
import { emitConversationEvent , emitGlobalEvent } from './sse.js'
import { interruptConversation } from './engine.js'
import { reportRun, revealRunThread, settleRunThread } from './threads.js'
import { titleRunThread } from './titles.js'
import { ACTIVE_RUN_STATUSES, type ConvRow, type RunRow, type RunKind, type RunStatus } from './types.js'

const ACTIVE_SQL = `(${ACTIVE_RUN_STATUSES.map((s) => `'${s}'`).join(', ')})`
const isActive = (status: RunStatus) => ACTIVE_RUN_STATUSES.includes(status)

const RUNS_PAGE_SIZE = 50

/** Whether the run's trigger was recorded: its card offers to unfold it. */
const HAS_TRIGGER = `EXISTS (SELECT 1 FROM run_triggers t WHERE t.run_id = r.id) AS has_trigger,
  (SELECT substr(t.prompt, 1, 300) FROM run_triggers t WHERE t.run_id = r.id) AS trigger_preview`

/** The engine key a run answers to: its own, or the conversation's. */
export function runSessionKey(run: RunRow): string {
  return run.run_key ?? run.conversation_id
}

export function getRun(id: string): RunRow | undefined {
  return getDb().prepare('SELECT * FROM runs WHERE id = ?').get(id) as RunRow | undefined
}

/**
 * Push the conversation's current run list to its SSE clients.
 *
 * Sent as the whole list rather than a delta: it is a handful of rows, the
 * client wants exactly this shape to render, and a dropped delta would leave a
 * stale Stop button pointing at a run that already finished.
 */
function emitRuns(conversationId: string): void {
  emitConversationEvent(conversationId, {
    type: 'runs',
    runs: activeRuns(conversationId),
  })
  // Also app-wide, as a nudge rather than a payload: the Activity page and the
  // sidebar dot are not inside any conversation, and they know how to refetch
  // the shape they need.
  emitGlobalEvent({ type: 'runs', conversation_id: conversationId })
}

export function startRun(opts: {
  kind: RunKind
  sourceId: string | null
  sourceName: string
  conversationId: string
  /** Throwaway engine key for an isolated run; omit when inheriting. */
  runKey?: string
  /** What started it — the prompt as sent, payload included — shown on its card on demand. */
  trigger?: string
}): RunRow {
  const id = uuid()
  getDb()
    .prepare(
      `INSERT INTO runs (id, kind, source_id, source_name, conversation_id, run_key, inherit_context, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'running')`,
    )
    .run(
      id,
      opts.kind,
      opts.sourceId,
      opts.sourceName,
      opts.conversationId,
      opts.runKey ?? null,
      opts.runKey ? 0 : 1,
    )
  if (opts.trigger) {
    getDb().prepare('INSERT INTO run_triggers (run_id, prompt) VALUES (?, ?)').run(id, opts.trigger)
  }
  const run = getRun(id)!
  emitRuns(opts.conversationId)
  return run
}

/** What started a run, if it was recorded (runs since run_triggers existed). */
export function runTrigger(id: string): string | null {
  const row = getDb().prepare('SELECT prompt FROM run_triggers WHERE run_id = ?').get(id) as { prompt: string } | undefined
  return row?.prompt ?? null
}

/**
 * Close a run out. Idempotent: the done and error paths can both fire for one
 * run (an error mid-turn followed by the session closing), and whichever lands
 * first wins — re-closing would overwrite a real error with a bland
 * `interrupted`.
 */
export function finishRun(
  id: string,
  status: Exclude<RunStatus, 'running' | 'needs_you'>,
  detail?: { result?: string; error?: string; notified?: boolean },
): boolean {
  const run = getRun(id)
  if (!run || !isActive(run.status)) return false
  // A run that asked the person something has something to show, whatever its
  // last turn said: the question, their answer, what came of it. So has one
  // started by a message of theirs (a share, the watch): it answers them, the
  // way any message is answered — "nothing to report" is for work nobody asked for.
  const quiet = status === 'done' && !run.asked && !openedByPerson(id) && quietByMode(run.conversation_id, !!detail?.notified) ? 1 : 0
  getDb()
    .prepare(
      `UPDATE runs SET status = ?, ended_at = unixepoch(), result = ?, error = ?, quiet = ?
        WHERE id = ? AND status IN ${ACTIVE_SQL}`,
    )
    .run(status, detail?.result ?? null, detail?.error ?? null, quiet, id)
  if (quiet) markQuietMessages(id)
  emitRuns(run.conversation_id)
  // A thread opened for this run: shown if it had something to say, else
  // deleted, the run's line kept on the chat (threads.ts).
  if (settleRunThread(getRun(id)!, quiet === 1)) return quiet === 1
  reportRun(getRun(id)!, quiet === 1)
  if (quiet) putAwayIfEmpty(getRun(id)!)
  return quiet === 1
}

/**
 * A webhook that opens a thread per call (one per email) opened this one for a
 * run that then had nothing to report: the thread is put away rather than left
 * in the sidebar with nothing to show. It goes to the Archive, not the bin —
 * the next email of the same exchange brings it back (webhooks.ts fireTarget),
 * and otherwise it is deleted a week later. A thread that already said
 * something, or holds anything else, stays.
 */
function putAwayIfEmpty(run: RunRow): void {
  if (run.kind !== 'webhook' || !run.source_id) return
  const db = getDb()
  const hook = db.prepare('SELECT thread_per_fire, thread_id FROM webhooks WHERE id = ?').get(run.source_id) as
    | { thread_per_fire: number; thread_id: string | null }
    | undefined
  if (!hook?.thread_per_fire || hook.thread_id === run.conversation_id) return
  const conv = db.prepare('SELECT parent_id, archived_at FROM conversations WHERE id = ?').get(run.conversation_id) as
    | Pick<ConvRow, 'parent_id' | 'archived_at'>
    | undefined
  if (!conv?.parent_id || conv.archived_at) return
  const busy = db
    .prepare(
      `SELECT 1 FROM messages
        WHERE conversation_id = ?
          AND (created_at < ? OR (role = 'assistant' AND COALESCE(metadata, '') NOT LIKE '%"quiet":true%'))
       UNION ALL SELECT 1 FROM conversations WHERE parent_id = ?
       UNION ALL SELECT 1 FROM runs WHERE conversation_id = ? AND id != ? AND (quiet = 0 OR status IN ${ACTIVE_SQL})
       LIMIT 1`,
    )
    .get(run.conversation_id, run.started_at, run.conversation_id, run.conversation_id, run.id)
  if (busy) return
  // Loaded when needed: a static import closes a cycle (archive → crons →
  // conversations → runs) that changes the order modules start in.
  import('./archive.js')
    .then(({ archiveConversation }) => {
      archiveConversation(run.conversation_id)
      console.log(`[runs] put away the empty thread ${run.conversation_id} of "${run.source_name}"`)
    })
    .catch((err) => console.error('[runs] could not put the thread away:', err))
}

/** The run opened with a message of the person's (stamped with it, see processMessage). */
function openedByPerson(runId: string): boolean {
  return !!getDb()
    .prepare(
      `SELECT 1 FROM messages
        WHERE role = 'user' AND metadata LIKE '%"run_id"%' AND json_valid(metadata)
          AND json_extract(metadata, '$.run_id') = ? AND json_extract(metadata, '$.answer_to') IS NULL
        LIMIT 1`,
    )
    .get(runId)
}

/**
 * Whether a run that finished has nothing to say, by its chat's mode: Silent
 * never does, Always and Badge always do, and Auto only when the run called
 * the notify tool (notify.ts). What it wrote is not read for it any more.
 */
function quietByMode(conversationId: string, notified: boolean): boolean {
  const row = getDb().prepare('SELECT notify FROM conversations WHERE id = ?').get(conversationId) as Pick<ConvRow, 'notify'> | undefined
  const mode = row?.notify ?? 'auto'
  return mode === 'silent' || (mode === 'auto' && !notified)
}

/**
 * A quiet run's messages say so themselves: the chat's pages leave them out
 * (fetchMessagePage) and the unread count skips them without needing the run
 * row, which is gone from the client's list once the run is old.
 */
export function markQuietMessages(runId?: string): void {
  getDb()
    .prepare(
      `UPDATE messages SET metadata = json_set(metadata, '$.quiet', json('true'))
        WHERE metadata LIKE '%"run_id"%' AND json_valid(metadata)
          AND json_extract(metadata, '$.quiet') IS NULL
          AND json_extract(metadata, '$.run_id') IN (SELECT id FROM runs WHERE quiet = 1 AND (? IS NULL OR id = ?))`,
    )
    .run(runId ?? null, runId ?? null)
}

/**
 * The run's turn is parked on a question or approval — or, with `false`, the
 * answer came and it is working again. Only moves between the two live states;
 * a run that finished meanwhile is left alone.
 */
export function setRunWaiting(id: string, waiting: boolean): void {
  const run = getRun(id)
  if (!run || !isActive(run.status)) return
  const status: RunStatus = waiting ? 'needs_you' : 'running'
  if (run.status === status) return
  getDb()
    .prepare(`UPDATE runs SET status = ?, asked = MAX(asked, ?) WHERE id = ? AND status IN ${ACTIVE_SQL}`)
    .run(status, waiting ? 1 : 0, id)
  // Waiting on the person: its thread shows now, not once the run ends — and
  // titled now, not once its turn ends (after the person answered).
  if (waiting) {
    revealRunThread(run.conversation_id)
    void titleRunThread(run.conversation_id)
  }
  emitRuns(run.conversation_id)
}

/**
 * Put a finished run away: Today stops listing it. The chat keeps what it
 * wrote — this is about the inbox, not the record.
 */
export function dismissRun(id: string): boolean {
  const run = getRun(id)
  if (!run || isActive(run.status)) return false
  getDb().prepare('UPDATE runs SET dismissed = 1 WHERE id = ?').run(id)
  emitGlobalEvent({ type: 'runs', conversation_id: run.conversation_id })
  return true
}

/** The oldest run still in flight anywhere, or undefined when the engine is free of routines. */
export function anyActiveRun(): RunRow | undefined {
  return getDb()
    .prepare(`SELECT * FROM runs WHERE status IN ${ACTIVE_SQL} ORDER BY started_at ASC LIMIT 1`)
    .get() as RunRow | undefined
}

/** Runs still in flight for a conversation, oldest first. */
export function activeRuns(conversationId: string): RunRow[] {
  return getDb()
    .prepare(
      `SELECT r.*, ${HAS_TRIGGER} FROM runs r
        WHERE conversation_id = ? AND status IN ${ACTIVE_SQL}
        ORDER BY started_at ASC`,
    )
    .all(conversationId) as RunRow[]
}

/** A run as the Activity page lists it: with where it wrote, and a cursor. */
export interface RunListRow extends RunRow {
  /** Insertion order — tie-breaker in the paging cursor. */
  seq: number
  conversation_title: string | null
  /** The conversation's section, or that of the chat it hangs under. */
  section_id: string | null
  /** The chat the run's conversation hangs under, if any. */
  parent_id: string | null
}

export function listRuns(opts: {
  conversationId?: string
  /** One routine's runs (its cron or webhook id). */
  sourceId?: string
  /** One or several; omitted = all. */
  statuses?: RunStatus[]
  kind?: RunKind
  /** A section id, or 'none' for conversations outside any section. */
  sectionId?: string
  /** Only runs started at or after this unix time. */
  since?: number
  /** Page cursor: the last row's `started_at` and `seq` — strictly older than both. */
  before?: { startedAt: number; seq: number }
  limit?: number
}): RunListRow[] {
  const where: string[] = []
  const params: unknown[] = []
  if (opts.conversationId) {
    where.push('r.conversation_id = ?')
    params.push(opts.conversationId)
  }
  if (opts.sourceId) {
    where.push('r.source_id = ?')
    params.push(opts.sourceId)
  }
  if (opts.statuses?.length) {
    where.push(`r.status IN (${opts.statuses.map(() => '?').join(',')})`)
    params.push(...opts.statuses)
  }
  if (opts.kind) {
    where.push('r.kind = ?')
    params.push(opts.kind)
  }
  if (opts.sectionId === 'none') {
    where.push('COALESCE(c.section_id, p.section_id) IS NULL')
  } else if (opts.sectionId) {
    where.push('COALESCE(c.section_id, p.section_id) = ?')
    params.push(opts.sectionId)
  }
  if (opts.since) {
    where.push('r.started_at >= ?')
    params.push(opts.since)
  }
  if (opts.before) {
    where.push('(r.started_at < ? OR (r.started_at = ? AND r.rowid < ?))')
    params.push(opts.before.startedAt, opts.before.startedAt, opts.before.seq)
  }
  const limit = Math.min(Math.max(opts.limit ?? RUNS_PAGE_SIZE, 1), 200)
  params.push(limit)
  return getDb()
    .prepare(
      `SELECT r.*, r.rowid AS seq, ${HAS_TRIGGER}, c.title AS conversation_title,
              COALESCE(c.section_id, p.section_id) AS section_id, c.parent_id AS parent_id
         FROM runs r
         LEFT JOIN conversations c ON c.id = r.conversation_id
         LEFT JOIN conversations p ON p.id = c.parent_id
        ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
        ORDER BY r.started_at DESC, r.rowid DESC
        LIMIT ?`,
    )
    .all(...params) as RunListRow[]
}

/**
 * Interrupt a run's engine session and mark it stopped.
 *
 * The row is marked before the interrupt resolves: the engine's soft cancel
 * surfaces as an ordinary `done`, so waiting for it would let the done handler
 * record the run as a normal success.
 */
export async function stopRun(id: string): Promise<boolean> {
  const run = getRun(id)
  if (!run || !isActive(run.status)) return false
  finishRun(id, 'stopped')
  await interruptConversation(runSessionKey(run))
  return true
}

/** Stop every run in flight for a conversation. Used by the chat Stop button. */
export async function stopRunsFor(conversationId: string): Promise<number> {
  const runs = activeRuns(conversationId)
  for (const run of runs) await stopRun(run.id)
  return runs.length
}

/**
 * Boot reconciliation: close out runs the previous process left `running`.
 *
 * Called AFTER the reconnect pass, which re-attaches to whatever the engine
 * still has alive — anything still marked running at that point has no stream
 * behind it and would otherwise show a Stop button forever.
 */
export function reconcileStaleRuns(): void {
  // `needs_you` rows are left alone: the engine keeps a parked turn alive
  // indefinitely, and a re-attach replays its question. One whose session is
  // truly gone is closed by the first answer to it (see questions.ts).
  const stale = getDb()
    .prepare(`SELECT * FROM runs WHERE status = 'running'`)
    .all() as RunRow[]
  if (stale.length === 0) return
  getDb()
    .prepare(
      `UPDATE runs SET status = 'interrupted', ended_at = unixepoch(),
              error = 'Backend restarted while this run was in flight'
        WHERE status = 'running'`,
    )
    .run()
  console.log(`[runs] marked ${stale.length} stale run(s) as interrupted`)
  for (const run of stale) {
    const closed = getRun(run.id)
    // A thread opened for it shows: the run failed.
    if (closed) revealRunThread(closed.conversation_id)
    if (closed) reportRun(closed, false)
  }
  for (const conversationId of new Set(stale.map((r) => r.conversation_id))) {
    emitRuns(conversationId)
  }
}

/** Current status of a run, or undefined when the row is gone. */
export function runStatus(id: string): RunStatus | undefined {
  const row = getDb().prepare('SELECT status FROM runs WHERE id = ?').get(id) as
    | { status: RunStatus }
    | undefined
  return row?.status
}

/** The run behind an engine session key, for the restart-reconnect path. */
export function runByKey(runKey: string): RunRow | undefined {
  return getDb()
    .prepare(`SELECT * FROM runs WHERE run_key = ? AND status IN ${ACTIVE_SQL}`)
    .get(runKey) as RunRow | undefined
}
