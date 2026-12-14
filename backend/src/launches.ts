import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'

/**
 * The phone apps the owner opened from the Jarvis Launcher, and when
 * (docs/launcher.md, "App launches"). Only what the launcher opens itself: no
 * usage-access permission, no time in the app. The phone sends each finished
 * day once; the file holds one line per day, the last 90 days.
 *
 * It sits in agent/data/launcher, hidden from Jarvis's own agent, which reads
 * it through `GET /internal/launches`.
 */
export const KEEP_DAYS = 90
const DAY = /^\d{4}-\d{2}-\d{2}$/

export interface Launch {
  package: string
  label: string
  /** When it was opened, the phone's local time with its offset (ISO 8601). */
  at: string
}

export interface LaunchDay {
  day: string
  launches: Launch[]
}

const file = (dir: string) => join(dir, 'launches.jsonl')

/** The first day still kept on [today]. */
export function oldestKept(today: string): string {
  const d = new Date(today + 'T00:00:00Z')
  d.setUTCDate(d.getUTCDate() - (KEEP_DAYS - 1))
  return d.toISOString().slice(0, 10)
}

/** A day as the phone sent it, or null when it isn't one. Fields other than these three are dropped. */
export function parseDay(body: unknown): LaunchDay | null {
  if (!body || typeof body !== 'object') return null
  const { day, launches } = body as Record<string, unknown>
  if (typeof day !== 'string' || !DAY.test(day) || !Array.isArray(launches)) return null
  const clean: Launch[] = []
  for (const l of launches) {
    if (!l || typeof l !== 'object') return null
    const { package: pkg, label, at } = l as Record<string, unknown>
    if (typeof pkg !== 'string' || !pkg || typeof at !== 'string' || !at) return null
    clean.push({ package: pkg.slice(0, 200), label: typeof label === 'string' ? label.slice(0, 200) : pkg, at: at.slice(0, 40) })
  }
  return { day, launches: clean }
}

export function readDays(dir: string): LaunchDay[] {
  if (!existsSync(file(dir))) return []
  const out: LaunchDay[] = []
  for (const line of readFileSync(file(dir), 'utf8').split('\n')) {
    if (!line.trim()) continue
    try {
      const d = parseDay(JSON.parse(line))
      if (d) out.push(d)
    } catch {
      // A torn line: skip it.
    }
  }
  return out
}

/**
 * Keeps a day the phone sent. A day sent again (the phone retries when it
 * didn't hear back) replaces the first; days past 90 are dropped.
 */
export function saveDay(dir: string, day: LaunchDay, today = new Date().toISOString().slice(0, 10)): void {
  const from = oldestKept(today)
  const days = readDays(dir).filter((d) => d.day !== day.day && d.day >= from)
  if (day.day >= from) days.push(day)
  days.sort((a, b) => a.day.localeCompare(b.day))
  mkdirSync(dir, { recursive: true })
  const tmp = file(dir) + '.tmp'
  writeFileSync(tmp, days.map((d) => JSON.stringify(d) + '\n').join(''))
  renameSync(tmp, file(dir))
}

export function wipe(dir: string): void {
  rmSync(file(dir), { force: true })
}

/** Days from [from] to [to] (both included, either open), each with its launches and the count per app. */
export function query(dir: string, from?: string, to?: string, today = new Date().toISOString().slice(0, 10)) {
  const kept = oldestKept(today)
  return readDays(dir)
    .filter((d) => d.day >= kept && (!from || d.day >= from) && (!to || d.day <= to))
    .map((d) => {
      const counts = new Map<string, { package: string; label: string; count: number }>()
      for (const l of d.launches) {
        const c = counts.get(l.package) ?? { package: l.package, label: l.label, count: 0 }
        c.count++
        counts.set(l.package, c)
      }
      return { day: d.day, total: d.launches.length, apps: [...counts.values()].sort((a, b) => b.count - a.count), launches: d.launches }
    })
}
