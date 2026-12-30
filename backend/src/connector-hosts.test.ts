// The list of well-known services, and what the simple form of Settings → Connectors
// saves. Run: npm --prefix backend test
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { connectorApp } from './__fixtures__/connector-app.js'
import { knownService } from './connector-hosts.js'
import { createConnector, deleteConnector } from './connectors.js'
import { getDb, uuid } from './db.js'

const app = await connectorApp()
after(() => app.close())
const person = { authorization: 'Bearer test-person' }

test('the rows suggested for a service give the keys its shipped skill reads', () => {
  const skills = join(import.meta.dirname, '../../agent/skills')
  // Shipped: those .gitignore lets through. A checkout also holds its owner's own.
  const ignore = readFileSync(join(import.meta.dirname, '../../.gitignore'), 'utf8')
  const shipped = new Set([...ignore.matchAll(/^!agent\/skills\/([^/\n]+)\/$/gm)].map((m) => m[1]))
  const checked: string[] = []
  for (const dir of readdirSync(skills).filter((d) => shipped.has(d))) {
    const line = readFileSync(join(skills, dir, 'SKILL.md'), 'utf8').split('\n').find((l) => /^Uses the \*\*`/.test(l))
    if (!line) continue
    const id = /`([^`]+)`/.exec(line)![1]
    const expected = [...line.split('. Load')[0].matchAll(/`\$([A-Z_]+)`/g)].map((m) => m[1])
    deleteConnector(id)
    const conn = createConnector({ name: id, fields: knownService(id)!.fields.map((f) => ({ ...f, value: 'x' })) })
    deleteConnector(id)
    assert.deepEqual(conn.fields.map((f) => f.key), expected, id)
    checked.push(id)
  }
  assert.deepEqual(checked.sort(), ['elevenlabs', 'github', 'gmail', 'linear', 'pocketbase', 'slack'])
})

test('the form reads the list, signed in only', async () => {
  const url = '/api/connectors/_services'
  assert.equal((await app.inject({ url })).statusCode, 401)
  const services = (await app.inject({ url, headers: person })).json() as Array<{ match: string; fields: unknown; hosts: string[] }>
  const github = services.find((s) => new RegExp(s.match).test('my-github'))!
  assert.deepEqual(github.fields, [{ label: 'GitHub token', type: 'password' }])
  assert.ok(github.hosts.includes('api.github.com'))
})

test('saved from the simple form, a connector keeps its proxy, hosts and hidden values to the byte', async () => {
  const conn = createConnector({
    name: `svc ${uuid().slice(0, 8)}`,
    fields: [{ label: 'Base URL', value: 'https://svc.example/api', type: 'text' }, { label: 'Token', value: 'one' }, { label: 'Session', value: 'two' }],
    // Two credentials: more than the Advanced part can show.
    proxy: {
      baseUrlField: 'BASE_URL',
      authHeader: { name: 'X-Api-Key', valueField: 'TOKEN', prefix: 'Key ' },
      cookieField: { name: 'sid', valueField: 'SESSION' },
    },
    hideValues: true,
    hosts: ['svc.example', 'files.svc.example'],
  })
  const kept = () => getDb().prepare('SELECT proxy_json, hosts_json, hide_values FROM connectors WHERE id = ?').get(conn.id)
  const before = kept()
  const res = await app.inject({
    method: 'PATCH', url: `/api/connectors/${conn.id}`, headers: person,
    payload: {
      name: 'Renamed', description: '', icon: 'Plug',
      fields: conn.fields.map((f) => (f.key === 'TOKEN' ? { ...f, value: 'changed' } : f)),
    },
  })
  assert.equal(res.statusCode, 200)
  assert.equal(res.json().fields[1].value, 'changed')
  assert.deepEqual(kept(), before)
})
