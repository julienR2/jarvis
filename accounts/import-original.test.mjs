// node --test accounts/import-original.test.mjs (bash, git, GNU cp, du and grep)
// account.sh import-original on a made-up original install, in a repository of its
// own. The `docker` here runs the import and the router's script directly, with the
// mounts it was given; the rest it only answers.
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, beforeEach, test } from 'node:test'
import { DatabaseSync } from 'node:sqlite'

const here = path.join(import.meta.dirname, '..')
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'import-test-'))
after(() => fs.rmSync(dir, { recursive: true, force: true }))
const repo = path.join(dir, 'repo')
const agent = path.join(repo, 'agent')
const home = path.join(dir, 'engine-home')
const root = path.join(dir, 'root')
const routerData = path.join(dir, 'router')

const put = (base, file, text = file, mode) => {
  fs.mkdirSync(path.dirname(path.join(base, file)), { recursive: true })
  fs.writeFileSync(path.join(base, file), text, { mode })
}
const read = (...at) => fs.readFileSync(path.join(...at), 'utf8')
/** Every file under a directory with its content, and every link with its target. */
function tree(base) {
  const out = {}
  for (const e of fs.readdirSync(base, { recursive: true, withFileTypes: true })) {
    const at = path.join(e.parentPath, e.name)
    if (e.isSymbolicLink()) out[path.relative(base, at)] = `→ ${fs.readlinkSync(at)}`
    else if (e.isFile()) out[path.relative(base, at)] = fs.readFileSync(at, 'base64')
  }
  return out
}
const accounts = () => (fs.existsSync(path.join(routerData, 'accounts.json')) ? JSON.parse(read(routerData, 'accounts.json')) : [])
const imported = () => fs.readdirSync(root).filter((f) => /^[a-z2-7]{12}$/.test(f))

// Stands for Docker: `run -v a:b … node:25 …` runs here on the mounted directories.
put(dir, 'bin/docker', `#!/bin/bash
case "$*" in
  'compose config --format json') cat "${dir}/config.json" ;;
  'compose config --services') printf '%s\\n' backend engine frontend accounts-router ;;
  'ps -aq '*service=backend) [ -n "$REMOVED" ] || echo b1 ;;
  'ps -aq '*service=engine) [ -n "$REMOVED" ] || echo e1 ;;
  'ps -aq --filter network=made-up_default') echo b1 n1 ;;
  'ps -aq --filter network=shared') echo n2 ;;
  'inspect -f {{range '*) echo made-up_default; echo shared ;;
  'inspect -f '*made-up_default*) printf '/made-up-backend-1\\nbackend\\n/made-up-files-1\\nfiles\\n' ;;
  'inspect -f '*shared*) printf '/n8n\\nAutomation\\nhome.local\\n' ;;
  'compose config accounts-router') [ -n "$NO_ROUTER" ] || echo "        source: \${ROUTER_ROOT:-${root}}/launcher" ;;
  'compose --progress quiet run '*src/register.ts*)
    ROUTER_DATA=${routerData} exec "$NODE" ${here}/router/src/register.ts "\${@:11}" ;;
  'volume ls '*) echo made-up_engine-home ;;
  'ps '*) [ -z "$RUNNING" ] || echo "$RUNNING" ;;
  'run '*)
    while [ "$1" != node:25 ]; do
      case "$1" in
        -e) export "$2"; shift ;;
        -v) case "$2" in
              *:/from/agent:ro) export FROM_AGENT=\${2%%:*} ;;
              made-up_engine-home:/from/home:ro) export FROM_HOME=${home} ;;
              *:/to) export TO=\${2%%:*} ;;
            esac; shift ;;
      esac
      shift
    done
    if [ "$2" = find ]; then exec find "$TO" "\${@:4}"; fi
    [ -z "$BREAK_COPY" ] || [ "$4" != copy ] || { mkdir "$TO/data"; exit 1; }
    exec "$NODE" --no-warnings ${here}/accounts/import-original.mjs "$4" ;;
  *) echo "unexpected: docker $*" >&2; exit 9 ;;
esac
`, 0o755)

function run(args = [], env = {}) {
  const { status, stdout, stderr } = spawnSync('bash', [path.join(repo, 'accounts/account.sh'), 'import-original', ...args], {
    encoding: 'utf8', env: { PATH: `${dir}/bin:${process.env.PATH}`, HOME: dir, NODE: process.execPath, ACCOUNTS_ROOT: root, ...env },
  })
  return { status, stdout, stderr }
}

