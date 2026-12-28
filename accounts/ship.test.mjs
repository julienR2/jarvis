// node --test accounts/ship.test.mjs (bash and git)
// scripts/ship.sh on a repository of its own, with a `docker` and an account.sh that
// only note what they were asked.
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, beforeEach, test } from 'node:test'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ship-test-'))
after(() => fs.rmSync(dir, { recursive: true, force: true }))
const repo = path.join(dir, 'repo')
const root = path.join(dir, 'root')
const log = path.join(dir, 'log')
const git = (...args) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { encoding: 'utf8' }).trim()
const put = (base, file, text, mode) => {
  fs.mkdirSync(path.dirname(path.join(base, file)), { recursive: true })
  fs.writeFileSync(path.join(base, file), text, { mode })
}
/** Commits a change to one file. */
const commit = (file) => { put(repo, file, `${Math.random()}`); git('add', '-A'); git('commit', '-qm', file) }

put(dir, 'bin/docker', `#!/bin/bash
if [ "$*" = 'compose config accounts-router' ]; then
  [ -z "$ROUTER_ROOT" ] || printf 'services:\\n  accounts-router:\\n        source: %s/launcher\\n' "$ROUTER_ROOT"
  exit
fi
echo "docker $*" >> ${log}
[[ "$*" != *' run '* ]] || exit "\${DEPLOY_RC:-0}"
`, 0o755)

function ship(args = [], env = {}) {
  fs.rmSync(log, { force: true })
  const { status, stdout } = spawnSync('bash', [path.join(repo, 'scripts/ship.sh'), ...args], {
    encoding: 'utf8', env: { PATH: `${dir}/bin:${process.env.PATH}`, HOME: dir, ACCOUNTS_ROOT: root, ROUTER_ROOT: root, ...env },
  })
  return { status, stdout, did: fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : [] }
}
const DEPLOY = 'docker compose run --rm deploy'
const BUILD = 'docker compose build backend engine deploy'
const ACCOUNTS = ['account release', 'account restart-all']

// Deployed and released at the same commit.
beforeEach(() => {
  fs.rmSync(repo, { recursive: true, force: true })
  fs.rmSync(root, { recursive: true, force: true })
  put(repo, 'scripts/ship.sh', fs.readFileSync(path.join(import.meta.dirname, '../scripts/ship.sh')))
  put(repo, 'accounts/account.sh', `#!/bin/bash\necho "account $*" >> ${log}\n`, 0o755)
  git('init', '-q')
  commit('README.md')
  git('update-ref', 'refs/jarvis/deployed', 'HEAD')
  fs.mkdirSync(path.join(root, 'releases'), { recursive: true })
  fs.symlinkSync(git('rev-parse', '--short', 'HEAD'), path.join(root, 'releases/current'))
})

test('accounts restart only for what they run', () => {
  commit('frontend/a.ts')
  assert.deepEqual(ship(['--fast']).did, [`${DEPLOY} --fast`, 'account release'])
  assert.deepEqual(ship(['--all']).did, [`${DEPLOY} --all`, ...ACCOUNTS])
  commit('backend/a.ts')
  assert.deepEqual(ship().did, [DEPLOY, ...ACCOUNTS])
})

test('a Dockerfile builds the images first, router/ restarts the router', () => {
  commit('engine/Dockerfile')
  commit('router/a.ts')
  assert.deepEqual(ship().did, [BUILD, DEPLOY, 'docker compose restart accounts-router', ...ACCOUNTS])
  assert.deepEqual(ship(['--dry-run']).did, [`${DEPLOY} --dry-run`])
})

test('a deploy that fails stops there', () => {
  commit('backend/a.ts')
  const { status, did } = ship([], { DEPLOY_RC: '1' })
  assert.equal(status, 1)
  assert.deepEqual(did, [DEPLOY])
})

test('without accounts here, only the deploy', () => {
  commit('backend/a.ts')
  const { status, did } = ship([], { ROUTER_ROOT: '' })
  assert.equal(status, 0)
  assert.deepEqual(did, [DEPLOY])
})

test("another install's accounts are left alone", () => {
  commit('backend/a.ts')
  const { status, did } = ship([], { ROUTER_ROOT: '/elsewhere' })
  assert.equal(status, 1)
  assert.deepEqual(did, [DEPLOY])
})
