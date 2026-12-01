/**
 * Installing a shared app on a phone's home screen.
 *
 * An app opened from its share link gets a web app manifest of its own, so
 * Chrome on Android offers to install *that app* — its name, its icon, full
 * screen — rather than nothing (the page had no manifest), and rather than
 * Jarvis (whose manifest opens the login page). Nothing for the agent to
 * write: the manifest is built here, from what the app already has.
 *
 *   name         the app's <title>, else the chat's title
 *   icon         icon.png in the app folder (square, 512px ideally), else a
 *                generated one: the name's first letter on a colour
 *   colours      the app's <meta name="theme-color">, if any
 *   start_url    the app, carrying the share token. It has to: the app's
 *                cookie lasts a day, and the icon is opened for months.
 *
 * Only on share-token requests. The owner's own preview runs on the session
 * JWT, and an icon must never carry that — it is the whole account.
 *
 * Everything lives under a reserved folder, `__jarvis/`, so it can't collide
 * with an app's own files, and every URL in it is relative: the manifest is
 * resolved against its own URL, wherever the backend is mounted.
 */
import { readFileSync, statSync } from 'fs'
import { deflateSync } from 'zlib'
import { join } from 'path'
import { resolveInside } from './safe-path.js'

export const RESERVED_DIR = '__jarvis'
const MANIFEST = 'manifest.webmanifest'
const APP_ICON = 'icon.png'

/**
 * The manifest <link> and the install button, for a page served at `urlPath`
 * (relative to /api/apps/). Both are for share-link pages only.
 */
