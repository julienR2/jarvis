// Unit tests for the notification modes and the notify tool. Run: npm --prefix backend test
//
// On the throwaway database the test script points DB_PATH at. A push is seen
// through `notified_at`, which pushForConversation stamps before sending (and
// with no device subscribed, sending is a no-op).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { getDb, initDb, uuid } from './db.js'
import { handleNotifyCall, stripNotifyMarkers, takeAsk, type NotifyMode } from './notify.js'
import { startRun, finishRun, setRunWaiting, runTrigger, listRuns } from './runs.js'
import { initPush } from './push.js'
import { fetchMessagePage } from './routes/conversations.js'

initDb()
initPush()

function chat(notify: NotifyMode, title = `Chat ${uuid().slice(0, 6)}`): string {
  const id = uuid()
  getDb()
    .prepare(`INSERT INTO conversations (id, title, last_read_at, notify, updated_at) VALUES (?, ?, unixepoch(), ?, 0)`)
    .run(id, title, notify)
  return id
}

const conv = (id: string) =>
  getDb().prepare('SELECT notified_at, updated_at FROM conversations WHERE id = ?').get(id) as { notified_at: number | null; updated_at: number }

function runIn(conversationId: string) {
  return startRun({ kind: 'cron', sourceId: 'c', sourceName: 'Routine', conversationId })
}

test('old markers are removed from the text and mean nothing', () => {
  assert.equal(stripNotifyMarkers('[quiet] Nothing new'), 'Nothing new')
  assert.equal(stripNotifyMarkers('[quiet] [push: Invoice filed] Done'), 'Done')
  assert.equal(stripNotifyMarkers('All good.\n\n[push] see above'), 'All good.\n\nsee above')
  assert.equal(stripNotifyMarkers('A [link](x) stays'), 'A [link](x) stays')
})

test('on its own chat, the tool only counts in Auto', () => {
  for (const mode of ['subscribe', 'unsubscribe', 'silent'] as const) {
    const id = chat(mode)
    const r = handleNotifyCall({ sessionKey: id, conversationId: id, summary: 'Hi', push: true })
    assert.ok(r.ok && r.note.startsWith('🔕 Not sent'), mode)
    assert.equal(takeAsk(id), null)
    assert.equal(conv(id).notified_at, null)
  }
  const id = chat('auto')
  const r = handleNotifyCall({ sessionKey: 'key-1', conversationId: id, summary: '  Invoice\n filed ', push: true })
  assert.ok(r.ok && r.note === '🔔 Pushed · Invoice filed')
  assert.ok(conv(id).notified_at)
  assert.deepEqual(takeAsk('key-1'), { push: true, summary: 'Invoice filed' })
  assert.equal(takeAsk('key-1'), null)
})

test('a routine run: Auto is quiet unless notified, Silent always, Always and Badge never', () => {
  const quiet = (mode: NotifyMode, notified: boolean) => {
    const id = chat(mode)
    return finishRun(runIn(id).id, 'done', { result: 'Updated the dashboard', notified })
  }
  assert.equal(quiet('auto', false), true)
  assert.equal(quiet('auto', true), false)
  assert.equal(quiet('silent', true), true)
  assert.equal(quiet('subscribe', false), false)
  assert.equal(quiet('unsubscribe', false), false)
})

test('Always pushes every run, Badge none, and a failure gets through even Silent', () => {
  const always = chat('subscribe')
  finishRun(runIn(always).id, 'done', { result: 'Done' })
  assert.ok(conv(always).notified_at)

  const badge = chat('unsubscribe')
  finishRun(runIn(badge).id, 'done', { result: 'Done' })
  assert.equal(conv(badge).notified_at, null)
  assert.ok(conv(badge).updated_at > 0)

  const silent = chat('silent')
  finishRun(runIn(silent).id, 'done', { result: 'Done' })
  assert.equal(conv(silent).updated_at, 0)
  finishRun(runIn(silent).id, 'error', { error: 'Gmail refused the token' })
  assert.ok(conv(silent).notified_at)
  assert.ok(conv(silent).updated_at > 0)
})

test('another chat gets a note, and its own mode decides', () => {
  const routine = chat('silent', 'Leads routine')
  const dashboard = chat('auto', `Dashboard ${uuid().slice(0, 6)}`)
  const title = (getDb().prepare('SELECT title FROM conversations WHERE id = ?').get(dashboard) as { title: string }).title

  const r = handleNotifyCall({ sessionKey: routine, conversationId: routine, summary: '3 new leads', push: false, chat: title.toLowerCase() })
  assert.ok(r.ok && r.note === `● Badged ${title} · 3 new leads`)
  const note = getDb().prepare('SELECT result, metadata FROM messages WHERE conversation_id = ?').get(dashboard) as { result: string; metadata: string | null }
  assert.equal(note.result, '↪ From "Leads routine" · 3 new leads')
  assert.equal(note.metadata, null)
  assert.equal(conv(dashboard).notified_at, null)
  // Nothing recorded for the routine's own answer.
  assert.equal(takeAsk(routine), null)

  const quietBoard = chat('silent')
  const q = handleNotifyCall({ sessionKey: routine, conversationId: routine, summary: 'x', push: true, chat: quietBoard })
  assert.ok(q.ok && q.note.startsWith('🔕 Added'))
  assert.equal(conv(quietBoard).updated_at, 0)

  const missing = handleNotifyCall({ sessionKey: routine, conversationId: routine, summary: 'x', push: false, chat: 'No such chat' })
  assert.equal(missing.ok, false)
})

