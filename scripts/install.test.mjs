// node --test scripts/install.test.mjs (Linux: bash, git, flock)
// scripts/install.sh on a repository and a home of its own, with the real account.sh and
// ship.sh, and a docker, systemctl, loginctl and node that only note what they were asked
// and keep what the script looks at. Nothing here is a real Docker.
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, beforeEach, test } from 'node:test'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'install-test-'))
after(() => fs.rmSync(dir, { recursive: true, force: true }))
const repo = path.join(dir, 'jarvis')
const home = path.join(dir, 'home')
const fake = path.join(dir, 'fake') // what the fakes remember
const log = path.join(dir, 'log')
const unit = path.join(home, '.config/systemd/user/jarvis-launcher.service')
const socket = path.join(home, '.local/state/jarvis-accounts/launcher/launcher.sock')
const dotenv = path.join(repo, '.env')
const git = (...args) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { encoding: 'utf8' }).trim()
const put = (file, text, mode) => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, text, { mode })
}
const read = (file) => fs.readFileSync(file, 'utf8')

const bin = (name, body) => put(path.join(dir, 'bin', name), `#!/bin/bash\nF=${fake}\nnote() { echo "$*" >> ${log}; }\n${body}`, 0o755)
bin('docker', `
case "$*" in
  'version --format'*) echo "\${DOCKER_VERSION-29.1.0}"; [ -n "\${DOCKER_VERSION-x}" ] ;;
  'compose version --short') echo "\${COMPOSE_VERSION-v2.40.1}" ;;
  'ps -a '*) printf '%b' "$PROJECTS" ;;
  'ps '*) ;;
  'network inspect '*) shift 2; for n in "$@"; do [ -e "$F/net-$n" ] || exit 1; done ;;
  'network create '*) note "network \${!#}"; touch "$F/net-\${!#}" ;;
  'image inspect '*) [ -e "$F/image-\${3//\\//_}" ] ;;
  'pull '*) note "$*"; [ "$FAIL" != pull ] || exit 1; touch "$F/image-\${2//\\//_}" ;;
  'compose config accounts-router') printf 'services:\\n        source: %s/.local/state/jarvis-accounts/launcher\\n' "$HOME" ;;
  'compose up -d')
    # What Compose would refuse.
    grep -q '^COMPOSE_FILE=.*:docker-compose.accounts.yml$' .env && [ -e "$F/net-jarvis-accounts" ] && [ -d "$HOME/.local/state/jarvis-accounts/launcher" ] || exit 1
    note up; [ "$FAIL" != up ] || exit 1; touch "$F/up" ;;
  'compose ps --status running --services') [ ! -e "$F/up" ] || printf 'accounts-router\\nfrontend\\nstt\\n' ;;
  'compose exec -T frontend curl '*/health) [ -e "$F/up" ] ;;
  'compose exec -T frontend curl '*/setup-status) if [ -e "$F/owned" ]; then echo '{"needsSetup":false}'; else echo '{"needsSetup":true}'; fi ;;
  'compose build '*) note "$*" ;;
  'compose run --rm deploy --fast') note deploy; [ "$FAIL" != deploy ] || exit 1; [ "$FAIL" = marker ] || git update-ref refs/jarvis/deployed HEAD ;;
  'compose port frontend 5173') echo "\${PORT_LINE-127.0.0.1:5173}" ;;
  'compose logs --no-log-prefix accounts-router') echo '[setup] First-run setup code: 0ld0 (x)'; echo '[setup] First-run setup code: abc123def456 (enter it)' ;;
  *) note "UNEXPECTED docker $*"; exit 9 ;;
esac`)
bin('systemctl', `
[ "$1" = --user ] || { note "UNEXPECTED systemctl $*"; exit 9; }; shift
case "$*" in
  show-environment) [ -z "$NO_SESSION" ] ;;
  'cat jarvis-launcher') cat ${unit} ;;
  daemon-reload) note reload ;;
  '-q is-enabled jarvis-launcher'|'-q is-active jarvis-launcher') [ -e "$F/launcher" ] ;;
  'enable --now jarvis-launcher') note enable; touch "$F/launcher"; [ "$FAIL" = launcher ] || { mkdir -p "$(dirname ${socket})"; touch ${socket}; } ;;
  *) note "UNEXPECTED systemctl $*"; exit 9 ;;
esac`)
bin('loginctl', `
case "$1" in
  show-user) if [ -e "$F/linger" ]; then echo yes; else echo no; fi ;;
  enable-linger) note linger; [ "$FAIL" != linger ] || exit 1; touch "$F/linger" ;;
esac`)
bin('node', 'case "$2" in *execPath*) echo /opt/node/bin/node ;; *) echo "${NODE_VERSION-24.1.0}" ;; esac')
bin('id', 'case "$1" in -u) echo "${AS_UID-1000}" ;; -un) echo sam ;; esac')
bin('sleep', '')

