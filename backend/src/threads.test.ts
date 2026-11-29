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