test('a run that waited on the person is never quiet, nor are their words', () => {
  const id = chat('auto')
  const run = runIn(id)
  setRunWaiting(run.id, true)
  setRunWaiting(run.id, false)
  getDb()
    .prepare(`INSERT INTO messages (id, conversation_id, role, content, metadata) VALUES (?, ?, 'user', 'Approved', ?)`)
    .run(uuid(), id, JSON.stringify({ run_id: run.id, isolated: true, answer_to: 'q1' }))
  assert.equal(finishRun(run.id, 'done', { result: 'Sent the email', notified: false }), false)
  const stamped = getDb()
    .prepare(`SELECT COUNT(*) AS n FROM messages WHERE conversation_id = ? AND metadata LIKE '%"quiet":true%'`)
    .get(id) as { n: number }
  assert.equal(stamped.n, 0)
})

test('a thread opened per email is put away when its run had nothing to say', async () => {
  const parent = chat('auto')
  const hookId = uuid()
  getDb()
    .prepare(`INSERT INTO webhooks (id, name, token, prompt, conversation_id, thread_per_fire) VALUES (?, 'mail', ?, 'p', ?, 1)`)
    .run(hookId, uuid(), parent)
  const fire = () => {
    const t = chat('auto')
    getDb().prepare('UPDATE conversations SET parent_id = ? WHERE id = ?').run(parent, t)
    const run = startRun({ kind: 'webhook', sourceId: hookId, sourceName: 'mail', conversationId: t, runKey: `k-${t}` })
    getDb()
      .prepare(`INSERT INTO messages (id, conversation_id, role, content, metadata) VALUES (?, ?, 'assistant', 'AR, nothing to do', ?)`)
      .run(uuid(), t, JSON.stringify({ run_id: run.id, isolated: true }))
    return { t, run }
  }
  const archived = (t: string) =>
    (getDb().prepare('SELECT archived_at FROM conversations WHERE id = ?').get(t) as { archived_at: number | null }).archived_at

  const quiet = fire()
  finishRun(quiet.run.id, 'done', { result: 'AR, nothing to do', notified: false })
  await new Promise((r) => setTimeout(r, 50))
  assert.ok(archived(quiet.t))

  const told = fire()
  finishRun(told.run.id, 'done', { result: 'Read this', notified: true })
  assert.equal(archived(told.t), null)

  const asked = fire()
  setRunWaiting(asked.run.id, true)
  finishRun(asked.run.id, 'done', { result: 'Sent', notified: false })
  await new Promise((r) => setTimeout(r, 50))
  assert.equal(archived(told.t), null)
  assert.equal(archived(asked.t), null)
})

test('a run keeps what started it, read on demand, flagged in the lists', () => {
  const id = chat('auto')
  const run = startRun({ kind: 'webhook', sourceId: 'h', sourceName: 'mail', conversationId: id, runKey: `k-${id}`, trigger: 'Triage this.\n\nWebhook payload:\n{}' })
  assert.equal(runTrigger(run.id), 'Triage this.\n\nWebhook payload:\n{}')
  assert.equal(listRuns({ conversationId: id })[0].has_trigger, 1)
  const bare = runIn(id)
  assert.equal(runTrigger(bare.id), null)
})

test('before `asked` existed: a run the person answered is shown in full again at start-up', () => {
  const id = chat('auto')
  const run = runIn(id)
  finishRun(run.id, 'done', { result: 'Sent', notified: false })
  getDb().prepare('UPDATE runs SET asked = 0, quiet = 1 WHERE id = ?').run(run.id)
  const stamp = JSON.stringify({ run_id: run.id, isolated: true, quiet: true })
  getDb().prepare(`INSERT INTO messages (id, conversation_id, role, content, metadata) VALUES (?, ?, 'user', 'Approved', ?)`)
    .run(uuid(), id, JSON.stringify({ run_id: run.id, isolated: true, quiet: true, answer_to: 'q1' }))
  getDb().prepare(`INSERT INTO messages (id, conversation_id, role, content, metadata) VALUES (?, ?, 'assistant', 'Sent it', ?)`).run(uuid(), id, stamp)
  initDb()
  const row = getDb().prepare('SELECT asked, quiet FROM runs WHERE id = ?').get(run.id) as { asked: number; quiet: number }
  assert.deepEqual(row, { asked: 1, quiet: 0 })
  const quietLeft = getDb().prepare(`SELECT COUNT(*) AS n FROM messages WHERE conversation_id = ? AND metadata LIKE '%"quiet":true%'`).get(id) as { n: number }
  assert.equal(quietLeft.n, 0)
})

