// Threads go one level deep: a chat, its threads, nothing under a thread.
// Run: npm --prefix backend test
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { getDb, initDb, uuid } from './db.js'
import { chatOf, ensureThread, flattenThreads, setParent } from './threads.js'

initDb()

function conv(parentId: string | null = null): string {
  const id = uuid()
  getDb().prepare(`INSERT INTO conversations (id, title, parent_id) VALUES (?, ?, ?)`).run(id, `C ${id.slice(0, 6)}`, parentId)
  return id
}
const parentOf = (id: string) =>
  (getDb().prepare('SELECT parent_id FROM conversations WHERE id = ?').get(id) as { parent_id: string | null }).parent_id

test('chatOf: a chat is its own, a thread is its chat\'s', () => {
  const chat = conv()
  const thread = conv(chat)
  assert.equal(chatOf(chat), chat)
  assert.equal(chatOf(thread), chat)
  assert.equal(chatOf(null), null)
  assert.equal(chatOf('nope'), null)
})

test('hung under a thread, a conversation goes under its chat; a chat brings its threads along', () => {
  const chat = conv()
  const thread = conv(chat)
  const other = conv()
  const otherThread = conv(other)
  assert.equal(setParent(other, thread), true)
  assert.equal(parentOf(other), chat)
  // The chat's own thread came along, beside it — not under it.
  assert.equal(parentOf(otherThread), chat)
  // Under its own thread is under itself: refused.
  assert.equal(setParent(chat, thread), false)
})

test('start-up flattens what nests, and attaches routines to chats', () => {
  const chat = conv()
  const thread = conv(chat)
  const deep = conv(thread)
  const hook = uuid()
  getDb().prepare(`INSERT INTO webhooks (id, name, token, prompt, conversation_id) VALUES (?, ?, ?, 'p', ?)`).run(hook, `h-${hook.slice(0, 6)}`, uuid(), thread)
  flattenThreads()
  assert.equal(parentOf(deep), chat)
  const row = getDb().prepare('SELECT conversation_id FROM webhooks WHERE id = ?').get(hook) as { conversation_id: string }
  assert.equal(row.conversation_id, chat)
})

test('a routine attached to a thread runs under that thread\'s chat', () => {
  const chat = conv()
  const thread = conv(chat)
  const home = ensureThread('crons', { id: uuid(), name: 'r', conversation_id: thread, thread_id: null })
  assert.equal(home.parent_id, chat)
})

// ── A routine under a chat: a thread per run ────────────────────────────────

import { finishRun, setRunWaiting, startRun } from './runs.js'
import { retireRoutineConversations, runTarget } from './threads.js'
import type { ConvRow } from './types.js'

function cronUnder(chat: string | null): { id: string; name: string; conversation_id: string | null; thread_id: string | null } {
  const id = uuid()
  getDb().prepare(`INSERT INTO crons (id, name, schedule, prompt, conversation_id, enabled) VALUES (?, ?, '0 * * * *', 'p', ?, 0)`).run(id, `r-${id.slice(0, 6)}`, chat)
  return getDb().prepare('SELECT id, name, conversation_id, thread_id FROM crons WHERE id = ?').get(id) as never
}
const row = (id: string) => getDb().prepare('SELECT * FROM conversations WHERE id = ?').get(id) as ConvRow | undefined
function fire(entry: ReturnType<typeof cronUnder>) {
  const home = ensureThread('crons', entry)
  const { conv } = runTarget('crons', entry, home, null)
  const run = startRun({ kind: 'cron', sourceId: entry.id, sourceName: entry.name, conversationId: conv.id, runKey: `k-${uuid()}` })
  getDb().prepare(`INSERT INTO messages (id, conversation_id, role, content, result, metadata) VALUES (?, ?, 'assistant', 'x', 'x', ?)`)
    .run(uuid(), conv.id, JSON.stringify({ run_id: run.id, isolated: true }))
  return { home, conv, run }
}

test('under a chat: the routine\'s own conversation is hidden, and each run gets a thread, unlisted while it works', () => {
  const chat = conv()
  const entry = cronUnder(chat)
  const { home, conv: thread } = fire(entry)
  assert.equal(row(home.id)!.hidden, 1)
  assert.notEqual(thread.id, home.id)
  assert.equal(thread.parent_id, chat)
  assert.equal(thread.run_pending, 1)
  assert.equal(thread.routine_of, `cron:${entry.id}`)
  // Under no chat: the routine's own conversation, shown, every run there.
  const solo = cronUnder(null)
  const s = fire(solo)
  assert.equal(s.conv.id, s.home.id)
  assert.equal(row(s.home.id)!.hidden, 0)
})

test('a quiet run: its thread goes, its line stays on the chat; one that reports or asks shows', () => {
  const chat = conv()
  getDb().prepare(`UPDATE conversations SET notify = 'auto' WHERE id = ?`).run(chat)
  const entry = cronUnder(chat)

  const quiet = fire(entry)
  assert.equal(finishRun(quiet.run.id, 'done', { result: 'nothing', notified: false }), true)
  assert.equal(row(quiet.conv.id), undefined)
  const kept = getDb().prepare('SELECT conversation_id, result FROM runs WHERE id = ?').get(quiet.run.id) as { conversation_id: string; result: string }
  assert.deepEqual(kept, { conversation_id: chat, result: 'nothing' })

  const told = fire(entry)
  finishRun(told.run.id, 'done', { result: 'Go now', notified: true })
  assert.equal(row(told.conv.id)!.run_pending, 0)

  const asked = fire(entry)
  setRunWaiting(asked.run.id, true)
  assert.equal(row(asked.conv.id)!.run_pending, 0)

  const stopped = fire(entry)
  finishRun(stopped.run.id, 'stopped')
  assert.equal(row(stopped.conv.id), undefined)

  const failed = fire(entry)
  finishRun(failed.run.id, 'error', { error: 'boom' })
  assert.equal(row(failed.conv.id)!.run_pending, 0)
})

test('start-up: a routine conversation under a chat is emptied into an archived one, and hidden', () => {
  const chat = conv()
  const entry = cronUnder(chat)
  const home = ensureThread('crons', entry)
  // As it was before: shown, with what its runs said.
  getDb().prepare('UPDATE conversations SET hidden = 0 WHERE id = ?').run(home.id)
  const run = startRun({ kind: 'cron', sourceId: entry.id, sourceName: entry.name, conversationId: home.id })
  getDb().prepare(`INSERT INTO messages (id, conversation_id, role, content) VALUES (?, ?, 'assistant', 'old report')`).run(uuid(), home.id)
  retireRoutineConversations()
  assert.equal(row(home.id)!.hidden, 1)
  assert.equal((getDb().prepare('SELECT COUNT(*) AS n FROM messages WHERE conversation_id = ?').get(home.id) as { n: number }).n, 0)
  const moved = getDb().prepare('SELECT conversation_id FROM runs WHERE id = ?').get(run.id) as { conversation_id: string }
  const archive = row(moved.conversation_id)!
  assert.equal(archive.title, `${entry.name} — earlier runs`)
  assert.ok(archive.archived_at)
  assert.equal(archive.parent_id, chat)
  // Run again: nothing more to do.
  retireRoutineConversations()
  assert.equal(row(moved.conversation_id)!.id, archive.id)
})
