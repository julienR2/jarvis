/**
 * An emoji as an icon: the one a chat's title starts with ("🌡️ Temperatures")
 * becomes its app's home-screen icon.
 *
 * Drawn by Google's Noto Emoji, which publishes every emoji as a 512px PNG at
 * a URL built from its code points. Fetched once and kept on disk beside the
 * database (out of the agent's reach), misses included, so an icon request
 * never waits on the network twice. Only the emoji's code points leave the
 * machine.
 */
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'fs'
import { dirname, join } from 'path'
import { config } from './config.js'
import { pngSize } from './app-manifest.js'

const NOTO = 'https://fonts.gstatic.com/s/e/notoemoji/latest'
const MISS_TTL_MS = 24 * 3600 * 1000
const MAX_BYTES = 1024 * 1024

const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' })
const PICTOGRAPHIC = /\p{Extended_Pictographic}|\p{Regional_Indicator}/u

/** The emoji a text starts with (one grapheme: skin tones, ZWJ families, flags), or null. */
export function leadingEmoji(text: string): string | null {
  const first = segmenter.segment(text.trimStart())[Symbol.iterator]().next().value?.segment
  return first && PICTOGRAPHIC.test(first) ? first : null
}

/** The text without the emoji it starts with: "🌡️ Temperatures" → "Temperatures". */
export function withoutLeadingEmoji(text: string): string {
  const emoji = leadingEmoji(text)
  return emoji ? text.trimStart().slice(emoji.length).trim() : text.trim()
}

/** Noto's file names: lowercase hex code points joined by "_" — with and without U+FE0F. */
export function notoCodes(emoji: string): string[] {
  const cps = [...emoji].map((c) => c.codePointAt(0)!)
  const name = (list: number[]) => list.map((c) => c.toString(16)).join('_')
  const full = name(cps)
  const bare = name(cps.filter((c) => c !== 0xfe0f))
  return full === bare ? [full] : [full, bare]
}

const cacheDir = () => join(dirname(config.dbPath), 'emoji-icons')

/**
 * The emoji as a 512px PNG, or null when Noto has none (or can't be reached).
 * `base` is for tests: a server standing in for Noto.
 */
export async function emojiPng(emoji: string, base = NOTO): Promise<Buffer | null> {
  const codes = notoCodes(emoji)
  const dir = cacheDir()
  const hit = join(dir, `${codes[0]}.png`)
  const miss = join(dir, `${codes[0]}.none`)
  if (existsSync(hit)) return readFileSync(hit)
  if (existsSync(miss) && Date.now() - statSync(miss).mtimeMs < MISS_TTL_MS) return null

  mkdirSync(dir, { recursive: true })
  for (const code of codes) {
    try {
      const res = await fetch(`${base}/${code}/512.png`, { signal: AbortSignal.timeout(5000) })
      if (!res.ok) continue
      const buf = Buffer.from(await res.arrayBuffer())
      if (buf.length > MAX_BYTES || !pngSize(buf)) continue
      writeFileSync(hit, buf)
      return buf
    } catch {
      /* unreachable: counted as a miss, tried again tomorrow */
    }
  }
  writeFileSync(miss, '')
  return null
}