/** The database of a stopped backend: its last writes still in the journal. */
function database(users = ['Sam@example.org'], change = () => {}) {
  const made = path.join(dir, 'made')
  fs.rmSync(made, { recursive: true, force: true })
  fs.mkdirSync(made)
  const db = new DatabaseSync(path.join(made, 'jarvis.db'))
  db.exec(`PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0;
    CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT UNIQUE NOT NULL, password_hash TEXT NOT NULL);
    CREATE TABLE conversations (id TEXT PRIMARY KEY, title TEXT, app_token TEXT);
    CREATE TABLE webhooks (id TEXT PRIMARY KEY, name TEXT, prompt TEXT, token TEXT);
    CREATE TABLE crons (id TEXT PRIMARY KEY, name TEXT, prompt TEXT);
    CREATE TABLE connectors (id TEXT PRIMARY KEY, fields_json TEXT, hosts_json TEXT DEFAULT '[]', hide_values INTEGER DEFAULT 0);
    PRAGMA wal_checkpoint(TRUNCATE);
    INSERT INTO conversations VALUES ('c1', 'From before', '${'a'.repeat(32)}');
    INSERT INTO webhooks VALUES ('w1', 'Door', 'Say who', '${randomUUID()}')`)
  for (const email of users) db.prepare("INSERT INTO users (email, password_hash) VALUES (?, 'made-up-hash')").run(email)
  change(db)
  for (const f of ['jarvis.db', 'jarvis.db-wal']) {
    fs.mkdirSync(path.join(agent, 'data'), { recursive: true })
    fs.copyFileSync(path.join(made, f), path.join(agent, 'data', f))
  }
  db.close()
}

const config = (extra = {}) => put(dir, 'config.json', JSON.stringify({
  name: 'made-up',
  networks: { default: { name: 'made-up_default' }, shared: { name: 'shared', external: true } },
  services: {
    backend: { volumes: [{ target: '/jarvis' }], networks: { default: null } },
    engine: { volumes: [{ target: '/jarvis/agent' }], networks: { default: null }, environment: { PORT: '3010' } },
    frontend: {},
    'accounts-router': { environment: { ROUTER_APPS_DOMAIN: '-apps.example.org' } },
    ...extra,
  },
}, null, 2))

const SECRETS = { jwt: 'made-up-jwt', internal: 'made-up-internal', modelAccess: { openrouter: { key: 'made-up-key' } } }

beforeEach(() => {
  for (const d of [repo, home, root, routerData]) fs.rmSync(d, { recursive: true, force: true })
  // What the repository ships.
  for (const f of ['agent/CLAUDE.md', 'agent/settings.json', 'agent/mcp.json', 'agent/rules/safety.md', 'agent/skills/apps/SKILL.md']) put(repo, f)
  put(repo, '.gitignore', fs.readFileSync(path.join(here, '.gitignore')))
  fs.mkdirSync(path.join(repo, 'accounts'))
  fs.copyFileSync(path.join(here, 'accounts/account.sh'), path.join(repo, 'accounts/account.sh'))
  const git = (...args) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args])
  git('init', '-q')
  git('add', '-A')
  git('commit', '-qm', 'made up')
  fs.mkdirSync(path.join(root, 'releases/abc'), { recursive: true })
  fs.symlinkSync('abc', path.join(root, 'releases/current'))
  config()

  // What a person has on it.
  database()
  put(agent, 'data/secrets.json', JSON.stringify(SECRETS))
  for (const f of ['data/vapid.json', 'data/app-state/c1.json', 'data/private-uploads/p1/a.png', 'data/engine/credentials.json', 'data/secrets.before-model-access.json',
    'data/browser-profile/.config/chromium/Default/Cookies', 'workspace/notes.md', 'workspace/apps/c1/index.html', 'workspace/uploads/c1/b.png', 'workspace/uploads/loose.txt',
    'skills/mine/SKILL.md', 'projects/-jarvis-agent-workspace/s1.jsonl', '.claude.json', 'CLAUDE.local.md', '.credentials.json', 'rules/mine.md']) put(agent, f)
  fs.symlinkSync('made-up-container-7', path.join(agent, 'data/browser-profile/.config/chromium/SingletonLock'))
  fs.symlinkSync('/nowhere/else', path.join(agent, 'workspace/link'))
  for (const f of ['.gitconfig', '.local/bin/tool']) put(home, f)
})

