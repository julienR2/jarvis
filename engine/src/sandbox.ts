// Running the agent in its sandbox.
//
// When SANDBOX_MANAGER_URL is set, the Claude CLI no longer runs in this
// container: the SDK's spawnClaudeCodeProcess hands it to the sandbox manager,
// which execs it in the `sandbox` container (see sandbox/Dockerfile and
// sandbox-manager/index.mjs). The SDK still talks to it over stdin/stdout, so
// sessions, prompts, the in-process MCP servers and interrupts work as before.
//
// What changes is what the agent can reach. Its environment is built here from
// an allowlist rather than inherited from the engine's, and it holds no
// credential worth stealing: the LLM goes through the gateway below, which adds
// the real key on the way out, and the backend's /internal API takes a scoped
// agent token rather than the internal secret.

import { randomBytes } from 'crypto'
import { EventEmitter } from 'events'
import { createServer, type IncomingMessage, type ServerResponse } from 'http'
import { PassThrough, Readable, Writable } from 'stream'
import type { SpawnOptions, SpawnedProcess } from '@anthropic-ai/claude-agent-sdk'
import { agentToken, claudeOauthToken, providerConfig, secureEquals } from './shared.js'

export const SANDBOX_MANAGER_URL = process.env.SANDBOX_MANAGER_URL || ''
export const sandboxed = (): boolean => !!SANDBOX_MANAGER_URL

// Where the sandbox reaches this engine's gateway: the engine's service name on
// the network they share.
const GATEWAY_PORT = Number(process.env.GATEWAY_PORT || 3011)
const GATEWAY_URL = process.env.SANDBOX_GATEWAY_URL || `http://engine:${GATEWAY_PORT}`

// The sandbox's credential for the gateway. Per engine boot: the processes
// that hold it die with the engine anyway, and nothing persists it.
const GATEWAY_TOKEN = randomBytes(32).toString('hex')

// ── The agent's environment ──────────────────────────────────────────────────

// Taken from the engine's own environment: configuration, never credentials.
const PASSED_THROUGH = ['TZ', 'CLAUDE_CONFIG_DIR', 'WORKSPACE_DIR', 'BACKEND_URL', 'CLAUDE_TELEMETRY', 'LANG']

// Each Claude Code role pinned to a gateway's alias (see shared.ts).
const GATEWAY_ROLE_MODELS: Record<string, string> = {
  ANTHROPIC_DEFAULT_FABLE_MODEL: '~anthropic/claude-fable-latest',
  ANTHROPIC_DEFAULT_OPUS_MODEL: '~anthropic/claude-opus-latest',
  ANTHROPIC_DEFAULT_SONNET_MODEL: '~anthropic/claude-sonnet-latest',
  ANTHROPIC_DEFAULT_HAIKU_MODEL: '~anthropic/claude-haiku-latest',
}

/**
 * The environment of a sandboxed CLI. Both routes point the CLI at the
 * gateway with the gateway token; which upstream (and which real credential)
 * is decided by the path, /anthropic or /gateway.
 */
export function sandboxEnv(gateway: boolean): Record<string, string> {
  const env: Record<string, string> = {}
  for (const k of PASSED_THROUGH) if (process.env[k]) env[k] = process.env[k]!
  const token = agentToken()
  if (token) {
    // JARVIS_TOKEN is the name to use. INTERNAL_SECRET carries the same scoped
    // token so the skills written against it keep working; it is no longer
    // the backend's internal secret.
    env.JARVIS_TOKEN = token
    env.INTERNAL_SECRET = token
  }
  // Images, speech and other non-chat calls to the gateway's API go through
  // the same proxy: base URL + token, never the key.
  env.JARVIS_GATEWAY_URL = `${GATEWAY_URL}/gateway`
  env.JARVIS_GATEWAY_TOKEN = GATEWAY_TOKEN
  if (gateway) {
    Object.assign(env, GATEWAY_ROLE_MODELS, {
      ANTHROPIC_BASE_URL: `${GATEWAY_URL}/gateway`,
      ANTHROPIC_AUTH_TOKEN: GATEWAY_TOKEN,
    })
  } else {
    Object.assign(env, {
      ANTHROPIC_BASE_URL: `${GATEWAY_URL}/anthropic`,
      ANTHROPIC_AUTH_TOKEN: GATEWAY_TOKEN,
      // A base URL turns tool search off (the CLI can't tell it is still
      // Anthropic behind it), which inlines every MCP tool schema on every
      // turn — about 30k tokens. It is Anthropic, so turn it back on.
      ENABLE_TOOL_SEARCH: 'true',
    })
  }
  return env
}

