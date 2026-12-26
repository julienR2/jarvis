#!/usr/bin/env node
// The one door between the router and Docker. The router faces the internet, so
// it never gets the Docker socket: it asks this process, over a unix socket, to
// run one of four commands on one account. Runs on the host, as the user who may
// use Docker (docs/accounts.md has the systemd unit).
//
//   → {"cmd":"up","id":"abcdefghijkl"}\n        up | down | status | setup-code
//   ← {"ok":true,"result":"ready"}\n            or {"ok":false,"error":"…"}
//
// One command per connection. Nothing is remembered: Docker, through
// account.sh, knows what runs.
import { execFile } from 'node:child_process'
import { chmodSync, closeSync, constants, mkdirSync, openSync, readFileSync, rmSync, statSync } from 'node:fs'
import { createServer } from 'node:net'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

const SCRIPT = join(import.meta.dirname, 'account.sh')
const ROOT = process.env.ACCOUNTS_ROOT || join(homedir(), '.local/state/jarvis-accounts')
const SOCKET = process.env.LAUNCHER_SOCKET || join(ROOT, 'launcher/launcher.sock')
const MAX_LINE = 128
const LINE_TIMEOUT = 5_000
// Above account.sh's own limits (120 s for the lock, 90 s to become healthy).
const COMMAND_TIMEOUT = 240_000

const script = (cmd, id) => new Promise((resolve, reject) => {
  execFile(SCRIPT, [cmd, id], { timeout: COMMAND_TIMEOUT }, (err, stdout, stderr) => {
    if (!err) return resolve(stdout.trim())
    reject(new Error(err.killed ? `${cmd} timed out` : stderr.trim().split('\n').pop().slice(0, 300) || `${cmd} failed`))
  })
})

/** The backend writes the code at its first start and deletes it once used. */
function setupCode(id) {
  let fd
  try {
    // The account's backend owns this directory: do not follow a link out of it.
    fd = openSync(join(ROOT, id, 'data/secrets.json'), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const code = JSON.parse(readFileSync(fd, 'utf8')).setupCode
    if (typeof code === 'string' && /^\w{1,64}$/.test(code)) return code
  } catch { /* same answer: which it was is not the router's business */ } finally {
    if (fd !== undefined) closeSync(fd)
  }
  throw new Error('no setup code: unknown account, or already set up')
}

const COMMANDS = {
  up: (id) => script('up', id),
  down: (id) => script('down', id),
  status: (id) => script('status', id),
  'setup-code': setupCode,
}

function parse(line) {
  let msg
  try { msg = JSON.parse(line) } catch { throw new Error('not JSON') }
  if (!msg || typeof msg !== 'object' || Object.keys(msg).sort().join() !== 'cmd,id') throw new Error('expected {cmd, id}')
  if (typeof msg.cmd !== 'string' || !Object.hasOwn(COMMANDS, msg.cmd)) throw new Error('unknown command')
  if (typeof msg.id !== 'string' || !/^[a-z2-7]{12}$/.test(msg.id)) throw new Error('bad account id')
  return msg
}

// The last command of each account, for the next one to wait on.
const last = new Map()
function inTurn(id, run) {
  const turn = (last.get(id) ?? Promise.resolve()).then(run)
  const settled = turn.catch(() => {}).then(() => { if (last.get(id) === settled) last.delete(id) })
  last.set(id, settled)
  return turn
}

async function answer(line) {
  let what = 'request'
  try {
    const { cmd, id } = parse(line)
    what = `${cmd} ${id}`
    const started = Date.now()
    const result = await inTurn(id, () => COMMANDS[cmd](id))
    console.log(`[launcher] ${what}: ${cmd === 'setup-code' ? 'given' : result} (${Date.now() - started} ms)`)
    return { ok: true, result }
  } catch (err) {
    console.error(`[launcher] ${what}: ${err.message}`)
    return { ok: false, error: err.message }
  }
}

const server = createServer((conn) => {
  let got = ''
  const reply = (value) => conn.end(JSON.stringify(value) + '\n')
  const stop = () => { conn.removeAllListeners('data'); conn.setTimeout(0); conn.resume() }
  conn.setEncoding('utf8')
  conn.setTimeout(LINE_TIMEOUT, () => conn.destroy())
  conn.on('error', () => {})
  conn.on('data', (chunk) => {
    got += chunk
    const end = got.indexOf('\n')
    if (end < 0 && got.length <= MAX_LINE) return
    stop()
    if (end < 0 || end > MAX_LINE) return reply({ ok: false, error: 'line too long' })
    answer(got.slice(0, end)).then(reply)
  })
})
server.maxConnections = 64

process.umask(0o077)
mkdirSync(dirname(SOCKET), { recursive: true })
if (statSync(dirname(SOCKET)).mode & 0o077) {
  console.error(`[launcher] ${dirname(SOCKET)} must be private: chmod 700 it`)
  process.exit(1)
}
rmSync(SOCKET, { force: true })
server.listen(SOCKET, () => {
  chmodSync(SOCKET, 0o600)
  console.log(`[launcher] listening on ${SOCKET}`)
})
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => process.exit(0))
