import type { FastifyInstance } from 'fastify'
import { appendFileSync, createReadStream, mkdirSync, readFileSync, statSync, writeFileSync } from 'fs'
import { randomBytes } from 'crypto'
import { dirname, join } from 'path'
import { config } from '../config.js'
import { postReportToBoard } from '../report-board.js'
import { parseDay, saveDay, wipe } from '../launches.js'

/**
 * The Jarvis Launcher's APK and its version file (docs/launcher.md), written
 * by `deploy --android`. They sit beside the database in agent/data, which the
 * agent's container cannot see: what a phone installs is only ever what a
 * person built and deployed from the host.
 */
export const LAUNCHER_DIR = process.env.LAUNCHER_DIR || join(dirname(config.dbPath), 'launcher')

/**
 * Public, like the login page: the APK holds no secret (the instance's address
 * is asked on first run), and the phone's browser that downloads it — or the
 * launcher checking for an update — has no session to send.
 *
 *   GET /api/launcher/version.json        { versionCode, versionName, sha256, size, apk, apps_origin }
 *   GET /api/launcher/jarvis-launcher.apk
 *
 * `apps_origin` is the one thing the native side needs that only the build
 * knows (VITE_APPS_ORIGIN): where an app link points, for "Copy app link".
 */
export async function launcherRoutes(app: FastifyInstance) {
  app.get('/version.json', async (_req, reply) => {
    let built: Record<string, unknown>
    try {
      built = JSON.parse(readFileSync(join(LAUNCHER_DIR, 'version.json'), 'utf8'))
    } catch {
      return reply.code(404).send({ error: 'No launcher has been built on this instance' })
    }
    reply.header('Cache-Control', 'no-cache')
    return {
      versionCode: built.versionCode,
      versionName: built.versionName,
      sha256: built.sha256,
      size: built.size,
      apk: 'jarvis-launcher.apk',
      apps_origin: process.env.VITE_APPS_ORIGIN?.replace(/\/+$/, '') || null,
    }
  })

  app.get('/jarvis-launcher.apk', async (_req, reply) => {
    const file = join(LAUNCHER_DIR, 'jarvis-launcher.apk')
    let size: number
    try {
      size = statSync(file).size
    } catch {
      return reply.code(404).send({ error: 'No launcher has been built on this instance' })
    }
    reply
      .header('Content-Type', 'application/vnd.android.package-archive')
      .header('Content-Disposition', 'attachment; filename="jarvis-launcher.apk"')
      .header('Content-Length', size)
      .header('Cache-Control', 'no-cache')
    return reply.send(createReadStream(file))
  })

  // ── Feedback from the phone (docs/launcher.md, "Bug reports and health") ──
  // The owner's login only. Kept next to the APK in agent/data/launcher, which
  // the agent's container cannot see: a screenshot shows whatever was on the
  // phone. The dev agent reads them on the host (docs/dev-agent.md); with a
  // board.json, each also lands on the owner's ticket board at once.
  const auth = { preHandler: [app.authenticate] }

  /** A bug report: the screenshot with the owner's marks drawn on it, a comment, and where it came from. */
  app.post<{ Body: { comment?: string; image?: string; meta?: Record<string, unknown> } }>(
    '/reports',
    { ...auth, bodyLimit: 20 * 1024 * 1024 },
    async (req, reply) => {
      const { comment, image, meta } = req.body ?? {}
      const png = typeof image === 'string' && image ? Buffer.from(image, 'base64') : null
      if (png && !png.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
        return reply.code(400).send({ error: 'The screenshot must be a PNG' })
      }
      if (!png && !comment?.trim()) return reply.code(400).send({ error: 'A comment or a screenshot is required' })
      const at = new Date()
      const id = at.toISOString().replace(/[-:]/g, '').replace(/\..+/, '').replace('T', '-') + '-' + randomBytes(3).toString('hex')
      const dir = join(LAUNCHER_DIR, 'reports', id)
      mkdirSync(dir, { recursive: true })
      if (png) writeFileSync(join(dir, 'screenshot.png'), png)
      const report = { id, at: at.toISOString(), comment: comment?.trim() ?? '', meta: meta ?? {} }
      // Onto the owner's ticket board, when board.json names one (report-board.ts).
      let ticket: string | null = null
      try {
        ticket = postReportToBoard(
          { ...report, screenshot: png ? join(dir, 'screenshot.png') : null },
          { launcherDir: LAUNCHER_DIR, stateDir: join(dirname(config.dbPath), 'app-state'), appsDir: join(config.workspaceDir, 'apps') },
        )
      } catch (err) {
        req.log.warn({ err }, 'launcher report: could not post it to the board')
      }
      writeFileSync(
        join(dir, 'report.json'),
        JSON.stringify(
          { ...report, status: ticket ? 'on-board' : 'new', ...(ticket ? { tickets: [ticket] } : {}), screenshot: png ? 'screenshot.png' : null },
          null,
          2,
        ),
      )
      return { id, ticket }
    },
  )

  /** A day's health line from the phone: how much CPU and network the launcher used. One JSON line per day. */
  app.post<{ Body: Record<string, unknown> }>('/health', auth, async (req, reply) => {
    const line = req.body
    if (!line || typeof line !== 'object' || typeof line.day !== 'string') return reply.code(400).send({ error: 'A day is required' })
    mkdirSync(LAUNCHER_DIR, { recursive: true })
    appendFileSync(join(LAUNCHER_DIR, 'health.jsonl'), JSON.stringify({ ...line, received: new Date().toISOString() }) + '\n')
    return { ok: true }
  })

  /**
   * A finished day of app launches (launches.ts): the apps the launcher opened,
   * and when. Sent once a day, again if the phone didn't hear back.
   */
  app.post<{ Body: unknown }>('/launches', { ...auth, bodyLimit: 1024 * 1024 }, async (req, reply) => {
    const day = parseDay(req.body)
    if (!day) return reply.code(400).send({ error: 'A day and its launches are required' })
    saveDay(LAUNCHER_DIR, day)
    return { ok: true }
  })

  /** The owner turned recording off on the phone: what was kept goes too. */
  app.delete('/launches', auth, async () => {
    wipe(LAUNCHER_DIR)
    return { ok: true }
  })
}