// ── The remote process ───────────────────────────────────────────────────────

// Set by the SDK or the engine's own process, meaningless (or misleading) in
// the sandbox, which has its own.
const DROPPED = new Set(['PATH', 'HOME', 'PWD', 'OLDPWD', 'HOSTNAME', 'SHLVL', 'USER', '_'])

class RemoteProcess extends EventEmitter {
  readonly stdin: Writable
  readonly stdout = new PassThrough()
  killed = false
  exitCode: number | null = null
  signalCode: NodeJS.Signals | null = null
  private done = false
  private opened = false
  private pending: (string | Buffer)[] = []
  private ws: WebSocket

  constructor(opts: SpawnOptions, onStderr: (text: string) => void) {
    super()
    const env = Object.fromEntries(
      Object.entries(opts.env).filter(([k, v]) => v !== undefined && !DROPPED.has(k)),
    )
    this.ws = new WebSocket(`${SANDBOX_MANAGER_URL.replace(/^http/, 'ws')}/exec`)
    this.ws.binaryType = 'arraybuffer'
    this.ws.onopen = () => {
      this.opened = true
      this.ws.send(JSON.stringify({ cmd: [opts.command, ...opts.args], env, cwd: opts.cwd }))
      for (const frame of this.pending) this.ws.send(frame)
      this.pending = []
    }
    this.ws.onmessage = (ev) => {
      if (typeof ev.data === 'string') {
        let msg: any
        try {
          msg = JSON.parse(ev.data)
        } catch {
          return
        }
        if (msg.type === 'exit') this.finish(msg.code ?? null, msg.signal ?? null)
        else if (msg.type === 'error') {
          onStderr(`[sandbox] ${msg.message}\n`)
          if (this.listenerCount('error')) this.emit('error', new Error(`sandbox: ${msg.message}`))
        }
        return
      }
      const buf = Buffer.from(ev.data as ArrayBuffer)
      if (buf[0] === 1) this.stdout.write(buf.subarray(1))
      else onStderr(buf.subarray(1).toString('utf8'))
    }
    this.ws.onerror = () => {
      // A close follows; that is where the exit is reported.
    }
    this.ws.onclose = () => this.finish(this.killed ? null : 1, this.killed ? 'SIGTERM' : null)
    this.stdin = new Writable({
      write: (chunk, _enc, cb) => {
        this.frame(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
        cb()
      },
      final: (cb) => {
        this.frame(JSON.stringify({ type: 'eof' }))
        cb()
      },
    })
    opts.signal?.addEventListener('abort', () => this.kill('SIGTERM'), { once: true })
  }

  private frame(data: string | Buffer): void {
    if (this.done) return
    if (this.opened && this.ws.readyState === WebSocket.OPEN) this.ws.send(data)
    else this.pending.push(data)
  }

  kill(signal: NodeJS.Signals): boolean {
    if (this.done) return false
    this.killed = true
    this.frame(JSON.stringify({ type: 'kill', signal }))
    // Closing the socket makes the manager kill it too, harder if need be.
    if (signal === 'SIGKILL') this.ws.close()
    return true
  }

  private finish(code: number | null, signal: NodeJS.Signals | null): void {
    if (this.done) return
    this.done = true
    this.exitCode = code
    this.signalCode = signal
    this.stdout.end()
    this.emit('exit', code, signal)
    if (this.ws.readyState === WebSocket.OPEN) this.ws.close()
  }
}

export function spawnInSandbox(opts: SpawnOptions, onStderr: (text: string) => void): SpawnedProcess {
  return new RemoteProcess(opts, onStderr) as unknown as SpawnedProcess
}

// ── The gateway ──────────────────────────────────────────────────────────────

// Hop-by-hop, or describing a body we re-encode, or credentials we replace.
const STRIPPED_REQUEST = new Set(['host', 'connection', 'content-length', 'authorization', 'x-api-key', 'accept-encoding', 'keep-alive', 'transfer-encoding'])
const STRIPPED_RESPONSE = new Set(['content-encoding', 'content-length', 'transfer-encoding', 'connection', 'keep-alive'])

function bearer(req: IncomingMessage): string {
  const auth = req.headers['authorization']
  if (typeof auth === 'string' && auth.startsWith('Bearer ')) return auth.slice(7)
  const key = req.headers['x-api-key']
  return typeof key === 'string' ? key : ''
}

/** The upstream URL and the credential headers for a request path, or an error to send. */
function route(path: string): { url: string; headers: Record<string, string> } | { status: number; error: string } {
  const m = /^\/(anthropic|gateway)(\/.*)$/.exec(path)
  if (!m) return { status: 404, error: 'unknown route' }
  const [, which, rest] = m
  if (which === 'anthropic') {
    const oauth = claudeOauthToken()
    if (!oauth) return { status: 503, error: 'no Claude credential is configured (Settings › Connection)' }
    return { url: `https://api.anthropic.com${rest}`, headers: { authorization: `Bearer ${oauth}` } }
  }
  const { baseUrl, authToken } = providerConfig()
  if (!baseUrl || !authToken) return { status: 503, error: 'no gateway is configured (Settings › Connection)' }
  return { url: `${baseUrl.replace(/\/+$/, '')}${rest}`, headers: { authorization: `Bearer ${authToken}` } }
}

async function proxy(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (!secureEquals(bearer(req), GATEWAY_TOKEN)) {
    res.writeHead(401, { 'content-type': 'application/json' }).end('{"error":"unauthorized"}')
    return
  }
  const target = route(req.url ?? '/')
  if ('error' in target) {
    res.writeHead(target.status, { 'content-type': 'application/json' }).end(JSON.stringify({ error: target.error }))
    return
  }
  const headers: Record<string, string> = {}
  for (const [k, v] of Object.entries(req.headers)) {
    if (!STRIPPED_REQUEST.has(k) && typeof v === 'string') headers[k] = v
  }
  Object.assign(headers, target.headers)
  if (target.url.startsWith('https://api.anthropic.com')) {
    // An OAuth token is only accepted with this beta on.
    const betas = (headers['anthropic-beta'] ?? '').split(',').map((b) => b.trim()).filter(Boolean)
    if (!betas.includes('oauth-2025-04-20')) betas.push('oauth-2025-04-20')
    headers['anthropic-beta'] = betas.join(',')
  }
  const chunks: Buffer[] = []
  for await (const c of req) chunks.push(c as Buffer)
  const body = chunks.length ? Buffer.concat(chunks) : undefined

  const controller = new AbortController()
  res.on('close', () => controller.abort())
  let upstream: Response
  try {
    upstream = await fetch(target.url, {
      method: req.method,
      headers,
      body: req.method === 'GET' || req.method === 'HEAD' ? undefined : body,
      signal: controller.signal,
    })
  } catch (err: any) {
    if (!res.headersSent) res.writeHead(502, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ error: `upstream: ${err?.message ?? err}` }))
    return
  }
  const out: Record<string, string> = {}
  upstream.headers.forEach((v, k) => {
    if (!STRIPPED_RESPONSE.has(k)) out[k] = v
  })
  res.writeHead(upstream.status, out)
  if (!upstream.body) {
    res.end()
    return
  }
  Readable.fromWeb(upstream.body as any)
    .on('error', () => res.destroy())
    .pipe(res)
}

/** Listen for the sandbox's LLM traffic. Only when sandboxed: nothing else needs it. */
export function startGateway(): void {
  if (!sandboxed()) return
  createServer((req, res) => {
    proxy(req, res).catch((err) => {
      console.error('[gateway]', err)
      if (!res.headersSent) res.writeHead(500)
      res.end()
    })
  }).listen(GATEWAY_PORT, '0.0.0.0', () => console.log(`[gateway] :${GATEWAY_PORT}`))
}
