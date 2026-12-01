import type { FastifyInstance } from 'fastify'
import { join, extname, sep } from 'path'
import { mkdirSync, createReadStream, readFileSync, statSync } from 'fs'
import { resolveInside } from '../safe-path.js'
import { config } from '../config.js'
import { conversationForAppToken } from '../app-tokens.js'
import { withSwipeBridge } from '../app-swipe-bridge.js'
import { withJarvisBridge } from '../app-jarvis-bridge.js'
import {
  RESERVED_DIR,
  type AppIcon,
  appIconSize,
  buildAppManifest,
  generatedIcon,
  generatedIconSize,
  readAppMeta,
  withManifestLink,
} from '../app-manifest.js'
import { emojiPng, leadingEmoji, withoutLeadingEmoji } from '../emoji-icon.js'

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

  app.get('/*', async (req, reply) => {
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
    const shared = conversationForAppToken(slug, token)
    const viaShareToken = !!shared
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

    // The home-screen install of a shared app (app-manifest.ts): generated,
    // and only ever for a share token — an icon must not carry a session.
    if (filePath.startsWith(`${RESERVED_DIR}/`)) {
      if (!shared) return reply.code(404).send('Not found')
      const appDir = resolveInside(root, join(root, slug))
      if (!appDir) return reply.code(404).send('Not found')
      let html = ''
      try {
        const index = resolveInside(root, join(appDir, 'index.html'))
        if (index) html = readFileSync(index, 'utf8')
      } catch { /* no index.html: the chat's title will do */ }
      const meta = readAppMeta(html)
      // The chat's title is the one the user reads ("🌡️ Temperatures"); the
      // page's <title> is the agent's, often longer.
      const chatTitle = shared.title?.trim() || ''
      const name = withoutLeadingEmoji(chatTitle) || (meta.title && withoutLeadingEmoji(meta.title)) || 'App'
      const emoji = leadingEmoji(chatTitle) || (meta.title ? leadingEmoji(meta.title) : null)
      const ownSize = appIconSize(appDir)
      const emojiImage = !ownSize && emoji ? await emojiPng(emoji) : null
      const icon: AppIcon = ownSize ? { kind: 'app', size: ownSize } : emojiImage ? { kind: 'emoji' } : { kind: 'letter' }
      const file = filePath.slice(RESERVED_DIR.length + 1)
      reply.header('Cache-Control', 'no-cache')
      if (file === 'manifest.webmanifest') {
        return reply.type('application/manifest+json').send(
          buildAppManifest({ slug, token, name, themeColor: meta.themeColor, icon }),
        )
      }
      if (file === 'emoji.png' && emojiImage) return reply.type('image/png').send(emojiImage)
      // The page's favicon, and so a plain shortcut's icon: the best there is.
      if (file === 'icon.png') {
        const own = ownSize ? resolveInside(appDir, join(appDir, 'icon.png')) : null
        if (own) return reply.type('image/png').send(readFileSync(own))
        return reply.type('image/png').send(emojiImage ?? generatedIcon(name, slug, 512))
      }
      const size = generatedIconSize(file)
      if (size) return reply.type('image/png').send(generatedIcon(name, slug, size))
      return reply.code(404).send('Not found')
    }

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
    // Opened from a share link, a page also links its manifest, so the phone
    // can install the app on its own (app-manifest.ts).
    if (mime === 'text/html') {
      let html = withJarvisBridge(withSwipeBridge(readFileSync(realPath, 'utf8')))
      if (shared) html = withManifestLink(html, urlPath, token)
      return reply.send(html)
    }
    return reply.send(createReadStream(realPath))
  })
}