const ENV = 'ORIGINAL_INSTALL=0\nCOMPOSE_PROJECT_NAME=jarvis\nCOMPOSE_FILE=docker-compose.yml:docker-compose.accounts.yml\n'
const FROM_DEPLOY = ['compose build backend engine deploy', 'deploy']
const PULLS = ['pull lscr.io/linuxserver/chromium:latest', 'pull mcr.microsoft.com/playwright/mcp', 'pull node:25']
const ALL = ['network jarvis-accounts', 'network jarvis-accounts-out', 'reload', 'enable', 'linger', 'up', ...FROM_DEPLOY, ...PULLS]

function install(env = {}, checkout = repo) {
  fs.rmSync(log, { force: true })
  const { status, stdout, stderr } = spawnSync('bash', [path.join(checkout, 'scripts/install.sh')], {
    encoding: 'utf8', env: { PATH: `${dir}/bin:${process.env.PATH}`, HOME: home, PROJECTS: '', ...env },
  })
  return { status, stdout, stderr, did: fs.existsSync(log) ? read(log).trim().split('\n') : [] }
}
/** Stops with that message, having changed nothing. */
function refuses(message, env) {
  const before = fs.existsSync(dotenv) ? read(dotenv) : undefined
  const { status, stderr, did } = install(env)
  assert.equal(status, 1, stderr)
  assert.match(stderr, message)
  assert.deepEqual(did, [])
  assert.equal(fs.existsSync(dotenv) ? read(dotenv) : undefined, before)
  assert.ok(!fs.existsSync(path.join(home, '.local')))
}

beforeEach(() => {
  for (const d of [repo, home, fake]) { fs.rmSync(d, { recursive: true, force: true }); fs.mkdirSync(d) }
  for (const f of ['scripts/install.sh', 'scripts/ship.sh', 'accounts/account.sh', 'accounts/compose.yml', '.gitignore']) {
    const from = path.join(import.meta.dirname, '..', f)
    put(path.join(repo, f), read(from), fs.statSync(from).mode)
  }
  for (const d of ['backend', 'engine']) put(path.join(repo, d, 'package.json'), '{}')
  git('init', '-q')
  git('add', '-A')
  git('commit', '-qm', 'one')
})

test('a fresh clone: every step, in order, then the address and the code', () => {
  const { status, stdout, stderr, did } = install()
  assert.equal(status, 0, stderr)
  assert.deepEqual(did, ALL)
  assert.equal(read(dotenv), ENV)
  assert.match(read(unit), new RegExp(`^ExecStart=/opt/node/bin/node ${repo}/accounts/launcher\\.mjs$`, 'm'))
  assert.match(stdout, /Open http:\/\/127\.0\.0\.1:5173\n.*first account: abc123def456\n$/)
})

test('again on an install that works: nothing is done', () => {
  install()
  fs.writeFileSync(path.join(fake, 'owned'), '')
  const before = read(unit)
  // Nor is a newer commit put live: that is ship.sh.
  put(path.join(repo, 'README.md'), 'x'); git('add', '-A'); git('commit', '-qm', 'two')
  const { status, stdout, did } = install()
  assert.equal(status, 0)
  assert.deepEqual(did, [])
  assert.equal(read(dotenv), ENV)
  assert.equal(read(unit), before)
  assert.match(stdout, /sign in/)
  assert.doesNotMatch(stdout, /abc123/)
})

test('after a failure, the next run goes on from there', () => {
  for (const [step, before] of [['launcher', 4], ['linger', 5], ['up', 6], ['deploy', 8], ['marker', 8], ['pull', 9]]) {
    for (const d of [home, fake]) { fs.rmSync(d, { recursive: true, force: true }); fs.mkdirSync(d) }
    fs.rmSync(dotenv, { force: true })
    spawnSync('git', ['-C', repo, 'update-ref', '-d', 'refs/jarvis/deployed'])
    const failed = install({ FAIL: step })
    assert.equal(failed.status, 1, step)
    assert.deepEqual(failed.did, ALL.slice(0, before), step)
    fs.mkdirSync(path.dirname(socket), { recursive: true })
    fs.writeFileSync(socket, '') // the launcher came up since
    const { status, stderr, did } = install()
    assert.equal(status, 0, `${step}: ${stderr}`)
    // The step that failed is done again, with the build that comes with a deploy.
    const from = { launcher: 4, deploy: 6, marker: 6 }[step] ?? before - 1
    assert.deepEqual(did, ALL.slice(from), step)
    assert.equal(read(dotenv), ENV, step)
  }
})

