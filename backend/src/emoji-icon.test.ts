// Unit tests for emoji icons. Run: npm --prefix backend test
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'http'
import type { AddressInfo } from 'net'
import { rmSync } from 'fs'
import { dirname, join } from 'path'
import { config } from './config.js'
import { generatedIcon } from './app-manifest.js'
import { emojiPng, leadingEmoji, notoCodes, withoutLeadingEmoji } from './emoji-icon.js'

test('the emoji a title starts with, whole', () => {
  assert.equal(leadingEmoji('🌡️ Temperatures'), '🌡️')
  assert.equal(leadingEmoji('  ✅ Todos'), '✅')
  assert.equal(leadingEmoji('👨‍🍳 Recipes'), '👨‍🍳')
  assert.equal(leadingEmoji('🇫🇷 Voyage'), '🇫🇷')
  assert.equal(leadingEmoji('👍🏽 ok'), '👍🏽')
  assert.equal(leadingEmoji('◫ Fixture app'), null)
  assert.equal(leadingEmoji('Finances 💰'), null)
  assert.equal(leadingEmoji(''), null)
})

test('the title without it', () => {
  assert.equal(withoutLeadingEmoji('🌡️ Temperatures'), 'Temperatures')
  assert.equal(withoutLeadingEmoji('Bookmarks'), 'Bookmarks')
  assert.equal(withoutLeadingEmoji('🔖'), '')
})

test("Noto's file names", () => {
  assert.deepEqual(notoCodes('🌡️'), ['1f321_fe0f', '1f321'])
  assert.deepEqual(notoCodes('💰'), ['1f4b0'])
  assert.deepEqual(notoCodes('👨‍🍳'), ['1f468_200d_1f373'])
})

test('fetched once, then from disk; a miss is remembered too', async () => {
  // The cache sits beside the test database, which outlives a run.
  rmSync(join(dirname(config.dbPath), 'emoji-icons'), { recursive: true, force: true })
  const png = generatedIcon('A', 'x', 192)
  const asked: string[] = []
  const server = createServer((req, res) => {
    asked.push(req.url!)
    if (req.url === '/1f321/512.png') return res.end(png)
    res.statusCode = 404
    res.end()
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  try {
    // With U+FE0F first, then without: the second one exists here.
    assert.deepEqual(await emojiPng('🌡️', base), png)
    assert.deepEqual(asked, ['/1f321_fe0f/512.png', '/1f321/512.png'])
    assert.deepEqual(await emojiPng('🌡️', base), png)
    assert.equal(asked.length, 2)

    assert.equal(await emojiPng('🦖', base), null)
    assert.equal(await emojiPng('🦖', base), null)
    assert.equal(asked.length, 3)
  } finally {
    server.close()
  }
})