test('everything lands where an account keeps it, and the original is untouched', () => {
  const before = [tree(agent), tree(home)]
  const { status, stdout, stderr } = run()
  assert.equal(status, 0, stderr)
  const [id] = imported()
  const files = tree(path.join(root, id))
  delete files['data/jarvis.db']
  assert.deepEqual(Object.keys(files).sort(), [
    'browser/.config/chromium/Default/Cookies',
    'data/app-state/c1.json', 'data/private-uploads/p1/a.png', 'data/secrets.json', 'data/vapid.json',
    'home/.gitconfig', 'home/.local/bin/tool',
    'skills/mine/SKILL.md',
    'state/.claude.json', 'state/CLAUDE.local.md', 'state/projects/-jarvis-agent-workspace/s1.jsonl',
    'uploads/c1/b.png', 'uploads/loose.txt',
    'workspace/apps/c1/index.html', 'workspace/link', 'workspace/notes.md',
  ])
  assert.equal(files['workspace/link'], '→ /nowhere/else')
  assert.deepEqual(JSON.parse(read(root, id, 'data/secrets.json')), SECRETS)

  // Whole, although all of it was still in the journal.
  const db = new DatabaseSync(path.join(root, id, 'data/jarvis.db'), { readOnly: true })
  assert.equal(db.prepare('SELECT email FROM users').get().email, 'Sam@example.org')
  assert.equal(db.prepare('SELECT title FROM conversations').get().title, 'From before')
  db.close()
  assert.deepEqual([tree(agent), tree(home)], before)

  const [account, ...others] = accounts()
  assert.deepEqual(others, [])
  assert.partialDeepStrictEqual(account, { id, email: 'sam@example.org', backend: `http://acct-${id}:3005`, admin: true })
  assert.match(stdout, new RegExp(`ORIGINAL_INSTALL=0\n *ROUTER_DEFAULT_BACKEND=none\n[^]*account.sh up ${id}\n[^]*docker compose up -d`))
  assert.match(stderr, new RegExp(`home-apps.example.org: that name stops answering. The same apps are at ${id}-apps`))
})

test('the email the default install had claimed goes to the account, the others stay', () => {
  put(routerData, 'accounts.json', JSON.stringify([
    { id: 'default', email: 'sam@example.org', backend: 'default' }, { id: 'default', email: 'julia@example.org', backend: 'default' },
    { id: 'aaaaaaaaaaaa', email: 'ana@example.org', backend: 'x' }]))
  assert.equal(run().status, 0)
  assert.deepEqual(accounts().map((a) => [a.email, a.id]), [['julia@example.org', 'default'], ['ana@example.org', 'aaaaaaaaaaaa'], ['sam@example.org', imported()[0]]])
})