test('.env: what is there stays, empty lines count as none, the override is listed', () => {
  put(path.join(repo, 'docker-compose.override.yml'), '')
  put(dotenv, 'TZ=Europe/Lisbon\nORIGINAL_INSTALL=\nCOMPOSE_PROJECT_NAME="jarvis"') // no newline at the end
  assert.equal(install().status, 0)
  assert.equal(read(dotenv), 'TZ=Europe/Lisbon\nORIGINAL_INSTALL=\nCOMPOSE_PROJECT_NAME="jarvis"\nORIGINAL_INSTALL=0\nCOMPOSE_FILE=docker-compose.yml:docker-compose.override.yml:docker-compose.accounts.yml\n')
})

test('a .env that says otherwise is refused, not rewritten', () => {
  for (const [line, message] of [
    ['ORIGINAL_INSTALL=1', /ORIGINAL_INSTALL=1, and this needs ORIGINAL_INSTALL=0/],
    ['COMPOSE_PROJECT_NAME=other', /COMPOSE_PROJECT_NAME=other/],
    ['COMPOSE_FILE=docker-compose.yml', /COMPOSE_FILE=docker-compose\.yml, and/],
    ['ACCOUNTS_ROOT=/srv/accounts', /settings of their own/],
  ]) {
    put(dotenv, `${line}\n`)
    refuses(message)
  }
})

test('another install on this host is left alone', () => {
  refuses(/another checkout's: \/srv\/jarvis/, { PROJECTS: 'jarvis|/srv/jarvis|exited\\nother|/srv/other|running\\n' })
  refuses(/already runs as the Compose project mine/, { PROJECTS: `mine|${repo}|running\\n` })
  refuses(/settings of their own/, { ACCOUNTS_ROOT: '/srv/accounts' })
  for (const start of ['/usr/bin/node /srv/jarvis/accounts/launcher.mjs', `/usr/bin/node /srv${repo}/accounts/launcher.mjs`]) {
    put(unit, `[Service]\nExecStart=${start}\n`)
    refuses(/belongs to another checkout/)
    assert.match(read(unit), /\/srv/)
  }
  put(unit, `[Service]\nExecStart=/usr/bin/node ${repo}/accounts/launcher.mjs\nEnvironment=ACCOUNTS_SUBNETS=10.99\n`)
  refuses(/settings of its own/)
})

test('a unit written by hand for this checkout is kept, %h included', () => {
  fs.symlinkSync(dir, path.join(home, 'src'))
  const text = `[Service]\nExecStart=%h/node %h/src/jarvis/accounts/launcher.mjs\n# Settings, if any: Environment=ACCOUNTS_SUBNETS=10.213\n`
  put(unit, text)
  const { status, did } = install({}, path.join(home, 'src/jarvis'))
  assert.equal(status, 0)
  assert.equal(read(unit), text)
  assert.ok(!did.includes('reload'))
})

test('an older install with data is sent to import-original', () => {
  put(path.join(repo, 'agent/data/jarvis.db'), '')
  refuses(/Moving an original install/)
  put(dotenv, 'ORIGINAL_INSTALL=0\n')
  assert.equal(install().status, 0)
})

test('uncommitted changes are refused', () => {
  put(path.join(repo, 'new.txt'), '')
  refuses(/uncommitted/)
})

test('all that is missing is said at once, before anything', () => {
  refuses(/uid 1000[^]*Node 22[^]*Docker Engine 28[^]*Compose 2\.24[^]*systemd user session/, {
    AS_UID: '1001', NODE_VERSION: '20.9.0', DOCKER_VERSION: '27.5.1', COMPOSE_VERSION: '2.23.3', NO_SESSION: '1',
  })
  refuses(/Docker Engine 28/, { DOCKER_VERSION: '' }) // the daemon does not answer
})

test('a frontend without a port, behind a proxy', () => {
  assert.match(install({ PORT_LINE: '' }).stdout, /Open it at the address your proxy gives it\n/)
  assert.match(install({ PORT_LINE: '0.0.0.0:8080' }).stdout, /Open http:\/\/localhost:8080\n/)
})
