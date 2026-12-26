// Unit tests for dossiers: the memory's history, its tags, undo and what a
// session is given. Run: npm --prefix backend test
//
// The memory files go to a temp workspace, set before config is read.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

process.env.WORKSPACE_DIR = mkdtempSync(join(tmpdir(), 'jarvis-dossiers-'))

const { getDb, initDb, uuid } = await import('./db.js')
const d = await import('./dossiers.js')

initDb()

function chat(parentId: string | null = null, session: string | null = null): { id: string; title: string; claude_session_id: string | null } {
  const id = uuid()
  getDb()
    .prepare(`INSERT INTO conversations (id, title, last_read_at, notify, parent_id, claude_session_id) VALUES (?, 'Sale', unixepoch(), 'auto', ?, ?)`)
    .run(id, parentId, session)
  return { id, title: 'Sale', claude_session_id: session }
}

const write = (id: string, text: string) => writeFileSync(d.memoryPath(id), text)
const read = (id: string) => readFileSync(d.memoryPath(id), 'utf8')

test('a dossier starts from the template, and its threads work for it', () => {
  const c = chat()
  d.enableDossier(c.id, 'Sell the house')
  assert.equal(read(c.id), d.MEMORY_TEMPLATE)
  const thread = chat(c.id)
  const sub = chat(thread.id)
  assert.equal(d.dossierOf(sub.id)?.conversation_id, c.id)
  assert.equal(d.dossierOf(chat().id), undefined)
})

test('a turn that wrote is recorded once; a routine\'s lines are tagged with its name', () => {
  const c = chat()
  d.enableDossier(c.id, '')
  write(c.id, d.MEMORY_TEMPLATE.replace('## Open\n', '## Open\n- 2026-11-20 — Notary to send the draft\n'))
  d.reconcileMemory(c.id, { conversationId: c.id })
  d.reconcileMemory(c.id, { conversationId: c.id })
  let changes = d.listChanges(c.id)
  assert.equal(changes.length, 1)
  assert.equal(changes[0].source, 'chat')

  write(c.id, read(c.id).replace('## Facts\n', '## Facts\n- 2026-11-21 — Buyer asks for a delay\n'))
  d.reconcileMemory(c.id, { conversationId: c.id, routine: 'Email triage' })
  assert.match(read(c.id), /- 2026-11-21 — Buyer asks for a delay · from: Email triage/)
  changes = d.listChanges(c.id)
  assert.equal(changes[0].source, 'routine:Email triage')
  assert.match(changes[0].after, /· from: Email triage/)
})

test('undo takes one change back and keeps the later ones', () => {
  const c = chat()
  d.enableDossier(c.id, '')
  write(c.id, '# Memory\n\n## Open\n- a\n- b\n')
  d.reconcileMemory(c.id, { conversationId: c.id })
  write(c.id, '# Memory\n\n## Open\n- a\n- c\n')
  d.reconcileMemory(c.id, { conversationId: c.id })
  write(c.id, '# Memory\n\n## Open\n- a\n- c\n- d\n')
  d.reconcileMemory(c.id, { conversationId: c.id })
  const [, middle] = d.listChanges(c.id)
  assert.deepEqual(d.lineDiff(middle.before, middle.after), { added: ['- c'], removed: ['- b'] })
  assert.deepEqual(d.undoChange(c.id, middle.id), { ok: true })
  assert.equal(read(c.id), '# Memory\n\n## Open\n- a\n- b\n- d\n')
  assert.equal(d.listChanges(c.id)[0].source, 'undo')
  assert.deepEqual(d.undoChange(c.id, middle.id), { error: 'Already undone' })
})

test('a session gets the memory in full once, then only what changed', () => {
  const c = chat(null, 'session-1')
  d.enableDossier(c.id, 'Sell the house')
  write(c.id, '# Memory\n- one\n')
  const first = d.dossierContextFor(c)!
  assert.match(first, /data-jarvis="dossier"/)
  assert.match(first, /Purpose: Sell the house/)
  assert.match(first, /- one/)
  assert.equal(d.dossierContextFor(c), null)

  write(c.id, '# Memory\n- two\n')
  const update = d.dossierContextFor(c)!
  assert.match(update, /data-jarvis="dossier-update"/)
  assert.match(update, /Added:\n- two/)
  assert.match(update, /Removed:\n- one/)
  assert.equal(d.dossierContextFor(c), null)

  // Compacted, or an isolated run: the whole of it again.
  d.forgetSeen(c.id)
  assert.match(d.dossierContextFor(c)!, /data-jarvis="dossier"/)
  assert.match(d.dossierContextFor(c, { freshSession: true })!, /data-jarvis="dossier"/)
})

test('the person\'s edit is recorded as theirs, after what Jarvis left pending', () => {
  const c = chat()
  d.enableDossier(c.id, '')
  write(c.id, '# Memory\n- by jarvis\n')
  d.writeMemoryByPerson(c.id, '# Memory\n- by jarvis\n- by me\n')
  const [mine, before] = d.listChanges(c.id)
  assert.equal(mine.source, 'person')
  assert.equal(before.source, 'unknown')
})

test('turning it off keeps the file, and on again finds it', () => {
  const c = chat()
  d.enableDossier(c.id, 'x')
  write(c.id, '# Memory\n- kept\n')
  d.disableDossier(c.id)
  assert.equal(d.dossierOf(c.id), undefined)
  d.enableDossier(c.id, 'x')
  assert.equal(read(c.id), '# Memory\n- kept\n')
})

