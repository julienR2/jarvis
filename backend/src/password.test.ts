// Unit tests for changing one's password. Run: npm --prefix backend test
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import bcrypt from 'bcrypt'
import Fastify from 'fastify'

const root = mkdtempSync(join(tmpdir(), 'jarvis-password-'))
Object.assign(process.env, { SECRETS_PATH: join(root, 'secrets.json'), DB_PATH: join(root, 'jarvis.db') })

const { initDb, getDb } = await import('./db.js')
const { authRoutes } = await import('./routes/auth.js')

initDb()
const add = getDb().prepare('INSERT INTO users (id, email, password_hash) VALUES (?, ?, ?)')
add.run(1, 'someone@example.com', bcrypt.hashSync('the-old-one', 10))
add.run(2, 'other@example.com', bcrypt.hashSync('the-old-one', 10))
const app = Fastify()
app.decorate('authenticate', async (req: any, reply: any) => {
  if (!req.headers.authorization) return reply.code(401).send({ error: 'Unauthorized' })
  req.user = { id: 1 }
})
await app.register(authRoutes, { prefix: '/auth' })
after(async () => { await app.close(); rmSync(root, { recursive: true, force: true }) })

const hashOf = (id: number) => (getDb().prepare('SELECT password_hash FROM users WHERE id = ?').get(id) as { password_hash: string }).password_hash
const change = async (payload: object, headers: Record<string, string> = { authorization: 'x' }) => {
  const res = await app.inject({ method: 'POST', url: '/auth/password', payload, headers })
  return [res.statusCode, res.json().error]
}

test('a refused change leaves the password as it was', async () => {
  const before = hashOf(1)
  assert.deepEqual(await change({ currentPassword: 'the-old-one', newPassword: 'the-new-one' }, {}), [401, 'Unauthorized'])
  assert.deepEqual(await change({ newPassword: 'the-new-one' }), [400, 'Current and new password required'])
  assert.deepEqual(await change({ currentPassword: 'the-old-one', newPassword: 'seven77' }), [400, 'Password must be at least 8 characters'])
  assert.deepEqual(await change({ currentPassword: 'not-this-one', newPassword: 'the-new-one' }), [403, 'Current password is incorrect'])
  assert.deepEqual(await change({ currentPassword: 'the-old-one', newPassword: 'the-old-one' }), [400, 'New password must be different from the current one'])
  assert.equal(hashOf(1), before)
})

test('the new password replaces the old one, of that person only', async () => {
  const other = hashOf(2)
  assert.deepEqual(await change({ currentPassword: 'the-old-one', newPassword: 'the-new-one' }), [200, undefined])
  assert.ok(bcrypt.compareSync('the-new-one', hashOf(1)))
  assert.match(hashOf(1), /^\$2b\$10\$/)
  assert.equal(hashOf(2), other)
})