test('a dry run copies nothing, on an install that runs or has no accounts yet', () => {
  const { status, stdout, stderr } = run(['--dry-run'], { RUNNING: 'backend', NO_ROUTER: '1' })
  assert.equal(status, 0, stderr)
  assert.match(stdout, /turn accounts on[^]*docker compose stop backend \nDry run: nothing was copied/)
  assert.match(stderr, /browser profile +\d+ kB +→ browser\//)
  assert.match(stderr, /With 1 conversations/)
  assert.deepEqual(imported(), [])
  assert.deepEqual(accounts(), [])
})

test('it says what will not follow', () => {
  database(['sam@example.org'], (db) => {
    db.exec("INSERT INTO crons VALUES ('r1', 'Backup', 'curl http://files:3923/x, then http://backend:3005/internal and https://example.org/')")
    db.exec("INSERT INTO webhooks VALUES ('w2', 'Old', '', 'made-up')")
    const connector = db.prepare('INSERT INTO connectors VALUES (?, ?, ?, 0)')
    const secret = (value = 'made-up-secret') => ({ key: 'TOKEN', value, type: 'password' })
    connector.run('nas', JSON.stringify([{ key: 'URL', value: 'http://192.168.1.9:5000', type: 'text' }, secret()]), '[]')
    connector.run('odd', JSON.stringify([secret()]), '[]')
    connector.run('zed', JSON.stringify([secret()]), '[]')
    connector.run('github', JSON.stringify([secret()]), '[]')
    connector.run('shop', JSON.stringify([secret()]), '["api.shop.example"]')
    connector.run('own', JSON.stringify([{ key: 'URL', value: 'https://own.example.org', type: 'text' }, secret()]), '[]')
  })
  put(agent, 'skills/mine/run.sh', 'curl "http://automation:5678/" -H "Bearer $OPENROUTER_API_KEY"')
  put(agent, 'mcp.json', 'changed')
  config({
    engine: { volumes: [{ target: '/jarvis/agent' }, { target: '/media' }], networks: { default: null, shared: null }, environment: { PORT: '3010', MINE: '1' } },
  })
  const { stderr } = run(['--dry-run'])
  const notes = stderr.split('\n').filter((l) => l.startsWith('  - '))
  for (const expected of [
    /secrets\.before-model-access\.json/, /\.credentials\.json/, /personal rules.*mine\.md/, /agent\/mcp\.json was edited/,
    /^ {2}- \/media, mounted in the engine/, /network `shared` of the engine/, /MINE, set for the engine/,
    /connector nas: 192\.168\.1\.9:5000 is not/, /secret of these connectors: odd, zed\. Unless/,
    /files:3923, .*routine "Backup"/, /automation:5678, .*skills\/mine\/run\.sh/, /\$OPENROUTER_API_KEY, .*skills\/mine\/run\.sh/,
    /home-apps\.example\.org/, /^ {2}- 1 webhook\(s\) with a URL of an unusual shape/,
  ]) assert.equal(notes.filter((n) => expected.test(n)).length, 1, `${expected} in\n${notes.join('\n')}`)
  assert.equal(notes.length, 14, notes.join('\n'))
})

test('in files, only a name the original really reaches is reported, once', () => {
  // As the test data of an installed package has them.
  put(agent, 'workspace/tool/urls.py', ['foo', 'a', 'host:9000', '0xffffffff', 'example.local', 'home.local', '10.0.1.58:8080', '127.1', 'db.internal']
    .map((host) => `parse("http://${host}/")`).join('\n'))
  for (const n of [1, 2, 3, 4, 5]) put(agent, `workspace/f${n}.sh`, 'curl http://n8n:5678/x http://N8N/y')
  database(['sam@example.org'], (db) => db.exec("INSERT INTO crons VALUES ('r1', 'Lamp', 'curl http://lamp.local/on')"))

  const local = () => run(['--dry-run']).stderr.split('\n').filter((l) => l.includes('not a public address'))
  const [lamp, n8n, ...rest] = local()
  assert.deepEqual(rest, [])
  assert.match(lamp, /lamp\.local, .*routine "Lamp"/)
  assert.match(n8n, /n8n:5678 and N8N, .*named in workspace\/f\d\.sh, workspace\/f\d\.sh, workspace\/f\d\.sh and 2 more$/i)

  // Without the containers of the original, the networks are those of its Compose file.
  assert.equal(run(['--dry-run'], { REMOVED: '1' }).status, 0)
  assert.equal(run(['--dry-run'], { REMOVED: '1' }).stderr.includes('n8n:5678'), true)
})

test('several users: one has to be chosen, and the others are named', () => {
  database(['sam@example.org', 'julia@example.org'])
  assert.match(run().stderr, /choose with --email\. They are sam@example\.org, julia@example\.org/)
  assert.match(run(['--email', 'ana@example.org']).stderr, /no such user/)
  assert.deepEqual(imported(), [])
  const { status, stderr } = run(['--email', 'Julia@example.org'])
  assert.equal(status, 0, stderr)
  assert.match(stderr, /sam@example\.org can no longer sign in/)
  assert.equal(accounts()[0].email, 'julia@example.org')
})

test('what it refuses, leaving nothing behind', () => {
  const refused = (env, message, args) => {
    const { status, stderr } = run(args, env)
    assert.equal(status, 1)
    assert.match(stderr, message)
    assert.deepEqual(imported(), [])
  }
  refused({ RUNNING: 'backend\nengine' }, /running, stop it first: docker compose stop backend engine/)
  refused({ NO_ROUTER: '1' }, /accounts are not turned on/)
  refused({ ROUTER_ROOT: '/elsewhere' }, /are in \/elsewhere, not/)
  refused({ BREAK_COPY: '1' }, /the copy failed/)
  refused({}, /usage/, ['sam@example.org'])
  assert.deepEqual(accounts(), [])

  put(agent, 'data/secrets.json', JSON.stringify({ ...SECRETS, modelAccess: undefined }))
  refused({}, /has not run this version yet/)
  put(agent, 'data/secrets.json', JSON.stringify(SECRETS))
  database([])
  refused({}, /nobody has signed up/)
})

test('an email that has an account is refused, until the router forgets it', () => {
  assert.equal(run().status, 0)
  const [id] = imported()
  const again = run()
  assert.equal(again.status, 1)
  assert.match(again.stderr, new RegExp(`already has an account: ${id}`))
  assert.deepEqual(imported(), [id])

  const register = (...args) => spawnSync(process.execPath, [path.join(here, 'router/src/register.ts'), ...args], { env: { ROUTER_DATA: routerData }, encoding: 'utf8' }).status
  assert.equal(register('--remove', 'default'), 1)
  assert.equal(register('not-an-id', 'ana@example.org'), 1)
  assert.equal(register(id, 'ana@example.org'), 1)
  assert.equal(register('--remove', id), 0)
  assert.deepEqual(accounts(), [])
  assert.equal(run().status, 0)
  assert.equal(imported().length, 2)
})
