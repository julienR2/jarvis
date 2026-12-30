// node --test accounts/launcher.test.mjs (bash and flock)
// The launcher and account.sh on a checkout and an ACCOUNTS_ROOT of their own, with a
// `docker` for which a running project is a file.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { after, beforeEach, test } from 'node:test'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'launcher-test-'))
const repo = path.join(dir, 'repo')
const root = path.join(dir, 'root')
const projects = path.join(dir, 'projects')
const socket = path.join(root, 'launcher/launcher.sock')
for (const d of [path.join(repo, 'accounts'), path.join(repo, 'frontend/dist'), path.join(root, 'releases/abc/agent/skills'), path.join(root, 'releases/abc/agent/rules'), path.join(dir, 'bin')]) fs.mkdirSync(d, { recursive: true })
fs.symlinkSync('abc', path.join(root, 'releases/current'))
for (const file of ['account.sh', 'launcher.mjs']) fs.copyFileSync(path.join(import.meta.dirname, file), path.join(repo, 'accounts', file))
// A start takes a while to show in `docker ps`.
fs.writeFileSync(path.join(dir, 'bin/docker'), `#!/bin/bash
cd ${projects}
case "$*" in
  'ps --filter label=com.docker.compose.project --format'*) [ ! -e ../ps-fails ] || exit 1; ls ;;
  'ps --filter label=com.docker.compose.project='*) p=\${3##*=}; [ ! -e "$p" ] || echo 'engine Up 1 minute' ;;
  compose*' up -d '*) sleep 0.5; [ ! -e ../up-fails ] || exit 1; touch "$(sed -E 's/.* -p ([^ ]+) .*/\\1/' <<< "$*")" ;;
  compose*' stop') rm -f "$(sed -E 's/.* -p ([^ ]+) .*/\\1/' <<< "$*")" ;;
esac
`, { mode: 0o755 })

const launcher = spawn(process.execPath, [path.join(repo, 'accounts/launcher.mjs')], {
  env: { PATH: `${dir}/bin:${process.env.PATH}`, HOME: dir, ACCOUNTS_ROOT: root }, stdio: ['ignore', 'pipe', 'ignore'],
})
after(() => { launcher.kill(); fs.rmSync(dir, { recursive: true, force: true }) })
await once(launcher.stdout, 'data')
launcher.stdout.resume()

async function ask(cmd, id) {
  const conn = net.connect(socket)
  conn.write(JSON.stringify({ cmd, id }) + '\n')
  let got = ''
  for await (const chunk of conn) got += chunk
  return JSON.parse(got)
}
const id = (letter) => letter.repeat(12)
const run = (...names) => names.forEach((name) => fs.writeFileSync(path.join(projects, name), ''))
const dotenv = (text) => fs.writeFileSync(path.join(repo, '.env'), text)
const READY = { ok: true, result: 'ready' }
const full = (max) => ({ ok: false, error: `no room: at most ${max} accounts run at once` })

beforeEach(() => {
  for (const f of [projects, path.join(repo, '.env'), path.join(dir, 'ps-fails'), path.join(dir, 'up-fails')]) fs.rmSync(f, { recursive: true, force: true })
  fs.mkdirSync(projects)
})

test('at the cap, only what already runs passes, until one stops', async () => {
  dotenv('ROUTER_MAX_ACCOUNTS=2\n')
  assert.deepEqual(await ask('up', id('a')), READY)
  assert.deepEqual(await ask('up', id('b')), READY)
  assert.deepEqual(await ask('up', id('c')), full(2))
  assert.equal(fs.existsSync(path.join(root, id('c'))), false)
  assert.deepEqual(await ask('up', id('a')), READY)
  assert.deepEqual(await ask('down', id('a')), { ok: true, result: 'stopped' })
  assert.deepEqual(await ask('up', id('c')), READY) // the directory of `a` does not count
  assert.deepEqual(await ask('up', id('a')), full(2))
})

test('starts that arrive together do not pass the cap together', async () => {
  dotenv('ROUTER_MAX_ACCOUNTS=2\n')
  const answers = await Promise.all(['a', 'b', 'c', 'd', 'a'].map((l) => ask('up', id(l))))
  assert.deepEqual(answers, [READY, READY, full(2), full(2), READY])
  assert.equal(fs.readdirSync(projects).length, 2)
})

test('a start that failed gives its place back', async () => {
  dotenv('ROUTER_MAX_ACCOUNTS=1\n')
  fs.writeFileSync(path.join(dir, 'up-fails'), '')
  assert.match((await ask('up', id('a'))).error, /^error: did not start/)
  fs.rmSync(path.join(dir, 'up-fails'))
  assert.deepEqual(await ask('up', id('b')), READY)
})

test("another install's accounts do not count", async () => {
  dotenv('ROUTER_MAX_ACCOUNTS=1\n')
  run('jarvis', `jarvis-next-acct-${id('b')}`)
  assert.deepEqual(await ask('up', id('a')), READY)
})

test('the cap is read as the router gets it: 5 by default, 0 is none', async () => {
  run(...['b', 'c', 'd', 'e', 'f'].map((l) => `jarvis-acct-${id(l)}`))
  assert.deepEqual(await ask('up', id('a')), full(5))
  for (const [text, max] of [
    ['ROUTER_MAX_ACCOUNTS=\n', 5], ['#ROUTER_MAX_ACCOUNTS=9\nMY_ROUTER_MAX_ACCOUNTS=9\n', 5], ['ROUTER_MAX_ACCOUNTS=9\nROUTER_MAX_ACCOUNTS=3   # few\n', 3],
    ['export ROUTER_MAX_ACCOUNTS="4"\r\n', 4], ['ROUTER_MAX_ACCOUNTS=0', 0],
  ]) {
    dotenv(text)
    assert.deepEqual(await ask('up', id('a')), full(max), text)
  }
  dotenv('ROUTER_MAX_ACCOUNTS=many\n')
  assert.deepEqual(await ask('up', id('a')), { ok: false, error: 'ROUTER_MAX_ACCOUNTS must be a whole number' })
  dotenv('ROUTER_MAX_ACCOUNTS=6\n')
  assert.deepEqual(await ask('up', id('a')), READY)
})

test('nothing starts when Docker cannot say what runs', async () => {
  fs.writeFileSync(path.join(dir, 'ps-fails'), '')
  assert.deepEqual(await ask('up', id('a')), { ok: false, error: 'error: cannot tell which accounts run' })
})
