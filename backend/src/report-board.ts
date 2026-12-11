import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'fs'
import { randomBytes } from 'crypto'
import { join } from 'path'

/**
 * A launcher bug report, straight onto a ticket board — an ordinary Jarvis app
 * the owner chose (docs/dev-agent.md). Off unless `<launcher dir>/board.json`
 * names that app: `{ "app": "<slug>" }`. Jarvis knows nothing else about the
 * board than the few fields of its saved state written here.
 *
 * The board's page saves the same state file at any moment (re-reading it
 * just before), so: read, add one ticket, write a temp file, rename over.
 * Splitting a report that asks several things, or merging it with a ticket
 * already there, is left to the dev agent.
 */

export interface BoardDirs {
  launcherDir: string // reads board.json
  stateDir: string // apps' saved state: <slug>.json
  appsDir: string // apps' pages: <slug>/shots/<report id>.png
}

export interface Report {
  id: string
  at: string
  comment: string
  screenshot: string | null // absolute path of the saved PNG
  meta: Record<string, unknown>
}

const MAX_STATE = 512 * 1024 // the cap of PUT /apps/:slug/state

/** The board's slug, or null when reports don't go to one. */
export function boardSlug(launcherDir: string): string | null {
  try {
    const { app } = JSON.parse(readFileSync(join(launcherDir, 'board.json'), 'utf8'))
    return typeof app === 'string' && /^[A-Za-z0-9_-]+$/.test(app) ? app : null
  } catch {
    return null
  }
}

/** Adds the report as a ticket at the top of `next`; returns its id, or null if there is no board (or no room). */
export function postReportToBoard(report: Report, dirs: BoardDirs): string | null {
  const slug = boardSlug(dirs.launcherDir)
  if (!slug) return null
  const stateFile = join(dirs.stateDir, `${slug}.json`)

  const images: string[] = []
  if (report.screenshot && existsSync(join(dirs.appsDir, slug))) {
    mkdirSync(join(dirs.appsDir, slug, 'shots'), { recursive: true })
    copyFileSync(report.screenshot, join(dirs.appsDir, slug, 'shots', `${report.id}.png`))
    images.push(`shots/${report.id}.png`)
  }

  let state: any = null
  try {
    state = JSON.parse(readFileSync(stateFile, 'utf8')).state
  } catch {}
  if (!state || typeof state !== 'object') state = { version: 1, tags: [], tickets: [] }
  if (!Array.isArray(state.tickets)) state.tickets = []
  if (!Array.isArray(state.tags)) state.tags = []
  if (!state.tags.includes('launcher')) state.tags.push('launcher')

  const firstLine = report.comment.split('\n').find((l) => l.trim())?.trim() ?? ''
  const title = firstLine ? (firstLine.length > 80 ? firstLine.slice(0, 79) + '…' : firstLine) : 'Launcher bug report'
  const { versionName, device, android } = report.meta as Record<string, unknown>
  const where = [versionName && `version ${versionName}`, device, android && `Android ${android}`].filter(Boolean).join(' · ')
  const top = Math.min(0, ...state.tickets.filter((t: any) => t?.column === 'next').map((t: any) => +t.order || 0)) - 1

  const ticket = {
    id: `r-${report.id}`,
    title,
    column: 'next',
    order: top,
    tags: ['launcher'],
    description: [report.comment || '_(no comment, see the screenshot)_', '', `_From the phone's bug reporter${where ? ` (${where})` : ''}, report \`${report.id}\`._`].join('\n'),
    notes: [],
    waitingOn: 'agent',
    lastNoteSeen: null,
    images,
    source: { kind: 'launcher-report', id: report.id },
    commits: [],
    log: [{ at: report.at, text: 'Reported from the phone.' }],
    created: report.at,
    updated: report.at,
  }
  state.tickets.push(ticket)

  const body = JSON.stringify({ at: new Date().toISOString(), state })
  if (Buffer.byteLength(body) > MAX_STATE) return null // the agent still finds the report as "new"
  const tmp = `${stateFile}.${randomBytes(4).toString('hex')}.tmp`
  mkdirSync(dirs.stateDir, { recursive: true })
  writeFileSync(tmp, body)
  renameSync(tmp, stateFile)
  return ticket.id
}
