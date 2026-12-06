// The `[latency]` measurements, kept beyond the container's log: Docker keeps
// 30 MB of engine log, a few days of chat. One JSON line per measurement in
// agent/logs/latency.jsonl, rolled over to latency.1.jsonl at 5 MB (about
// 40k lines). scripts/latency-report.mjs reads both.

import { appendFile, mkdir, rename, stat } from 'fs/promises'
import { join } from 'path'

const DIR = join(process.env.CLAUDE_CONFIG_DIR || '/jarvis/agent', 'logs')
const FILE = join(DIR, 'latency.jsonl')
const MAX_BYTES = 5 * 1024 * 1024

export interface LatencyRecord {
  conv: string
  /** first-byte, first-text, turn, tool, ready */
  kind: string
  ms: number
  cold?: boolean
  model?: string
  tool?: string
  [extra: string]: unknown
}

// Appends are chained so lines never interleave and a rollover never races one.
let chain: Promise<void> = Promise.resolve()

export function recordLatency(rec: LatencyRecord): void {
  const line = JSON.stringify({ at: new Date().toISOString(), ...rec }) + '\n'
  chain = chain
    .then(async () => {
      await mkdir(DIR, { recursive: true })
      const size = await stat(FILE).then((s) => s.size, () => 0)
      if (size > MAX_BYTES) await rename(FILE, join(DIR, 'latency.1.jsonl'))
      await appendFile(FILE, line)
    })
    .catch((err) => console.warn('[latency] could not record:', err?.message ?? err))
}
