// node --test accounts/account.test.mjs (bash and flock)
// account.sh on a checkout and an ACCOUNTS_ROOT of its own, with a `docker` that
// only notes what it was given.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'

const ID = 'abcdefghijkl'
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'account-test-'))
after(() => fs.rmSync(dir, { recursive: true, force: true }))

const repo = path.join(dir, 'repo')
const root = path.join(dir, 'root')
const data = path.join(root, ID)
const log = path.join(dir, 'log')
for (const d of [path.join(repo, 'accounts'), path.join(repo, 'frontend/dist'), path.join(root, 'releases/abc/agent/skills'), path.join(root, 'releases/abc/agent/rules'), path.join(dir, 'bin')]) fs.mkdirSync(d, { recursive: true })
fs.symlinkSync('abc', path.join(root, 'releases/current'))
fs.copyFileSync(path.join(import.meta.dirname, 'account.sh'), path.join(repo, 'accounts/account.sh'))
fs.writeFileSync(path.join(dir, 'bin/docker'), `#!/bin/bash
if [ "$1" = ps ]; then
  [ -z "$PS_FAILS" ] || exit 1
  if [ -n "$PROJECTS" ]; then printf '%s\\n' $PROJECTS
  elif [ -n "$RUNNING" ]; then printf 'engine Up 1 minute\\n'; fi
elif [ "$1" = compose ]; then
  { echo "args $*"; env | grep -E '^(ACCOUNT_|JARVIS_)' | sort; } >> ${log}
fi
`, { mode: 0o755 })

/** Runs a command; the variables given to the last `docker compose`, if any. */
function run(args, { limits, env = {}, dotenv } = {}) {
  fs.rmSync(log, { force: true })
  fs.mkdirSync(data, { recursive: true })
  const put = (file, text) => (text === undefined ? fs.rmSync(file, { force: true }) : fs.writeFileSync(file, text))
  put(path.join(data, 'limits.env'), limits)
  put(path.join(repo, '.env'), dotenv)
  const { status, stdout, stderr } = spawnSync('bash', [path.join(repo, 'accounts/account.sh'), ...args], {
    encoding: 'utf8', env: { PATH: `${dir}/bin:${process.env.PATH}`, HOME: dir, ACCOUNTS_ROOT: root, ...env },
  })
  const given = fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : ''
  return { status, stdout, stderr, given, vars: Object.fromEntries(given.split('\n').filter((l) => /^\w+=/.test(l)).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)])) }
}
const up = (options) => run(['up', ID], options)

test('without a limits file, compose.yml decides', () => {
  const { status, stdout, vars } = up()
  assert.equal(status, 0)
  assert.equal(stdout, 'ready\n')
  assert.equal(vars.ACCOUNT_ENGINE_MEM, undefined)
  assert.equal(vars.ACCOUNT_DATA, data)
})

test('limits.env raises an account\'s ceilings, over the environment', () => {
  const { status, vars } = up({
    env: { ACCOUNT_ENGINE_MEM: '3g', ACCOUNT_ENGINE_PIDS: '600' },
    limits: '# big\n\nACCOUNT_ENGINE_MEM=6g\nACCOUNT_ENGINE_CPUS=1.5\nACCOUNT_ENGINE_SESSIONS=8\nACCOUNT_BACKEND_MEM=768m',
  })
  assert.equal(status, 0)
  assert.deepEqual(
    ['ENGINE_MEM', 'ENGINE_CPUS', 'ENGINE_PIDS', 'ENGINE_SESSIONS', 'BACKEND_MEM'].map((k) => vars[`ACCOUNT_${k}`]),
    ['6g', '1.5', '600', '8', '768m'],
  )
})

test('anything else in limits.env is refused, and nothing starts', () => {
  for (const line of [
    'ACCOUNT_DATA=/', 'JARVIS_REPO=/', 'ACCOUNT_ENGINE_IMAGE=evil', 'PATH=/tmp', 'ACCOUNT_ENGINE_MEM', ' ACCOUNT_ENGINE_MEM=6g', 'export ACCOUNT_ENGINE_MEM=6g',
    'ACCOUNT_ENGINE_MEM=', 'ACCOUNT_ENGINE_MEM=6', 'ACCOUNT_ENGINE_MEM=0g', 'ACCOUNT_ENGINE_MEM=-1g', 'ACCOUNT_ENGINE_MEM=6g ', 'ACCOUNT_ENGINE_MEM="6g"',
    'ACCOUNT_ENGINE_MEM=6g # x', 'ACCOUNT_ENGINE_MEM=$(touch x)', 'ACCOUNT_ENGINE_MEM=${JARVIS_REPO}', 'ACCOUNT_ENGINE_MEM=6g\r',
    'ACCOUNT_ENGINE_CPUS=0', 'ACCOUNT_ENGINE_CPUS=0.0', 'ACCOUNT_ENGINE_CPUS=1.', 'ACCOUNT_ENGINE_PIDS=-1', 'ACCOUNT_ENGINE_SESSIONS=0', 'ACCOUNT_ENGINE_SESSIONS=8,9',
    'ACCOUNT_TZ=', 'ACCOUNT_TZ=/etc/passwd', 'ACCOUNT_TZ=../x', 'ACCOUNT_TZ=Europe/', 'ACCOUNT_TZ=:UTC', 'ACCOUNT_TZ=+2', 'ACCOUNT_TZ="UTC"', 'ACCOUNT_TZ=Europe/Lisbon # x', 'ACCOUNT_TZ=$(date)', 'TZ=UTC',
  ]) {
    const { status, stderr, given } = up({ limits: `ACCOUNT_ENGINE_PIDS=10\n${line}\n` })
    assert.equal(status, 1, line)
    assert.match(stderr, /^error: limits\.env, line 2: /, line)
    assert.equal(given, '', line)
  }
})

