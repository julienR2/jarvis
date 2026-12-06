import type { FastifyInstance } from 'fastify'
import { dirname, join, extname, sep } from 'path'
import { mkdirSync, createReadStream, readFileSync, statSync, writeFileSync } from 'fs'
import { resolveInside } from '../safe-path.js'
import { config } from '../config.js'
import { conversationForAppToken } from '../app-tokens.js'
import { withSwipeBridge } from '../app-swipe-bridge.js'
import { withJarvisBridge } from '../app-jarvis-bridge.js'

const MIME: Record<string, string> = {
  '.html': 'text/html',
  '.css': 'text/css',
  '.js': 'application/javascript',
  '.json': 'application/json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.md': 'text/markdown',
  '.xml': 'application/xml',
  '.txt': 'text/plain',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
}

function extractToken(req: any): string | null {
  const qToken = (req.query as any)?.token
  if (qToken) return qToken

  const auth = req.headers.authorization
  if (auth?.startsWith('Bearer ')) return auth.slice(7)

  const cookie = req.headers.cookie || ''
  const match = cookie.match(/jarvis_app=([^;]+)/)
  return match ? match[1] : null
}

export async function appRoutes(app: FastifyInstance) {
  const root = join(config.workspaceDir, 'apps')
  mkdirSync(root, { recursive: true })

  // Saved state. Apps are static, but some accumulate progress worth keeping —
  // a course's scores, a game's save — and localStorage loses it on another
  // device or when site data is cleared. So: one small JSON blob per app,
  // behind the same two ways in as its files. Kept beside the database, outside
  // the served tree and out of the agent's reach, and capped so an app cannot
  // fill the disk.
  const stateDir = join(dirname(config.dbPath), 'app-state')
  mkdirSync(stateDir, { recursive: true })
  const MAX_STATE = 512 * 1024

  async function authorised(req: any, slug: string): Promise<boolean> {
    const token = extractToken(req)
    if (!token) return false
    if (conversationForAppToken(slug, token)) return true
    try {
      await app.jwt.verify(token)
      return true
    } catch {
      return false
    }
  }

  // The slug reaches the filesystem: only what a conversation id is made of.
  const stateFile = (slug: string) => (/^[A-Za-z0-9_-]+$/.test(slug) ? join(stateDir, `${slug}.json`) : null)

  app.get<{ Params: { slug: string } }>('/:slug/state', async (req, reply) => {
    const file = stateFile(req.params.slug)
    if (!file || !(await authorised(req, req.params.slug))) return reply.code(404).send({ error: 'Not found' })
    try {
      return reply.type('application/json').send(readFileSync(file, 'utf8'))
    } catch {
      return { at: null, state: null } // nothing saved yet
    }
  })

  app.put<{ Params: { slug: string } }>('/:slug/state', async (req, reply) => {
    const file = stateFile(req.params.slug)
    if (!file || !(await authorised(req, req.params.slug))) return reply.code(404).send({ error: 'Not found' })
    const body = JSON.stringify({ at: new Date().toISOString(), state: (req.body as any)?.state ?? null })
    if (Buffer.byteLength(body) > MAX_STATE) return reply.code(413).send({ error: 'State too large' })
    writeFileSync(file, body)
    return { ok: true }
  })

  // No X-Frame-Options: the interface frames these pages, and on an apps origin
  // of its own (VITE_APPS_ORIGIN) it is another origin, where helmet's
  // SAMEORIGIN leaves the pane blank. Opening a page still takes its token.
  app.get('/*', { helmet: { frameguard: false } }, async (req, reply) => {
    const token = extractToken(req)
    if (!token) return reply.code(404).send('Not found')

    const urlPath = (req.params as any)['*'] as string
    const slashIdx = urlPath.indexOf('/')
    const slug = slashIdx > 0 ? urlPath.slice(0, slashIdx) : urlPath
    const filePath = slashIdx > 0 ? urlPath.slice(slashIdx + 1) : 'index.html'

    // Two ways in, deliberately different in scope:
    //   - the conversation's own share token: opens this app and nothing else,
    //     revocable by rotating it. This is what shared links carry.
    //   - a logged-in session JWT: the owner viewing their own app in the
    //     preview pane, where minting a share link would be pointless friction.
    // The share token is checked first so a shared link never depends on the
    // recipient happening to hold a session.
    const viaShareToken = !!conversationForAppToken(slug, token)
    if (!viaShareToken) {
      try {
        await app.jwt.verify(token)
      } catch {
        return reply.code(404).send('Not found')
      }
    }

    reply.header(
      'Set-Cookie',
      `jarvis_app=${token}; HttpOnly; SameSite=Strict; Path=/api/apps; Max-Age=86400`,
    )

    const fullPath = join(root, slug, filePath || 'index.html')

    // Prevent path traversal. The trailing separator matters: without it a
    // slug of ".." satisfies startsWith(root) via sibling dirs like apps-archive.
    if (!fullPath.startsWith(root + sep)) {
      return reply.code(404).send('Not found')
    }
    // ...and again once symlinks are resolved: the agent writes this tree, and
    // a link it plants can point into the backend's data (see safe-path.ts).
    const realPath = resolveInside(root, fullPath)
    if (!realPath) return reply.code(404).send('Not found')

    try {
      const stat = statSync(realPath)
      if (!stat.isFile()) return reply.code(404).send('Not found')
    } catch {
      return reply.code(404).send('Not found')
    }

    const mime = MIME[extname(fullPath).toLowerCase()] || 'application/octet-stream'
    reply.type(mime)
    // Pages carry the bridges: a swipe on the app opens the sidebar, and
    // `window.jarvis` talks to the chat through the page around the frame.
    if (mime === 'text/html') return reply.send(withJarvisBridge(withSwipeBridge(readFileSync(realPath, 'utf8'))))
    return reply.send(createReadStream(realPath))
  })
}
