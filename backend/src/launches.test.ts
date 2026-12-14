// Unit tests for the launcher's app launches. Run: npm --prefix backend test
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { oldestKept, parseDay, query, readDays, saveDay, wipe } from './launches.js'

const dir = () => mkdtempSync(join(tmpdir(), 'launches-'))
const l = (pkg: string, at: string) => ({ package: pkg, label: pkg.split('.').pop()!, at })

test('90 days kept, today included', () => {
  assert.equal(oldestKept('2026-12-14'), '2026-09-16')
})

test('a day is checked, and only its three fields kept', () => {
  assert.equal(parseDay({ day: 'today', launches: [] }), null)
  assert.equal(parseDay({ day: '2026-12-13' }), null)
  assert.equal(parseDay({ day: '2026-12-13', launches: [{ label: 'x' }] }), null)
  assert.deepEqual(parseDay({ day: '2026-12-13', launches: [{ package: 'a.b', at: 'T', extra: 1 }] }), {
    day: '2026-12-13',
    launches: [{ package: 'a.b', label: 'a.b', at: 'T' }],
  })
})

test('a day sent twice is kept once; days past 90 are dropped when one is written', () => {
  const d = dir()
  saveDay(d, { day: '2026-09-01', launches: [l('a.old', '2026-09-01T08:00:00+01:00')] }, '2026-09-02')
  saveDay(d, { day: '2026-12-12', launches: [l('a.mail', '2026-12-12T08:00:00+01:00')] }, '2026-12-14')
  saveDay(d, { day: '2026-12-13', launches: [l('a.mail', '2026-12-13T08:00:00+01:00')] }, '2026-12-14')
  saveDay(d, { day: '2026-12-12', launches: [l('a.maps', '2026-12-12T09:00:00+01:00')] }, '2026-12-14')
  assert.deepEqual(readDays(d).map((x) => [x.day, x.launches.map((y) => y.package)]), [
    ['2026-12-12', ['a.maps']],
    ['2026-12-13', ['a.mail']],
  ])
  assert.equal(readFileSync(join(d, 'launches.jsonl'), 'utf8').trim().split('\n').length, 2)
})

test('a query: the days asked, with a count per app, most opened first', () => {
  const d = dir()
  saveDay(d, { day: '2026-12-12', launches: [l('a.mail', '1'), l('a.maps', '2'), l('a.mail', '3')] }, '2026-12-14')
  saveDay(d, { day: '2026-12-13', launches: [l('a.news', '4')] }, '2026-12-14')
  const [day] = query(d, '2026-12-12', '2026-12-12', '2026-12-14')
  assert.equal(day.total, 3)
  assert.deepEqual(day.apps, [{ package: 'a.mail', label: 'mail', count: 2 }, { package: 'a.maps', label: 'maps', count: 1 }])
  assert.equal(query(d, undefined, undefined, '2026-12-14').length, 2)
  // Older than 90 days on the day it is read: no longer there.
  assert.equal(query(d, undefined, undefined, '2027-03-13').length, 0)
  wipe(d)
  assert.equal(existsSync(join(d, 'launches.jsonl')), false)
  assert.deepEqual(query(d), [])
})
