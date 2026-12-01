// Unit tests for a shared app's home-screen manifest. Run: npm --prefix backend test
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { inflateSync } from 'zlib'
import {
  buildAppManifest,
  generatedIcon,
  iconLetter,
  pngSize,
  readAppMeta,
  withManifestLink,
} from './app-manifest.js'

const href = (html: string) => html.match(/rel="manifest" href="([^"]+)"/)?.[1]

test('the manifest link resolves to the app folder, however the page was reached', () => {
  const page = '<html><head><title>x</title></head></html>'
  const resolve = (pagePath: string) =>
    new URL(href(withManifestLink(page, pagePath, 'a+b'))!, `https://j.example/api/apps/${pagePath}`).pathname
  for (const p of ['todos', 'todos/', 'todos/index.html', 'todos/sub/page.html', 'todos/a/b/c.html']) {
    assert.equal(resolve(p), '/api/apps/todos/__jarvis/manifest.webmanifest', p)
  }
  assert.match(href(withManifestLink(page, 'todos/', 'a+b'))!, /token=a%2Bb$/)
})

test("an app's own manifest and icon are left alone", () => {
  const html = '<head><link rel="manifest" href="mine.json"><link rel="icon" href="i.png"></head>'
  assert.equal(withManifestLink(html, 'x/', 't'), html)
  const bare = withManifestLink('<head></head>', 'x/', 't')
  assert.match(bare, /<link rel="icon" href="__jarvis\/icon.png\?token=t">/)
})

test('name and colour come from the page', () => {
  assert.deepEqual(
    readAppMeta('<title>\n  Courses &amp; repas </title><meta name="theme-color" content="#1a2b3c">'),
    { title: 'Courses & repas', themeColor: '#1a2b3c' },
  )
  // Anything but a plain colour is dropped rather than passed to the launcher.
  assert.equal(readAppMeta('<meta name="theme-color" content="red;}">').themeColor, undefined)
  assert.deepEqual(readAppMeta('<p>no head</p>'), { title: undefined, themeColor: undefined })
})

test('every URL in the manifest stays inside the app folder', () => {
  const m = buildAppManifest({ slug: 'todos', token: 'tok', name: 'Todos', icon: { kind: 'letter' } })
  const base = 'https://j.example/api/apps/todos/__jarvis/manifest.webmanifest'
  const at = (u: string) => new URL(u, base)
  assert.equal(at(m.start_url).pathname + at(m.start_url).search, '/api/apps/todos/?token=tok')
  assert.equal(at(m.scope).pathname, '/api/apps/todos/')
  assert.equal(at(m.id).href, 'https://j.example/api/apps/todos/') // no token: survives a rotation
  assert.deepEqual([...new Set(m.icons.map((i) => i.sizes))], ['192x192', '512x512'])
  const own = buildAppManifest({ slug: 'todos', token: 'tok', name: 'Todos', icon: { kind: 'app', size: 256 } })
  assert.equal(at(own.icons[0].src).pathname, '/api/apps/todos/icon.png')
})

test('the letter: first letter or digit, accents dropped', () => {
  assert.equal(iconLetter('épicerie'), 'E')
  assert.equal(iconLetter('🛒 Courses'), 'C')
  assert.equal(iconLetter('2048'), '2')
  assert.equal(iconLetter('🛒'), null)
})

test('a generated icon is a valid PNG of the asked size, for every glyph', () => {
  for (const c of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789') {
    const png = generatedIcon(c, 'slug', 192)
    assert.deepEqual(pngSize(png), { width: 192, height: 192 }, c)
  }
  const png = generatedIcon('🛒', 'slug', 512)
  assert.deepEqual(pngSize(png), { width: 512, height: 512 })
  // IDAT decompresses to exactly one filter byte + RGB per row.
  const len = png.readUInt32BE(33)
  assert.equal(png.toString('ascii', 37, 41), 'IDAT')
  assert.equal(inflateSync(png.subarray(41, 41 + len)).length, 512 * (1 + 512 * 3))
})

test('an emoji icon is served from emoji.png, alone', () => {
  const m = buildAppManifest({ slug: 'temp', token: 'tok', name: 'Temperatures', icon: { kind: 'emoji' } })
  assert.deepEqual(m.icons, [{ src: 'emoji.png?token=tok', sizes: '512x512', type: 'image/png', purpose: 'any' }])
})