export function withManifestLink(html: string, urlPath: string, token: string): string {
  // Relative to the page: /api/apps/<slug> (no slash) sits one level up from
  // the app's folder; every further slash in the path is one more level down.
  const slashes = urlPath.split('/').length - 1
  const base = slashes === 0 ? `${urlPath}/` : '../'.repeat(slashes - 1)
  const href = `${base}${RESERVED_DIR}/${MANIFEST}?token=${encodeURIComponent(token)}`
  // An app that ships its own manifest knows better; the button works with it too.
  const ownManifest = /<link[^>]+rel=["']?manifest/i.test(html)
  const slug = urlPath.split('/')[0].replace(/[^\w.-]/g, '')
  const tags = (ownManifest ? '' : `<link rel="manifest" href="${href}">`) + installButton(slug)
  const head = html.match(/<head[^>]*>/i)
  if (head) return html.replace(head[0], head[0] + tags)
  return tags + html
}

/**
 * A small "Install" pill, shown when Chrome says the page can be installed
 * (`beforeinstallprompt`) — so whoever got the link needn't know the ⋮ menu.
 * Never inside Jarvis's frame, never once installed (Chrome stops firing the
 * event), and gone for good once dismissed. In a shadow root, so the app's
 * CSS can't restyle it and its own can't leak into the app.
 */
function installButton(slug: string): string {
  return `<script>(function () {
  if (window.parent !== window) return
  var key = 'jarvis-install-dismissed-${slug}'
  try { if (localStorage.getItem(key)) return } catch (e) {}
  var fr = /^fr\b/i.test(navigator.language || '')
  var label = fr ? "Installer l'app" : 'Install app'
  var host
  window.addEventListener('beforeinstallprompt', function (e) {
    e.preventDefault()
    if (host) return
    host = document.createElement('div')
    host.setAttribute('data-jarvis-install', '')
    var root = host.attachShadow({ mode: 'open' })
    root.innerHTML = '<style>' +
      ':host{all:initial;position:fixed;z-index:2147483647;left:50%;transform:translateX(-50%);' +
      'bottom:calc(16px + env(safe-area-inset-bottom,0px))}' +
      '.pill{display:flex;align-items:center;gap:2px;background:#211f1c;color:#fff;border-radius:999px;' +
      'box-shadow:0 4px 16px rgba(0,0,0,.25);font:500 15px/1 system-ui,sans-serif}' +
      'button{all:unset;cursor:pointer;padding:12px 8px 12px 18px}' +
      'button.x{padding:12px 16px 12px 8px;opacity:.6;font-size:18px}' +
      '</style><div class="pill"><button class="go"></button><button class="x" aria-label="' +
      (fr ? 'Fermer' : 'Dismiss') + '">×</button></div>'
    root.querySelector('.go').textContent = '⤓ ' + label
    root.querySelector('.go').addEventListener('click', function () {
      e.prompt()
      e.userChoice.then(function (c) { if (c.outcome === 'accepted') host.remove() }, function () {})
    })
    root.querySelector('.x').addEventListener('click', function () {
      try { localStorage.setItem(key, '1') } catch (err) {}
      host.remove()
    })
    document.body.appendChild(host)
  })
  window.addEventListener('appinstalled', function () { if (host) host.remove() })
})()</script>`
}

function decodeEntities(s: string): string {
  return s
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
}

/** What a manifest takes from an app's index.html. */
export function readAppMeta(html: string): { title?: string; themeColor?: string } {
  const title = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]
  const meta = html.match(/<meta[^>]+name=["']?theme-color["']?[^>]*>/i)?.[0]
  const color = meta?.match(/content=["']?([^"'\s>]+)/i)?.[1]
  return {
    title: title ? decodeEntities(title).replace(/\s+/g, ' ').trim() || undefined : undefined,
    // Only a plain colour: it goes into JSON the launcher reads, nothing else.
    themeColor: color && /^(#[0-9a-f]{3,8}|[a-z]+|rgba?\([\d\s.,%]+\))$/i.test(color) ? color : undefined,
  }
}

/** Width and height of a PNG, or null if it isn't one. */
export function pngSize(buf: Buffer): { width: number; height: number } | null {
  if (buf.length < 24 || buf.readUInt32BE(0) !== 0x89504e47 || buf.toString('ascii', 12, 16) !== 'IHDR') return null
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) }
}

/** The app's own icon, if it has a usable one: square, PNG, big enough to install. */
export function appIconSize(appDir: string): number | null {
  const path = resolveInside(appDir, join(appDir, APP_ICON))
  if (!path) return null
  try {
    if (!statSync(path).isFile()) return null
    const size = pngSize(readFileSync(path))
    // Chrome wants at least 144px to install; non-square icons get letterboxed.
    if (!size || size.width !== size.height || size.width < 144) return null
    return size.width
  } catch {
    return null
  }
}

export function buildAppManifest(opts: {
  slug: string
  token: string
  name: string
  themeColor?: string
  appIcon: number | null
}) {
  const t = `token=${encodeURIComponent(opts.token)}`
  const icons = opts.appIcon
    ? [{ src: `../${APP_ICON}?${t}`, sizes: `${opts.appIcon}x${opts.appIcon}`, type: 'image/png' }]
    : [192, 512].flatMap((s) => [
        // Full-bleed colour with the letter well inside the safe zone, so the
        // same image serves launchers that crop to a circle.
        { src: `icon-${s}.png?${t}`, sizes: `${s}x${s}`, type: 'image/png', purpose: 'any' },
        { src: `icon-${s}.png?${t}`, sizes: `${s}x${s}`, type: 'image/png', purpose: 'maskable' },
      ])
  return {
    // Without the token: reinstalling after the link is rotated updates the
    // same app instead of adding a second icon.
    id: '../',
    name: opts.name,
    short_name: opts.name,
    start_url: `../?${t}`,
    scope: '../',
    display: 'standalone',
    ...(opts.themeColor ? { theme_color: opts.themeColor, background_color: opts.themeColor } : {}),
    icons,
  }
}

/** `icon-192.png` / `icon-512.png` → the size, for the generated icon route. */
export function generatedIconSize(file: string): number | null {
  const m = file.match(/^icon-(192|512)\.png$/)
  return m ? Number(m[1]) : null
}

// ── Generated icon ───────────────────────────────────────────────────────────

/** Saturated enough to read as an app icon, dark enough for a white letter. */
const COLOURS: [number, number, number][] = [
  [0xd9, 0x48, 0x3b], [0xe0, 0x7a, 0x1f], [0x2f, 0x9e, 0x5b], [0x14, 0x8f, 0x8f],
  [0x2b, 0x6c, 0xd9], [0x5b, 0x4b, 0xd1], [0x9b, 0x3f, 0xc4], [0xc4, 0x3f, 0x86],
]

// 5×7 bitmap font, one string per row, '#' lit.
const GLYPHS: Record<string, string> = {
  A: '.###.#...##...#######...##...##...#', B: '####.#...##...#####.#...##...#####.',
  C: '.###.#...##....#....#....#...#.###.', D: '####.#...##...##...##...##...#####.',
  E: '######....#....####.#....#....#####', F: '######....#....####.#....#....#....',
  G: '.###.#...##....#.####...##...#.####', H: '#...##...##...#######...##...##...#',
  I: '.###...#....#....#....#....#...###.', J: '..###...#....#....#....#.#..#..##..',
  K: '#...##..#.#.#..##...#.#..#..#.#...#', L: '#....#....#....#....#....#....#####',
  M: '#...###.###.#.##.#.##...##...##...#', N: '#...###..##.#.##..###...##...##...#',
  O: '.###.#...##...##...##...##...#.###.', P: '####.#...##...#####.#....#....#....',
  Q: '.###.#...##...##...##.#.##..#..##.#', R: '####.#...##...#####.#.#..#..#.#...#',
  S: '.#####....#.....###.....#....#####.', T: '#####..#....#....#....#....#....#..',
  U: '#...##...##...##...##...##...#.###.', V: '#...##...##...##...##...#.#.#...#..',
  W: '#...##...##...##.#.##.#.##.#.#.#.#.', X: '#...##...#.#.#...#...#.#.#...##...#',
  Y: '#...##...#.#.#...#....#....#....#..', Z: '#####....#...#...#...#...#....#####',
  0: '.###.#...##..###.#.###..##...#.###.', 1: '..#...##....#....#....#....#...###.',
  2: '.###.#...#....#...#...#...#...#####', 3: '#####...#...#.....#.....##...#.###.',
  4: '...#...##..#.#.#..#.#####...#....#.', 5: '######....####.....#....##...#.###.',
  6: '..##..#...#....####.#...##...#.###.', 7: '#####....#...#...#...#....#....#...',
  8: '.###.#...##...#.###.#...##...#.###.', 9: '.###.#...##...#.####....#...#..##..',
}

/** The letter an app's icon shows: its name's first letter or digit, accents dropped. */
export function iconLetter(name: string): string | null {
  const plain = name.normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase()
  for (const c of plain) if (GLYPHS[c]) return c
  return null
}

function hash(s: string): number {
  let h = 0
  for (const c of s) h = (h * 31 + c.codePointAt(0)!) >>> 0
  return h
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c >>> 0
})
function crc32(buf: Buffer): number {
  let c = 0xffffffff
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}
function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length)
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(body))
  return Buffer.concat([len, body, crc])
}

