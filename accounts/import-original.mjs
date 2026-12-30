// Copies the data of an original install (docker-compose.yml) into a new account's
// directories (compose.yml). Run by `account.sh import-original`, in a container of
// its own without network, as root: some of the files belong to it.
//
//   node import-original.mjs plan    what would be copied, and what will not follow
//   node import-original.mjs copy
//
// The report goes to stderr, the email of the person being moved to stdout. The
// original is mounted read-only and never written to. Both shapes mount everything at
// the same paths in their containers (/jarvis/agent/…), so nothing in the database or
// in a transcript is rewritten. What an account makes for itself (mirrors of its keys,
// placeholders, certificates, the browser's password) is left for its first start.
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { knownService } from '../backend/src/connector-hosts.ts'

const env = process.env
const AGENT = env.FROM_AGENT || '/from/agent'
const HOME = env.FROM_HOME || '/from/home'
const TO = env.TO || '/to'
const lines = (text) => (text ?? '').split('\n').filter(Boolean)
/** An install from another checkout, which may be of an older version. */
const OTHER = !!env.FROM_OTHER

const say = (line = '') => console.error(line)
const die = (message) => { say(`error: ${message}`); process.exit(1) }

// ── What goes where ──────────────────────────────────────────────────────────

const list = (dir) => (existsSync(dir) ? readdirSync(dir).sort() : [])
const pick = (dir, keep) => list(dir).filter(keep).map((name) => join(dir, name))

const DATA = join(AGENT, 'data')
/** All the backend keeps there that is not made again at a start. */
const DATA_KEPT = ['jarvis.db', 'jarvis.db-wal', 'secrets.json', 'vapid.json', 'app-state', 'private-uploads', 'private-uploads-archive']
const DATA_REMADE = ['jarvis.db-shm', 'engine', 'browser-profile']
const SHIPPED_SKILLS = lines(env.SHIPPED_SKILLS)
/** Mounted from elsewhere in an account, or listed below. */
const NOT_STATE = ['data', 'workspace', 'skills', 'rules', 'CLAUDE.md', 'settings.json', 'mcp.json']
/** The CLI's own login, if someone made one: an account's agent holds no model key. */
const LOGIN = '.credentials.json'

const MAP = [
  ['database, secrets', pick(DATA, (f) => DATA_KEPT.includes(f)), 'data'],
  ['browser profile', pick(join(DATA, 'browser-profile'), () => true), 'browser'],
  ['workspace', pick(join(AGENT, 'workspace'), (f) => f !== 'uploads'), 'workspace'],
  ['uploads', pick(join(AGENT, 'workspace/uploads'), () => true), 'uploads'],
  ['personal skills', pick(join(AGENT, 'skills'), (f) => !SHIPPED_SKILLS.includes(f)), 'skills'],
  ['CLI state', pick(AGENT, (f) => !NOT_STATE.includes(f) && f !== LOGIN), 'state'],
  ["agent's home", pick(HOME, () => true), 'home'],
]

