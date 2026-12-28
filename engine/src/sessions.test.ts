// Unit tests for when a chat gets a new CLI process after a change in Settings.
// The SDK is a stub: no CLI runs. Run: npm --prefix engine test
import { test, mock, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const root = mkdtempSync(join(tmpdir(), 'jarvis-sessions-'))
process.env.SECRETS_PATH = join(root, 'credentials.json')
process.env.CLAUDE_CONFIG_DIR = root

/** A CLI process: what it was started with, what it was sent, and a way to end its turn. */
interface Cli {
  env: Record<string, string>
  resume?: string
  prompts: string[]
  finishTurn: () => void
}
const started: Cli[] = []

mock.module('@anthropic-ai/claude-agent-sdk', {
  namedExports: {
    createSdkMcpServer: () => ({}),
    tool: () => ({}),
    query({ prompt, options }: { prompt: AsyncIterable<any>; options: any }) {
      const out: unknown[] = []
      let wake = () => {}
      let ended = false
      const cli: Cli = {
        env: options.env,
        resume: options.resume,
        prompts: [],
        finishTurn: () => { out.push({ type: 'result', result: 'ok', session_id: 'session-1' }); wake() },
      }
      started.push(cli)
      ;(async () => {
        for await (const m of prompt) cli.prompts.push(m.message.content[0].text)
        ended = true
        wake()
      })()
      return {
        close() { ended = true; wake() },
        async *[Symbol.asyncIterator]() {
          for (;;) {
            if (out.length) yield out.shift()
            else if (ended) return
            else await new Promise<void>((r) => (wake = r))
          }
        },
      }
    },
  },
})

const { ensureSession, isBusy, recycleIdleSessions, sendUserMessage, warmSession } = await import('./sessions.js')

const connect = (modelAccess: Record<string, { key: string }>) =>
  writeFileSync(process.env.SECRETS_PATH!, JSON.stringify({ connected: Object.keys(modelAccess), modelAccess }))
const settle = () => new Promise((r) => setTimeout(r, 5))
const credentials = (cli: Cli) => [cli.env.CLAUDE_CODE_OAUTH_TOKEN, cli.env.ANTHROPIC_API_KEY]

async function say(conversationId: string, text: string) {
  const sess = ensureSession({ conversationId, model: 'claude-opus-5-6', resumeSessionId: 'session-1' })
  sendUserMessage(sess, text)
  await settle()
  return sess
}

beforeEach(() => { started.length = 0 })

test('a chat mid-reply when an access is added moves to it at its next turn', async () => {
  connect({ 'claude-api-key': { key: 'fake-key' } })
  const before = await say('added', 'one')
  const heard: string[] = []
  before.subscribers.add((ev) => heard.push(ev.type))

  connect({ 'claude-api-key': { key: 'fake-key' }, 'claude-subscription': { key: 'fake-token' } })
  assert.deepEqual(recycleIdleSessions().busy, ['added'])

  // Still the same turn: it is not cut, and takes what is written meanwhile.
  await say('added', 'meanwhile')
  assert.equal(started.length, 1)
  assert.deepEqual(started[0].prompts, ['one', 'meanwhile'])
  started[0].finishTurn()
  await settle()
  assert.equal(isBusy('added'), false)

  await say('added', 'two')
  assert.equal(started.length, 2)
  assert.deepEqual(credentials(started[0]), ['', 'fake-key'])
  assert.deepEqual(credentials(started[1]), ['fake-token', ''])
  assert.deepEqual([started[1].resume, started[1].prompts], ['session-1', ['two']])
  // Whoever watched the chat still does, and was not told that it ended.
  started[1].finishTurn()
  await settle()
  assert.deepEqual(heard.filter((t) => t === 'done' || t === 'end'), ['done', 'done'])

  // Once: the new process is up to date.
  await say('added', 'three')
  assert.equal(started.length, 2)
})

test('the same when its access is removed, and when only the key changed', async () => {
  connect({ 'claude-subscription': { key: 'fake-token' }, 'claude-api-key': { key: 'fake-key' } })
  await say('removed', 'one')
  connect({ 'claude-api-key': { key: 'fake-key' } })
  recycleIdleSessions()
  started[0].finishTurn()
  await settle()
  await say('removed', 'two')
  assert.deepEqual(credentials(started[1]), ['', 'fake-key'])

  connect({ 'claude-api-key': { key: 'fake-key-2' } })
  recycleIdleSessions()
  started[1].finishTurn()
  await settle()
  await say('removed', 'three')
  assert.deepEqual(credentials(started[2]), ['', 'fake-key-2'])
})

test('opening the chat warms the new process, so the next message does not wait for it', async () => {
  connect({ 'claude-subscription': { key: 'fake-token' } })
  await say('warmed', 'one')
  connect({ 'claude-subscription': { key: 'fake-token-2' } })
  recycleIdleSessions()
  const warm = () => warmSession({ conversationId: 'warmed', model: 'claude-opus-5-6', resumeSessionId: 'session-1' })
  assert.equal(warm(), 'existing')
  started[0].finishTurn()
  await settle()
  assert.equal(warm(), 'started')
  assert.deepEqual(credentials(started[1]), ['fake-token-2', ''])
})