// ── Tidy-up ──────────────────────────────────────────────────────────────────

const tidy = await import('./dossier-tidy.js')

const MEM = [
  '# Memory', '',
  '## Open',
  '- 2026-11-20 — Notary to send the draft deed',
  '- 2026-11-19 — Buyer to confirm the loan', '',
  '## Decided',
  '- 2026-11-21 — Offer accepted at 412k',
  '- 2026-11-21 — Offer of 412k accepted',
  '- 2026-11-02 — Garden furniture stays', '',
  '## Facts',
  '- Always copy the notary on emails',
  '- 2026-11-22 — Buyer moves in in April · from: Email triage', '',
].join('\n')

test('the tidy-up retires, merges, confirms and adds — by ref, without rewording', () => {
  const { refs } = tidy.numbered(MEM)
  const ref = (needle: string) => [...refs].find(([, i]) => MEM.split('\n')[i].includes(needle))![0]
  const r = tidy.applyOps(MEM, [
    { op: 'retire', line: ref('draft deed'), why: 'done' },
    { op: 'merge', keep: ref('Offer accepted'), drop: [ref('Offer of 412k')] },
    { op: 'confirm', line: ref('moves in') },
    { op: 'add', section: 'Decided', text: '- 2026-11-23 — Deed signed on March 3' },
  ])
  assert.ok(!('error' in r))
  assert.doesNotMatch(r.memory, /draft deed|Offer of 412k|· from:/)
  assert.match(r.memory, /## Decided\n- 2026-11-23 — Deed signed on March 3\n- 2026-11-21 — Offer accepted at 412k/)
  assert.match(r.memory, /- 2026-11-22 — Buyer moves in in April\n/)
  assert.deepEqual(r.summary.retired, [{ line: '- 2026-11-20 — Notary to send the draft deed', why: 'done' }])
  assert.equal(r.summary.merged[0].dropped[0], '- 2026-11-21 — Offer of 412k accepted')
})

test('the tidy-up never removes the person\'s rules, nor more than a fifth, nor adds undated or tagged lines', () => {
  const { refs } = tidy.numbered(MEM)
  const all = [...refs.keys()]
  // Seven bullets: two may go. The rule ("Always…") is skipped, not counted.
  const rule = all.find((r) => MEM.split('\n')[refs.get(r)!].includes('Always'))!
  const one = tidy.applyOps(MEM, [{ op: 'retire', line: rule }])
  assert.ok(!('error' in one) && one.memory === MEM)
  const many = tidy.applyOps(MEM, all.slice(0, 3).map((line) => ({ op: 'retire' as const, line })))
  assert.ok('error' in many)
  const adds = tidy.applyOps(MEM, [
    { op: 'add', section: 'Facts', text: 'No date here' },
    { op: 'add', section: 'Facts', text: '- 2026-11-23 — From an email · from: Email triage' },
  ])
  assert.ok(!('error' in adds) && adds.memory === MEM)
  const tooMany = tidy.applyOps(MEM, Array.from({ length: 7 }, (_, i) => ({ op: 'add' as const, section: 'Facts', text: `- 2026-11-2${i} — fact ${i}` })))
  assert.ok('error' in tooMany)
})

test('the answer\'s operations are read from plain or fenced JSON', () => {
  assert.deepEqual(tidy.parseOps('{"ops":[{"op":"retire","line":"L3"}]}'), [{ op: 'retire', line: 'L3' }])
  assert.deepEqual(tidy.parseOps('Here:\n```json\n{"ops":[]}\n```'), [])
  assert.equal(tidy.parseOps('I could not.'), null)
})

test('a memory that is a link out of the workspace is neither read nor written', async () => {
  const { mkdirSync, rmSync, symlinkSync, existsSync } = await import('fs')
  const outside = join(mkdtempSync(join(tmpdir(), 'jarvis-outside-')), 'secrets.json')
  writeFileSync(outside, 'SECRET')
  // An existing dossier whose memory the agent swapped for a link.
  const c = chat()
  d.enableDossier(c.id, 'Sell the house')
  rmSync(d.memoryPath(c.id))
  symlinkSync(outside, d.memoryPath(c.id))
  assert.equal(d.readMemory(c.id), '')
  assert.ok(!(d.dossierContextFor(c) ?? '').includes('SECRET'))
  d.writeMemoryByPerson(c.id, 'overwritten')
  assert.equal(readFileSync(outside, 'utf8'), 'SECRET')
  assert.equal(d.dossierFile(c.id, 'archive.md') !== null, true)
  // A link planted before the dossier exists, to a file that is not there yet.
  const fresh = chat()
  const missing = join(tmpdir(), `jarvis-missing-${fresh.id}`)
  mkdirSync(d.dossierDir(fresh.id), { recursive: true })
  symlinkSync(missing, d.memoryPath(fresh.id))
  d.enableDossier(fresh.id, 'x')
  assert.equal(existsSync(missing), false)
  // The whole folder as a link.
  const linked = chat()
  mkdirSync(join(process.env.WORKSPACE_DIR!, 'dossiers'), { recursive: true })
  symlinkSync(join(outside, '..'), d.dossierDir(linked.id))
  assert.equal(d.dossierFile(linked.id, 'memory.md'), null)
})
