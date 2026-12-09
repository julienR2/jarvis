import type { FastifyInstance } from 'fastify'
import { createReadStream, readFileSync, statSync } from 'fs'
import { dirname, join } from 'path'
import { config } from '../config.js'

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
}
