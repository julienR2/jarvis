// What the Archive deletes after a week, and what it must not.
// Run: npm --prefix backend test
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { getDb, initDb, uuid } from './db.js'
import { ARCHIVE_KEEP_S, purgeExpiredArchive } from './archive.js'

initDb()

const LONG_AGO = Math.floor(Date.now() / 1000) - ARCHIVE_KEEP_S - 3600

function conv(parentId: string | null, archivedAt: number | null): string {
  const id = uuid()
  getDb()
    .prepare('INSERT INTO conversations (id, title, parent_id, archived_at) VALUES (?, ?, ?, ?)')
    .run(id, `C ${id.slice(0, 6)}`, parentId, archivedAt)
  return id
}
function hook(threadId: string, enabled: 0 | 1): string {
  const id = uuid()
  getDb()
    .prepare('INSERT INTO webhooks (id, name, token, prompt, enabled, thread_id, archived_pause) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(id, `hook-${id.slice(0, 6)}`, uuid(), 'Do the thing', enabled, threadId, enabled ? 0 : 1)
  return id
}
const row = (id: string) =>
  getDb().prepare('SELECT archived_at FROM conversations WHERE id = ?').get(id) as { archived_at: number | null } | undefined
const hookExists = (id: string) => !!getDb().prepare('SELECT 1 FROM webhooks WHERE id = ?').get(id)

test('a week on, an archived thread goes, with the routine archiving paused', () => {
  const thread = conv(null, LONG_AGO)
  const paused = hook(thread, 0)
  purgeExpiredArchive()
  assert.equal(row(thread), undefined)
  assert.equal(hookExists(paused), false)
})

test('a routine switched back on keeps its archived thread: it comes back instead', () => {
  const thread = conv(null, LONG_AGO)
  const on = hook(thread, 1)
  purgeExpiredArchive()
  assert.equal(hookExists(on), true)
  assert.equal(row(thread)?.archived_at, null)
  // And it stays, however often the purge runs.
  purgeExpiredArchive()
  assert.equal(hookExists(on), true)
})

test('under an archived chat, the thread of a routine that is on comes back with the chat; the rest goes', () => {
  const chat = conv(null, LONG_AGO)
  const kept = conv(chat, LONG_AGO)
  const plain = conv(chat, LONG_AGO)
  const on = hook(kept, 1)
  purgeExpiredArchive()
  assert.equal(hookExists(on), true)
  assert.equal(row(kept)?.archived_at, null)
  assert.equal(row(chat)?.archived_at, null)
  assert.equal(row(plain), undefined)
})

test('archived less than a week ago: nothing is touched', () => {
  const recent = Math.floor(Date.now() / 1000) - 3600
  const thread = conv(null, recent)
  const paused = hook(thread, 0)
  purgeExpiredArchive()
  assert.equal(row(thread)?.archived_at, recent)
  assert.equal(hookExists(paused), true)
})
