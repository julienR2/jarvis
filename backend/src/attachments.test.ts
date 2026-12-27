// Unit tests for where an attachment's file may come from. The backend reads it for
// a local model, and it sees files the agent does not: the database, secrets.json.
// Run: npm --prefix backend test
//
// The local model is a plain http server that keeps what it was sent.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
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

const prompts: string[] = []
const model = createServer(async (req, res) => {
  const body = Buffer.concat(await req.toArray()).toString()
  if (req.url !== '/v1/chat/completions') return res.writeHead(req.url === '/v1/models' ? 200 : 404).end('{"data":[{"id":"stub"}]}')
  prompts.push(body)
  if (!JSON.parse(body).stream) return res.end('{"choices":[{"message":{"content":"Title"}}]}')
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  res.end('data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n')
}).listen(0, '127.0.0.1')
await new Promise((r) => model.once('listening', r))
process.env.LOCAL_LLM_BASE_URL = `http://127.0.0.1:${(model.address() as AddressInfo).port}`

const { connectorApp, agent } = await import('./__fixtures__/connector-app.js')
const { getDb, uuid } = await import('./db.js')
const { processMessage } = await import('./routes/conversations.js')
const { resolveInside } = await import('./safe-path.js')
const app = await connectorApp()
after(async () => { model.close(); await app.close(); rmSync(root, { recursive: true, force: true }) })

const HIDDEN = 'only-the-backend-sees-this'
const hidden = join(data, 'hidden.txt')
writeFileSync(hidden, HIDDEN)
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
/** The person's message, on the local model; resolves with all the model was sent. */
const askLocal = async (conv: any, ...paths: string[]) => {
  prompts.length = 0
  await new Promise((onDone) => processMessage(conv.id, conv, 'and now?', paths.map(file), { model: 'local:stub', onDone }))
  return prompts.join('\n')
}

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

test('nor read for a local model, now or from a message already there', async () => {
  for (const path of outside()) {
    const conv = chat()
    assert.ok(!(await askLocal(conv, path)).includes(HIDDEN), path)
    // Stored under another model before the chat moved to a local one.
    const older = chat()
    getDb().prepare(`INSERT INTO messages (id, conversation_id, role, content, metadata) VALUES (?, ?, 'user', 'x', ?)`)
      .run(uuid(), older.id, JSON.stringify({ attachments: [file(path)] }))
    const sent = await askLocal(older)
    assert.ok(!sent.includes(HIDDEN), path)
    assert.match(sent, /no longer on disk/)
    assert.equal(readFileSync(hidden, 'utf8'), HIDDEN, `${path} was moved`)
  }
  cleanUp()
})

test('private files are read where the person sends them, never through the agent', async () => {
  const conv = chat()
  const mine = join(uploads, 'mine.txt')
  writeFileSync(mine, 'said in private')
  assert.match(await askLocal(conv, mine), /said in private/)
  const moved = join(data, 'private-uploads', conv.id, 'mine.txt')
  assert.ok(existsSync(moved) && !existsSync(mine))
  assert.match(await askLocal(conv), /said in private/)
  // A thread opened with a file uploaded in its chat.
  assert.match(await askLocal(chat(), moved), /said in private/)

  const other = chat()
  assert.equal((await post(other.id, moved)).statusCode, 400)
  // A file of the workspace when it was posted, a link by the time it is read.
  const swapped = join(workspace, 'swapped.txt')
  writeFileSync(swapped, 'x')
  assert.equal((await post(other.id, swapped)).statusCode, 200)
  rmSync(swapped)
  symlinkSync(moved, swapped)
  assert.ok(!(await askLocal(other)).includes('said in private'))
})

test('an upload, and a file the agent wrote, still go through', async () => {
  mkdirSync(join(workspace, 'notes'), { recursive: true })
  writeFileSync(join(workspace, 'notes/a.txt'), 'written by the agent')
  writeFileSync(join(uploads, 'b.txt'), 'uploaded')
  const conv = chat()
  const res = await post(conv.id, join(workspace, 'notes/a.txt'), join(uploads, 'b.txt'))
  assert.equal(res.statusCode, 200)
  const sent = await askLocal(conv)
  assert.match(sent, /written by the agent/)
  assert.match(sent, /uploaded/)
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