test('a mistake in limits.env does not stop a running account at restart-all', () => {
  const env = { RUNNING: '1' }
  const bad = run(['restart-all'], { env, limits: 'nope\n' })
  assert.equal(bad.status, 1)
  assert.match(bad.stdout, new RegExp(`^${ID} error: limits.env, line 1`))
  assert.equal(bad.given, '')
  const good = run(['restart-all'], { env, limits: 'ACCOUNT_ENGINE_MEM=6g\n' })
  assert.equal(good.stdout, `${ID} ready\n`)
  assert.match(good.given, / stop\n[^]* up -d /)
  assert.equal(run(['down', ID], { env, limits: 'nope\n' }).status, 0) // stopping never needs it
})

test("the time zone is the install's, whoever starts the account", () => {
  const tz = (dotenv, TZ) => up({ dotenv, env: TZ ? { TZ } : {} }).vars.ACCOUNT_TZ
  assert.equal(tz('A=1\nTZ=Europe/Paris\n', 'UTC'), 'Europe/Paris')
  assert.equal(tz('TZ="America/New_York" # home\n'), 'America/New_York')
  assert.equal(tz("export TZ='Etc/GMT+5'"), 'Etc/GMT+5')
  assert.equal(tz('#TZ=Asia/Tokyo\nMYTZ=x\nTZ=\n', 'Europe/Paris'), 'Europe/Paris')
  assert.equal(tz(undefined, 'Europe/Paris'), 'Europe/Paris')
  assert.equal(tz(undefined), 'UTC')
})

test("an account's own time zone, in limits.env, replaces the install's", () => {
  const tz = (limits, env) => up({ limits, env, dotenv: 'TZ=Europe/Paris\n' }).vars.ACCOUNT_TZ
  for (const name of ['Europe/Lisbon', 'America/Argentina/Buenos_Aires', 'Etc/GMT+5', 'UTC']) assert.equal(tz(`ACCOUNT_TZ=${name}\n`), name)
  assert.equal(tz('ACCOUNT_ENGINE_MEM=6g\n'), 'Europe/Paris')
  assert.equal(tz(undefined, { ACCOUNT_TZ: 'Asia/Tokyo' }), 'Europe/Paris') // not from the environment
})

test("running: this install's accounts, each once, whatever directories exist", () => {
  const PROJECTS = ['jarvis', `jarvis-acct-${ID}`, `jarvis-acct-${ID}`, 'jarvis-acct-short', 'jarvis-next-acct-bbbbbbbbbbbb'].join(' ')
  assert.equal(run(['running'], { env: { PROJECTS } }).stdout, `${ID}\n`)
  assert.equal(run(['running'], { env: { PROJECTS, ACCOUNTS_PROJECT_PREFIX: 'jarvis-next-acct-' } }).stdout, 'bbbbbbbbbbbb\n')
  assert.equal(run(['running']).stdout, '')
  assert.equal(run(['running'], { env: { PS_FAILS: '1' } }).status, 1) // not "none"
})

/** The release accounts start on, with these skills and rules only. */
function ships(skills, rules = []) {
  const agent = path.join(root, 'releases/abc/agent')
  for (const d of ['skills', 'rules']) {
    fs.rmSync(path.join(agent, d), { recursive: true, force: true })
    fs.mkdirSync(path.join(agent, d))
  }
  for (const s of skills) skill(path.join(agent, 'skills'), s, 'shipped')
  for (const r of rules) fs.writeFileSync(path.join(agent, 'rules', r), 'shipped')
}
function skill(at, name, text) {
  fs.mkdirSync(path.join(at, name), { recursive: true })
  fs.writeFileSync(path.join(at, name, 'SKILL.md'), text)
}
const own = path.join(data, 'skills')
const inAccount = () => Object.fromEntries(fs.readdirSync(own).sort().map((s) => [s, fs.readFileSync(path.join(own, s, 'SKILL.md'), 'utf8')]))

test('a skill or rule that stops shipping leaves the account, a personal skill stays', () => {
  fs.rmSync(data, { recursive: true, force: true })
  ships(['apps', 'old name'], ['safety.md', 'old.md'])
  skill(own, 'mine', 'personal')
  assert.equal(up().status, 0)
  assert.deepEqual(inAccount(), { apps: 'shipped', mine: 'personal', 'old name': 'shipped' })

  ships(['apps', 'new'], ['safety.md'])
  assert.equal(up().status, 0)
  assert.deepEqual(inAccount(), { apps: 'shipped', mine: 'personal', new: 'shipped' })
  assert.deepEqual(fs.readdirSync(path.join(data, 'rules')), ['safety.md'])

  // The name is free again: what the person makes of it is theirs.
  skill(own, 'old name', 'personal')
  for (let i = 0; i < 2; i++) assert.equal(up().status, 0)
  assert.deepEqual(inAccount(), { apps: 'shipped', mine: 'personal', new: 'shipped', 'old name': 'personal' })
})

test('an account from before the list keeps what it has, once', () => {
  fs.rmSync(data, { recursive: true, force: true })
  ships(['apps'])
  for (const s of ['apps', 'retired', 'mine']) skill(own, s, 'before')
  assert.equal(up().status, 0)
  assert.deepEqual(inAccount(), { apps: 'shipped', mine: 'before', retired: 'before' })
  assert.equal(fs.readFileSync(path.join(data, 'shipped-skills'), 'utf8'), 'apps\n')
  ships([])
  assert.equal(up().status, 0)
  assert.deepEqual(inAccount(), { mine: 'before', retired: 'before' })
})
