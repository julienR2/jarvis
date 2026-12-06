#!/usr/bin/env node
// How long Jarvis makes you wait, from the engine's latency records
// (engine/src/latency.ts). From the host:
//
//   node scripts/latency-report.mjs [instance dir] [--days 7]
//
// e.g. `node scripts/latency-report.mjs ../shandra --days 30`. Dictation times
// are in the stt log instead: docker compose logs stt | grep latency

import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const args = process.argv.slice(2)
const daysAt = args.indexOf('--days')
const days = daysAt >= 0 ? Number(args.splice(daysAt, 2)[1]) : 7
const root = resolve(args[0] ?? join(import.meta.dirname, '..'))
const since = Date.now() - days * 86_400_000

const records = ['latency.1.jsonl', 'latency.jsonl']
  .map((f) => join(root, 'agent/logs', f))
  .filter(existsSync)
  .flatMap((f) => readFileSync(f, 'utf8').split('\n'))
  .flatMap((line) => {
    try {
      const r = JSON.parse(line)
      return Date.parse(r.at) >= since ? [r] : []
    } catch {
      return []
    }
  })

if (!records.length) {
  console.log(`No latency records in ${root}/agent/logs for the last ${days} days.`)
  process.exit(0)
}

const pct = (sorted, p) => sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))]
const s = (ms) => (ms >= 10_000 ? `${(ms / 1000).toFixed(0)}s` : `${(ms / 1000).toFixed(1)}s`)
function row(label, list) {
  if (!list.length) return
  const ms = list.map((r) => r.ms).sort((a, b) => a - b)
  console.log(`  ${label.padEnd(34)} ${String(ms.length).padStart(5)}   median ${s(pct(ms, 50)).padStart(5)}   p90 ${s(pct(ms, 90)).padStart(5)}`)
}

console.log(`Last ${days} days, ${root}\n`)
console.log('Waiting for the answer to start')
for (const kind of ['first-byte', 'first-text']) {
  for (const cold of [false, true]) {
    row(`${kind} (${cold ? 'cold start' : 'warm'})`, records.filter((r) => r.kind === kind && !!r.cold === cold))
  }
}
row('CLI start (spawn → ready)', records.filter((r) => r.kind === 'ready'))

console.log('\nWhole answers')
const turns = records.filter((r) => r.kind === 'turn')
row('all', turns)
row('without tools', turns.filter((r) => !r.tools))
row('with tools', turns.filter((r) => r.tools))
for (const model of [...new Set(turns.map((r) => r.model))].sort()) row(`model ${model}`, turns.filter((r) => r.model === model))

console.log('\nSlowest tools (by total time)')
const byTool = new Map()
for (const r of records.filter((x) => x.kind === 'tool')) byTool.set(r.tool, [...(byTool.get(r.tool) ?? []), r])
;[...byTool.entries()]
  .sort((a, b) => b[1].reduce((n, r) => n + r.ms, 0) - a[1].reduce((n, r) => n + r.ms, 0))
  .slice(0, 12)
  .forEach(([tool, list]) => row(tool.replace(/^mcp__/, ''), list))
