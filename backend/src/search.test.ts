/**
 * Who finds what: the person's search reads everything of theirs that is
 * listed; the agent's never reads a private chat.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'crypto'
import { getDb, initDb } from './db.js'
import { searchDocs, searchMessages } from './search.js'

initDb()

const word = `needle${Date.now()}`

function chat(title: string, extra: { hidden?: number; run_pending?: number } = {}, model: string | null = null) {
  const id = randomUUID()
  const db = getDb()
  db.prepare('INSERT INTO conversations (id, title, hidden, run_pending) VALUES (?, ?, ?, ?)').run(id, title, extra.hidden ?? 0, extra.run_pending ?? 0)
  db.prepare("INSERT INTO messages (id, conversation_id, role, content, model) VALUES (?, ?, 'user', ?, ?)").run(randomUUID(), id, `before ${word} after`, model)
  return id
}

const open = chat('Open')
const priv = chat('Private', {}, 'local:some-model')
const hidden = chat('Hidden', { hidden: 1 })
const pending = chat('Pending', { run_pending: 1 })

test('the agent never finds a private chat; the person does', () => {
  const agent = searchMessages(word, { limit: 20, forAgent: true }).map((m) => m.conversation_id)
  assert.ok(agent.includes(open))
  assert.ok(!agent.includes(priv))
  const person = searchMessages(word, { limit: 20, forAgent: false }).map((m) => m.conversation_id)
  assert.deepEqual(person.sort(), [open, priv].sort())
})

test('documents are found by title, in chats and categories, not in unlisted chats', () => {
  const db = getDb()
  const section = randomUUID()
  db.prepare('INSERT INTO sections (id, name) VALUES (?, ?)').run(section, 'Garden')
  const tab = (conv: string) => db.prepare("INSERT INTO conversation_tabs (id, conversation_id, kind, target, title) VALUES (?, ?, 'doc', 'a.md', ?)").run(randomUUID(), conv, `Tab ${word}`)
  tab(open)
  tab(hidden)
  tab(pending)
  db.prepare("INSERT INTO section_docs (id, section_id, kind, target, title) VALUES (?, ?, 'doc', 'b.md', ?)").run(randomUUID(), section, `Pinned ${word}`)
  const found = searchDocs(word, 10)
  assert.deepEqual(found.map((d) => d.home).sort(), ['Garden', 'Open'])
})

test('% and _ are searched as themselves', () => {
  assert.equal(searchMessages(`${word}%after`, { limit: 5, forAgent: false }).length, 0)
  assert.equal(searchDocs('_%_', 5).length, 0)
})