test('a run opened by a message of the person (a share, the watch) answers them: never quiet, and it did not ask', () => {
  const id = chat('auto')
  const run = startRun({ kind: 'webhook', sourceId: 'h', sourceName: 'send-to-reader', conversationId: id, runKey: `k-${id}`, trigger: 'Send it.' })
  getDb()
    .prepare(`INSERT INTO messages (id, conversation_id, role, content, metadata) VALUES (?, ?, 'user', '', ?)`)
    .run(uuid(), id, JSON.stringify({ attachments: [{ originalName: 'book.epub' }], run_id: run.id, isolated: true }))
  assert.equal(finishRun(run.id, 'done', { result: 'Sent: book.epub', notified: false }), false)
  const row = getDb().prepare('SELECT asked, quiet FROM runs WHERE id = ?').get(run.id) as { asked: number; quiet: number }
  assert.deepEqual(row, { asked: 0, quiet: 0 })
  // Restarting does not take its message for an answer to a question.
  initDb()
  assert.equal((getDb().prepare('SELECT asked FROM runs WHERE id = ?').get(run.id) as { asked: number }).asked, 0)
})

test('before the stamp: the message a webhook run opened with joins it at start-up, and the run is no longer quiet', () => {
  const id = chat('auto')
  const run = startRun({ kind: 'webhook', sourceId: 'h', sourceName: 'send-to-reader', conversationId: id, runKey: `k-${id}` })
  finishRun(run.id, 'done', { result: 'Sent', notified: false })
  const { started_at } = getDb().prepare('SELECT started_at FROM runs WHERE id = ?').get(run.id) as { started_at: number }
  const shared = uuid()
  getDb().prepare(`INSERT INTO messages (id, conversation_id, role, content, metadata, created_at) VALUES (?, ?, 'user', '', ?, ?)`)
    .run(shared, id, JSON.stringify({ attachments: [{ originalName: 'book.epub' }] }), started_at)
  getDb().prepare(`INSERT INTO messages (id, conversation_id, role, content, metadata, created_at) VALUES (?, ?, 'assistant', 'Sent', ?, ?)`)
    .run(uuid(), id, JSON.stringify({ run_id: run.id, isolated: true, quiet: true }), started_at + 4)
  // A cron's run has no message of the person's: one typed in the same second stays theirs.
  const other = chat('auto')
  const cron = runIn(other)
  const typed = uuid()
  getDb().prepare(`INSERT INTO messages (id, conversation_id, role, content, created_at) VALUES (?, ?, 'user', 'hello', ?)`)
    .run(typed, other, (getDb().prepare('SELECT started_at FROM runs WHERE id = ?').get(cron.id) as { started_at: number }).started_at)
  initDb()
  const meta = JSON.parse((getDb().prepare('SELECT metadata FROM messages WHERE id = ?').get(shared) as { metadata: string }).metadata)
  assert.equal(meta.run_id, run.id)
  assert.equal(meta.attachments[0].originalName, 'book.epub')
  assert.equal((getDb().prepare('SELECT quiet FROM runs WHERE id = ?').get(run.id) as { quiet: number }).quiet, 0)
  const quietLeft = getDb().prepare(`SELECT COUNT(*) AS n FROM messages WHERE conversation_id = ? AND metadata LIKE '%"quiet":true%'`).get(id) as { n: number }
  assert.equal(quietLeft.n, 0)
  assert.equal((getDb().prepare('SELECT metadata FROM messages WHERE id = ?').get(typed) as { metadata: string | null }).metadata, null)
})

test('a run with nothing to report is left out of the chat\'s pages — unless that leaves a blank page no routine owns', () => {
  const write = (conversationId: string, text: string, quiet: boolean) => {
    const run = runIn(conversationId)
    getDb()
      .prepare(`INSERT INTO messages (id, conversation_id, role, content, result, metadata) VALUES (?, ?, 'assistant', ?, ?, ?)`)
      .run(uuid(), conversationId, text, text, JSON.stringify({ run_id: run.id, isolated: true }))
    finishRun(run.id, 'done', { result: text, notified: !quiet })
  }
  const texts = (id: string) => fetchMessagePage(id, 50).messages.map((m) => m.result)

  // Among other messages, the quiet ones go.
  const mixed = chat('auto')
  write(mixed, 'nothing new', true)
  write(mixed, 'read this', false)
  write(mixed, 'nothing new either', true)
  assert.deepEqual(texts(mixed), ['read this'])

  // A routine's own conversation may be empty: its runs are in its log.
  const home = chat('auto')
  getDb().prepare(`INSERT INTO crons (id, name, schedule, prompt, thread_id) VALUES (?, 'r', '0 * * * *', 'p', ?)`).run(uuid(), home)
  write(home, 'nothing new', true)
  assert.deepEqual(texts(home), [])

  // Any other is not drawn blank over what it holds.
  const single = chat('auto')
  write(single, 'AR, nothing to do', true)
  assert.deepEqual(texts(single), ['AR, nothing to do'])
})