/**
 * A square PNG: the name's first letter, white, on a colour picked from the
 * slug — so two apps of the same name still get told apart, and an app keeps
 * its colour when renamed. No letter (an emoji title) → a white dot.
 */
export function generatedIcon(name: string, slug: string, size: number): Buffer {
  const [r, g, b] = COLOURS[hash(slug) % COLOURS.length]
  const letter = iconLetter(name)
  // Letter cells: 5×7 glyph, ~44% of the icon high — inside the maskable safe zone.
  const cell = Math.round((size * 0.44) / 7)
  const x0 = Math.round((size - 5 * cell) / 2)
  const y0 = Math.round((size - 7 * cell) / 2)
  const dot = size * 0.16
  const lit = (x: number, y: number): boolean => {
    if (!letter) return (x - size / 2) ** 2 + (y - size / 2) ** 2 <= dot * dot
    const cx = Math.floor((x - x0) / cell)
    const cy = Math.floor((y - y0) / cell)
    return cx >= 0 && cx < 5 && cy >= 0 && cy < 7 && GLYPHS[letter][cy * 5 + cx] === '#'
  }
  const row = 1 + size * 3
  const raw = Buffer.alloc(row * size)
  for (let y = 0; y < size; y++) {
    raw[y * row] = 0 // filter: none
    for (let x = 0; x < size; x++) {
      const o = y * row + 1 + x * 3
      const on = lit(x, y)
      raw[o] = on ? 255 : r
      raw[o + 1] = on ? 255 : g
      raw[o + 2] = on ? 255 : b
    }
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(size, 0)
  ihdr.writeUInt32BE(size, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 2 // truecolour RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ])
}
