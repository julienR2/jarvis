// Unit tests for a launcher report landing on the ticket board. Run: npm --prefix backend test
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { postReportToBoard } from './report-board.js'

// board: null means no board.json
function setup(board: unknown = { app: 'board' }) {
  const root = mkdtempSync(join(tmpdir(), 'report-board-'))
  const dirs = { launcherDir: join(root, 'launcher'), stateDir: join(root, 'app-state'), appsDir: join(root, 'apps') }
  mkdirSync(dirs.launcherDir)
  mkdirSync(dirs.stateDir)
  mkdirSync(join(dirs.appsDir, 'board'), { recursive: true })
  if (board !== null) writeFileSync(join(dirs.launcherDir, 'board.json'), JSON.stringify(board))
  const shot = join(root, 'screenshot.png')
  writeFileSync(shot, 'png')
  const state = () => JSON.parse(readFileSync(join(dirs.stateDir, 'board.json'), 'utf8')).state
  return { root, dirs, shot, state }
}

const report = (over: Record<string, unknown> = {}) => ({
  id: '20261211-140023-abcdef',
  at: '2026-12-11T14:00:23.000Z',
  comment: 'spacing issue under the bar\n\nmake 5 col grid',
  screenshot: null as string | null,
  meta: { versionName: '1.0.423', android: '15' },
  ...over,
})

test('without board.json nothing is written', () => {
  const { dirs } = setup(null)
  assert.equal(postReportToBoard(report(), dirs), null)
  assert.deepEqual(readdirSync(dirs.stateDir), [])
})

test('a slug that is not one is ignored', () => {
  const { dirs } = setup({ app: '../etc' })
  assert.equal(postReportToBoard(report(), dirs), null)
})

test('a report becomes a ticket at the top of next, with its screenshot', () => {
  const { dirs, shot, state } = setup()
  writeFileSync(
    join(dirs.stateDir, 'board.json'),
    JSON.stringify({ at: 'x', state: { version: 1, tags: ['apps'], tickets: [{ id: 'a', column: 'next', order: 1 }, { id: 'b', column: 'later', order: -5 }] } }),
  )
  const id = postReportToBoard(report({ screenshot: shot }), dirs)
  assert.equal(id, 'r-20261211-140023-abcdef')
  const s = state()
  assert.deepEqual(s.tags, ['apps', 'launcher'])
  assert.equal(s.tickets.length, 3)
  const t = s.tickets[2]
  assert.equal(t.title, 'spacing issue under the bar')
  assert.equal(t.column, 'next')
  assert.equal(t.order, -1) // above the first of next (1), whatever later holds (-5)
  assert.equal(t.waitingOn, 'agent')
  assert.deepEqual(t.source, { kind: 'launcher-report', id: '20261211-140023-abcdef' })
  assert.match(t.description, /make 5 col grid/)
  assert.match(t.description, /version 1\.0\.423 · Android 15/)
  assert.deepEqual(t.images, ['shots/20261211-140023-abcdef.png'])
  assert.ok(existsSync(join(dirs.appsDir, 'board', 'shots', '20261211-140023-abcdef.png')))
  assert.deepEqual(readdirSync(dirs.stateDir), ['board.json']) // no temp file left
})

test('an empty board is started, and a report without comment gets a title', () => {
  const { dirs, state } = setup()
  postReportToBoard(report({ comment: '' }), dirs)
  const [t] = state().tickets
  assert.equal(t.title, 'Launcher bug report')
  assert.equal(t.order, -1)
  assert.deepEqual(t.images, [])
})

test('a board too full to take it is left alone', () => {
  const { dirs, state } = setup()
  const big = { version: 1, tags: [], tickets: [{ id: 'x', column: 'done', description: 'x'.repeat(520 * 1024) }] }
  writeFileSync(join(dirs.stateDir, 'board.json'), JSON.stringify({ at: 'x', state: big }))
  assert.equal(postReportToBoard(report(), dirs), null)
  assert.equal(state().tickets.length, 1)
})