function bytes(paths) {
  if (!paths.length) return 0
  let out
  // A file may go while an install that runs is looked at.
  try { out = execFileSync('du', ['-scB1', '--files0-from=-'], { input: paths.join('\0'), encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'], maxBuffer: 1 << 28 }) } catch (err) { out = err.stdout }
  return Number(/(\d+)\ttotal\n$/.exec(out)?.[1] ?? 0)
}
const size = (n) => (n < 1e6 ? `${Math.ceil(n / 1e3)} kB` : n < 1e9 ? `${Math.round(n / 1e6)} MB` : `${(n / 1e9).toFixed(1)} GB`)

// ── What will not be as before ───────────────────────────────────────────────

/** Certainly not a public address. */
const LOCAL = String.raw`([A-Za-z0-9_-]+|10\.[0-9.]+|127\.[0-9.]+|192\.168\.[0-9.]+|169\.254\.[0-9.]+|172\.(1[6-9]|2[0-9]|3[01])\.[0-9.]+|[A-Za-z0-9.-]+\.(local|lan|internal|home\.arpa))`
const LOCAL_URL = String.raw`https?://${LOCAL}(:[0-9]+)?([^A-Za-z0-9.:@_-]|$)`
/** Reached under the same name from an account's engine. */
const OWN = ['backend', 'engine', 'playwright', 'chromium', 'localhost', '127.0.0.1']
const MODEL_KEYS = 'OPENROUTER_API_KEY|CLAUDE_CODE_OAUTH_TOKEN|ANTHROPIC_(API_KEY|AUTH_TOKEN)'

const localHosts = (text) => [...text.matchAll(new RegExp(LOCAL_URL, 'g'))].filter((m) => !OWN.includes(m[1])).map((m) => m[1] + (m[4] ?? ''))
const nameOf = (host) => host.replace(/:\d+$/, '').toLowerCase()
/** What the original can resolve by itself: its containers' names and aliases, from account.sh. */
const REACHABLE = new Set(lines(env.REACHABLE).map((name) => name.toLowerCase()))
/**
 * Files hold other people's text too, installed packages and their test data: there,
 * only a name the original really reaches counts, and no IP or `.local` one.
 */
const reached = (host) => REACHABLE.has(nameOf(host)) && !/^[\d.]+$|\.local$/.test(nameOf(host))
const modelKeys = (text) => [...text.matchAll(new RegExp(MODEL_KEYS, 'g'))].map((m) => m[0])

/** [file, match] of what the person or the agent wrote; not uploads, nor installed packages. */
function grep(pattern) {
  const roots = [...pick(join(AGENT, 'skills'), (f) => !SHIPPED_SKILLS.includes(f)), join(AGENT, 'CLAUDE.local.md'), join(AGENT, 'workspace'),
    ...list(join(AGENT, 'projects')).map((p) => join(AGENT, 'projects', p, 'memory'))].filter(existsSync)
  if (!roots.length) return []
  const skip = ['node_modules', '.git', '.venv', 'venv', 'uploads', 'uploads-archive', 'apps-archive'].map((d) => `--exclude-dir=${d}`)
  let out
  try { out = execFileSync('grep', ['-rIoZE', ...skip, '-e', pattern, '--', ...roots], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 1 << 28 }) } catch (err) { out = err.stdout ?? '' }
  return lines(out).map((line) => line.split('\0')).map(([file, match]) => [file.slice(AGENT.length + 1), match ?? ''])
}

/** `found`: [where, what] pairs, told once per `key(what)`, in every form it was found in. */
function group(found, tell, key = (what) => what) {
  const groups = new Map()
  for (const [where, what] of found) {
    const at = groups.get(key(what)) ?? { forms: new Set(), places: new Set() }
    groups.set(key(what), at)
    at.forms.add(what)
    at.places.add(where)
  }
  return [...groups.values()].map(({ forms, places }) => tell([...forms].join(' and '),
    [...places].slice(0, 3).join(', ') + (places.size > 3 ? ` and ${places.size - 3} more` : '')))
}

function fromCompose(config) {
  const { backend, engine, frontend, 'accounts-router': router } = config.services ?? {}
  const notes = []
  // An engine from before the agent was kept out of the repository: all of it, and .env.
  const open = OTHER && !!engine?.environment?.SECRETS_PATH
  const mounts = {
    backend: [backend, ['/jarvis', '/jarvis/backend/node_modules']],
    engine: [engine, ['/jarvis/engine', '/jarvis/engine/node_modules', '/jarvis/agent', '/run/jarvis', '/home/node',
      ...['CLAUDE.md', 'settings.json', 'mcp.json', 'rules', 'skills'].map((f) => `/jarvis/agent/${f}`),
      ...(open ? ['/jarvis', '/jarvis/backend/node_modules', '/jarvis/frontend/node_modules'] : [])]],
  }
  for (const [name, [service, usual]] of Object.entries(mounts)) {
    for (const { target } of service?.volumes ?? []) if (!usual.includes(target)) notes.push(`${target}, mounted in the ${name} by an override: not in an account, not copied`)
    for (const network of Object.keys(service?.networks ?? {})) if (network !== 'default') notes.push(`the Docker network \`${network}\` of the ${name}: an account is not on it, nor reachable from it`)
  }
  const usualEnv = ['CLAUDE_CONFIG_DIR', 'WORKSPACE_DIR', 'BACKEND_URL', 'PORT', 'TZ', 'CLAUDE_TELEMETRY']
  const extraEnv = Object.entries(engine?.environment ?? {}).filter(([name]) => !usualEnv.includes(name))
  const dotEnv = open ? extraEnv.filter(([name, value]) => backend?.environment?.[name] === value).map(([name]) => name) : []
  for (const [name] of extraEnv) if (!dotEnv.includes(name)) notes.push(`${name}, set for the engine by an override: not in an account`)
  const seen = dotEnv.filter((name) => name !== 'SECRETS_PATH' && backend.environment[name])
  if (seen.length) notes.push(`set in .env, which that agent could read: ${seen.join(', ')}. Not in an account`)
  for (const name of ['JWT_EXPIRES_IN', 'TRUST_PROXY']) if (backend?.environment?.[name]) notes.push(`${name} in .env: accounts have the default`)

  const domain = router?.environment?.ROUTER_APPS_DOMAIN
  const label = router?.environment?.ROUTER_DEFAULT_APPS_LABEL || 'home'
  const host = (name) => `${name}${domain.startsWith('-') ? '' : '.'}${domain}`
  const built = frontend?.environment?.VITE_APPS_ORIGIN
  if (OTHER) {
    const at = domain ? host(label) : built
    if (at) notes.push(`app links handed out so far, at ${at}: that address leads to the other install`)
    const tz = backend?.environment?.TZ || 'UTC'
    if (tz !== env.INSTALL_TZ) notes.push(`its time zone is ${tz}, and ${env.INSTALL_TZ} here. For its routines to keep their hours, put this line in the account's limits.env: ACCOUNT_TZ=${tz}`)
  } else if (domain) notes.push(`app links handed out so far, at ${host(label)}: that name stops answering. The same apps are at ${host(env.ACCOUNT_ID || '<id>')}`)
  else if (built) notes.push(`apps open at ${built} (VITE_APPS_ORIGIN): have it lead to the frontend, not to the original backend, or set ROUTER_APPS_DOMAIN`)
  return notes
}

function fromDatabase(db) {
  /** Nothing, on a database from before that table or column. */
  const all = (sql) => { try { return db.prepare(sql).all() } catch { return [] } }
  const notes = []
  const unknown = []
  // `*`: an older database has neither hosts_json nor hide_values.
  for (const c of all('SELECT * FROM connectors ORDER BY id')) {
    const fields = JSON.parse(c.fields_json ?? '[]')
    const at = fields.flatMap((f) => localHosts(f.value ?? ''))
    if (at.length) { notes.push(`connector ${c.id}: ${at[0]} is not a public address, so out of reach. Give it one`); continue }
    const service = knownService(c.id)
    const own = fields.some((f) => URL.canParse(f.value) && new URL(f.value).protocol === 'https:' && !new URL(f.value).port)
    // What backend/src/db.ts fills hosts_json from, when it adds that column.
    const guessed = c.hosts_json === undefined && fields.some((f) => f.value && (f.type ?? 'password') !== 'password' && /(URL|HOST)$/.test(f.key))
    const secret = fields.some((f) => f.value && f.type !== 'text' && f.type !== 'email')
    if (secret && !c.hide_values && !JSON.parse(c.hosts_json ?? '[]').length && !guessed && !service?.hosts && !service?.mail && !own) {
      unknown.push(c.id)
    }
  }
  if (unknown.length) notes.push(`no host is known for the secret of these connectors: ${unknown.join(', ')}. Unless one is a login or a signing key, the agent does not get it until you add a host in Settings → Connectors`)
  // router/src/owners.ts and server.ts tell them by their shape.
  const [odd] = all(`SELECT (SELECT count(*) FROM webhooks WHERE length(token) != 36) AS hooks, (SELECT count(*) FROM conversations WHERE length(app_token) != 32) AS apps`)
  if (odd?.hooks) notes.push(`${odd.hooks} webhook(s) with a URL of an unusual shape, which stops working: make them again`)
  if (odd?.apps) notes.push(`${odd.apps} app(s) with a link of an unusual shape, which stops working: revoke it, for a new one`)
  const prompts = [
    ...all('SELECT name, prompt AS text FROM crons').map((r) => [`routine "${r.name}"`, r.text]),
    ...all('SELECT name, prompt AS text FROM webhooks').map((r) => [`webhook "${r.name}"`, r.text]),
    ...all('SELECT name, context AS text FROM sections').map((r) => [`topic "${r.name}"`, r.text]),
  ]
  const found = (inText, pattern, inFiles = () => true) => [
    ...prompts.flatMap(([where, text]) => inText(text).map((what) => [where, what])),
    ...grep(pattern).flatMap(([file, match]) => inText(match).filter(inFiles).map((what) => [file, what])),
  ]
  notes.push(...group(found(localHosts, LOCAL_URL, reached), (host, at) => `${host}, not a public address, so out of the agent's reach: named in ${at}`, nameOf))
  notes.push(...group(found(modelKeys, MODEL_KEYS), (name, at) => `$${name}, not given to an account's agent: named in ${at}`))
  const repoDocs = ['conversation_tabs', 'section_docs'].flatMap((t) => all(`SELECT target FROM ${t} WHERE kind = 'doc' AND target LIKE '/jarvis/%' AND target NOT LIKE '/jarvis/agent/%'`))
  if (repoDocs.length) notes.push(`${repoDocs.length} tab(s) showing a file of the Jarvis repository, which an account does not have`)
  return notes
}

function fromFiles() {
  const notes = []
  const left = pick(DATA, (f) => ![...DATA_KEPT, ...DATA_REMADE].includes(f))
  if (left.length) notes.push(`in agent/data, nothing the backend reads, not copied: ${left.map((p) => p.slice(DATA.length + 1)).join(', ')} (${size(bytes(left))})`)
  if (existsSync(join(AGENT, LOGIN))) notes.push(`agent/${LOGIN}, a login of the Claude CLI: not copied. An account's agent holds no model key`)
  const shippedRules = lines(env.SHIPPED_RULES)
  const rules = list(join(AGENT, 'rules')).filter((f) => !shippedRules.includes(f))
  if (rules.length) notes.push(`personal rules, not copied, an account has only the shipped ones: ${rules.join(', ')}. Put them in agent/CLAUDE.local.md first`)
  for (const file of lines(env.EDITED)) notes.push(OTHER ? `${file} was edited there: not copied` : `${file} was edited here: an account has the shipped version`)
  // account.sh puts the shipped skills in place at each start.
  const replaced = pick(join(AGENT, 'skills'), (f) => !SHIPPED_SKILLS.includes(f) && lines(env.ACCOUNT_SKILLS).includes(f))
  if (replaced.length) notes.push(`personal skills with the name of one shipped here, which replaces them: ${replaced.map((p) => basename(p)).join(', ')}. Rename them first`)
  return notes
}

/** Without `modelAccess`, an older install: the account's backend makes it from this file, but never sees .env. */
function fromModel(secrets, config) {
  if (secrets.modelAccess) return Object.keys(secrets.modelAccess).length ? [] : ['no model is connected']
  const set = Object.entries(config.services?.backend?.environment ?? {})
    .filter(([name, value]) => value && (name === 'CLAUDE_CODE_OAUTH_TOKEN' || name.startsWith('ANTHROPIC_'))).map(([name]) => name)
  if (set.length) return [`the model key, or part of its settings, is in that install's environment (${set.join(', ')}): not copied. Enter the key again in Settings afterwards`]
  return secrets.claudeOauthToken || secrets.providerAuthToken ? [] : ['no model is connected']
}

// ── Commands ─────────────────────────────────────────────────────────────────

function readSecrets() {
  let secrets
  try { secrets = JSON.parse(readFileSync(join(DATA, 'secrets.json'), 'utf8')) } catch { die('no readable agent/data/secrets.json: nothing to import') }
  if (!secrets.jwt || !secrets.internal) die('agent/data/secrets.json has no signing keys: that install never started')
  return secrets
}

/** Reads a copy: the original may be running, and reading a database in WAL mode writes next to it. */
function withDatabase(read) {
  if (!existsSync(join(DATA, 'jarvis.db'))) die('no agent/data/jarvis.db: nothing to import')
  const dir = mkdtempSync(join(tmpdir(), 'import-'))
  try {
    for (const f of ['jarvis.db', 'jarvis.db-wal']) if (existsSync(join(DATA, f))) copyFileSync(join(DATA, f), join(dir, f))
    const db = new DatabaseSync(join(dir, 'jarvis.db'))
    try { return read(db) } finally { db.close() }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

function plan() {
  const secrets = readSecrets()
  const config = JSON.parse(readFileSync(0, 'utf8') || '{}')
  withDatabase((db) => {
    const emails = db.prepare('SELECT email FROM users ORDER BY id').all().map((u) => u.email)
    if (!emails.length) die('nobody has signed up on the original install: nothing to import')
    const asked = env.EMAIL?.toLowerCase()
    const email = asked ? emails.find((e) => e.toLowerCase() === asked) : emails[0]
    if (!email) die(`no such user on the original install. It has: ${emails.join(', ')}`)
    if (!asked && emails.length > 1) die(`the original install has several users, and an account has one: choose with --email. They are ${emails.join(', ')}`)

    say(`Moves the original install of ${email}:\n`)
    let total = 0
    for (const [what, paths, to] of MAP) {
      const n = bytes(paths)
      total += n
      say(`  ${what.padEnd(18)} ${(paths.length ? size(n) : 'none').padStart(8)}   → ${to}/`)
    }
    say(`  ${'total'.padEnd(18)} ${size(total).padStart(8)}   (free: ${size(Number(env.FREE_BYTES))})`)
    const count = (table) => { try { return db.prepare(`SELECT count(*) AS n FROM ${table}`).get().n } catch { return 0 } }
    say(`\nWith ${count('conversations')} conversations, ${count('messages')} messages, ${count('crons')} routines, ${count('webhooks')} webhooks, ${count('api_keys')} API keys, ${count('connectors')} connectors.`)

    const notes = [
      ...emails.filter((e) => e !== email).map((e) => `${e} can no longer sign in: an account has one user`),
      ...fromFiles(), ...fromModel(secrets, config), ...fromCompose(config), ...fromDatabase(db),
    ]
    say(notes.length ? '\nWill not follow, or will change:\n' : '\nNothing found that will not follow.')
    for (const note of notes) say(`  - ${note}`)
    say()
    if (total > Number(env.FREE_BYTES)) die('not enough room on the disk of the accounts')
    console.log(email)
  })
}

function copy() {
  for (const [, paths, to] of MAP) {
    const dir = join(TO, to)
    // Refuses one that is there: this never adds to an account that has data.
    mkdirSync(dir, { mode: 0o700 })
    for (let i = 0; i < paths.length; i += 500) execFileSync('cp', ['-a', '--reflink=auto', '--', ...paths.slice(i, i + 500), dir], { stdio: ['ignore', 'ignore', 'inherit'] })
  }
  // Links to the container that ran this profile: Chromium takes it for one in use elsewhere.
  const profile = join(TO, 'browser/.config/chromium')
  for (const f of list(profile)) if (f.startsWith('Singleton')) rmSync(join(profile, f), { force: true })

  // Folds in what was still in the journal: the backend is stopped by a signal.
  const db = new DatabaseSync(join(TO, 'data/jarvis.db'))
  const [{ quick_check: verdict }] = db.prepare('PRAGMA quick_check').all()
  db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
  db.close()
  if (verdict !== 'ok') die(`the copied database is damaged: ${verdict}`)
  if (process.getuid() === 0) execFileSync('chown', ['-Rh', '1000:1000', ...MAP.map(([, , to]) => join(TO, to))])
}

if (process.argv[2] === 'plan') plan()
else if (process.argv[2] === 'copy') copy()
else die('plan or copy')
