// An app belongs to a chat at the top; a side chat works on its chat's.
// Run: npm --prefix backend test
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { getDb, initDb, uuid } from './db.js'
import { registerApp } from './app-chat.js'
import { liftAppThreads, setParent } from './threads.js'

initDb()
const workspace = mkdtempSync(join(tmpdir(), 'jarvis-apps-'))

function conv(parentId: string | null = null, appPath: string | null = null): string {
  const id = uuid()
  getDb().prepare(`INSERT INTO conversations (id, title, parent_id, app_path) VALUES (?, ?, ?, ?)`).run(id, `C ${id.slice(0, 6)}`, parentId, appPath)
  return id
}
const row = (id: string) =>
  getDb().prepare('SELECT parent_id, app_path FROM conversations WHERE id = ?').get(id) as { parent_id: string | null; app_path: string | null }

test('registered from a side chat, the app is its chat\'s', () => {
  const chat = conv()
  const side = conv(chat)
  const app = registerApp(side, workspace)
  assert.deepEqual(app, { conversation_id: chat, app_path: `apps/${chat}`, path: join(workspace, 'apps', chat) })
  assert.equal(row(chat).app_path, `apps/${chat}`)
  assert.equal(row(side).app_path, null)
  assert.ok(existsSync(app!.path))
})

test('a chat that has an app keeps it, named or not', () => {
  const chat = conv(null, 'apps/todos')
  const side = conv(chat)
  assert.equal(registerApp(side, workspace)?.app_path, 'apps/todos')
  assert.equal(registerApp(chat, workspace)?.app_path, 'apps/todos')
  assert.equal(registerApp('nope', workspace), null)
})

test('a chat with an app is not hung under another; one already there comes out', () => {
  const chat = conv()
  const withApp = conv(null, 'apps/x')
  assert.equal(setParent(withApp, chat), false)
  assert.equal(row(withApp).parent_id, null)

  const sideWithApp = conv(chat, 'apps/y')
  const plainSide = conv(chat)
  liftAppThreads()
  assert.equal(row(sideWithApp).parent_id, null)
  assert.equal(row(sideWithApp).app_path, 'apps/y')
  assert.equal(row(plainSide).parent_id, chat)
})
