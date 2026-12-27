// Unit tests for where an attachment's file may come from. The agent hands the
// backend paths, and the backend sees files the agent does not: the database, secrets.json.
// Run: npm --prefix backend test
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const root = mkdtempSync(join(tmpdir(), 'jarvis-attachments-'))
const data = join(root, 'data')
const workspace = join(root, 'workspace')
mkdirSync(data)
mkdirSync(workspace)
Object.assign(process.env, {
  WORKSPACE_DIR: workspace, DB_PATH: join(data, 'jarvis.db'), SECRETS_PATH: join(data, 'secrets.json'), ENGINE_URL: 'http://127.0.0.1:1',
})

const { connectorApp, agent } = await import('./__fixtures__/connector-app.js')
const { getDb, uuid } = await import('./db.js')
const { resolveInside } = await import('./safe-path.js')
const app = await connectorApp()
after(async () => { await app.close(); rmSync(root, { recursive: true, force: true }) })

const hidden = join(data, 'hidden.txt')
writeFileSync(hidden, 'only the backend sees this')
const uploads = join(workspace, 'uploads')

const chat = () => {
  const id = uuid()
  getDb().prepare(`INSERT INTO conversations (id, title, last_read_at, notify) VALUES (?, 'Chat', unixepoch(), 'auto')`).run(id)
  return getDb().prepare('SELECT * FROM conversations WHERE id = ?').get(id) as any
}
const file = (path: string) => ({ id: uuid(), filename: 'a.txt', originalName: 'a.txt', mimetype: 'text/plain', url: '/api/uploads/files/a.txt', path })
/** The agent's relay into a chat. */
const post = (id: string, ...paths: string[]) =>
  app.inject({ method: 'POST', url: `/internal/conversations/${id}/messages`, headers: agent, payload: { content: 'read this', attachments: paths.map(file) } })
/** Paths that lead out of the workspace, each its own way. */
function outside(): string[] {
  cleanUp()
  symlinkSync(hidden, join(uploads, 'link.txt'))
  symlinkSync(data, join(uploads, 'dir'))
  return [hidden, join(uploads, '../../data/hidden.txt'), join(uploads, 'link.txt'), join(uploads, 'dir/hidden.txt')]
}
const cleanUp = () => ['link.txt', 'dir'].forEach((n) => rmSync(join(uploads, n), { force: true }))

test('a file outside the workspace is not taken from the agent', async () => {
  const conv = chat()
  for (const path of [...outside(), data, '', 'hidden.txt']) {
    const res = await post(conv.id, path)
    assert.equal(res.statusCode, 400, path)
  }
  assert.equal((await post(conv.id, join(uploads, 'gone.txt'))).statusCode, 400)
  assert.equal(getDb().prepare('SELECT count(*) FROM messages WHERE conversation_id = ?').pluck().get(conv.id), 0)
  cleanUp()
})

test('an upload, and a file the agent wrote, still go through', async () => {
  mkdirSync(join(workspace, 'notes'), { recursive: true })
  writeFileSync(join(workspace, 'notes/a.txt'), 'written by the agent')
  writeFileSync(join(uploads, 'b.txt'), 'uploaded')
  const res = await post(chat().id, join(workspace, 'notes/a.txt'), join(uploads, 'b.txt'))
  assert.equal(res.statusCode, 200)
})

test('a workspace or uploads folder that is itself a link serves nothing', () => {
  assert.equal(resolveInside(uploads, join(uploads, 'b.txt')), join(uploads, 'b.txt'))
  renameSync(uploads, `${uploads}-real`)
  symlinkSync(data, uploads)
  assert.equal(resolveInside(uploads, join(uploads, 'hidden.txt')), null)
  rmSync(uploads)
  renameSync(`${uploads}-real`, uploads)
})

test('removing an app moves nothing from outside the workspace', async () => {
  const conv = chat()
  const kept = join(data, 'private-uploads', conv.id)
  mkdirSync(kept, { recursive: true })
  const apps = join(workspace, 'apps')
  rmSync(apps, { recursive: true, force: true })
  symlinkSync(join(data, 'private-uploads'), apps)
  assert.equal((await app.inject({ method: 'DELETE', url: `/internal/apps/${conv.id}`, headers: agent })).statusCode, 200)
  assert.ok(existsSync(kept))
  rmSync(apps)
  // A real one is still put away.
  mkdirSync(join(apps, conv.id), { recursive: true })
  await app.inject({ method: 'DELETE', url: `/internal/apps/${conv.id}`, headers: agent })
  assert.ok(!existsSync(join(apps, conv.id)))
  assert.ok(existsSync(join(workspace, 'apps-archive', conv.id)))
})
