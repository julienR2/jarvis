// The sandbox manager: the only service that holds the Docker socket, and so
// the only one that could do anything to the host. It is kept small and narrow
// on purpose — it runs commands inside this project's `sandbox` container, as
// the sandbox's unprivileged user, and nothing else: no create, no mounts, no
// other container, no image.
//
// Reachable only on the `sandbox-control` network, which the engine shares and
// the sandbox does not, so the agent cannot ask it for anything.
//
// One WebSocket per process (the engine's spawnClaudeCodeProcess):
//   engine → manager  first text frame: {"cmd": [...], "env": {...}, "cwd": "..."}
//                     binary frames:    stdin bytes
//                     text {"type":"eof"}                  close stdin
//                     text {"type":"kill","signal":"SIGTERM"}
//   manager → engine  binary frames: 1 byte stream id (1 stdout, 2 stderr) + bytes
//                     text {"type":"exit","code":0,"signal":null}
//                     text {"type":"error","message":"..."}
// Closing the socket kills the process.

import { randomUUID } from 'node:crypto'
import { hostname } from 'node:os'
import { PassThrough } from 'node:stream'
import { createServer } from 'node:http'
import Docker from 'dockerode'
import { WebSocketServer } from 'ws'

const PORT = Number(process.env.PORT || 3020)
const SERVICE = process.env.SANDBOX_SERVICE || 'sandbox'
const USER = process.env.SANDBOX_USER || '1000:1000'
const docker = new Docker({ socketPath: '/var/run/docker.sock' })

// This project's name, from our own container's labels: the sandbox is the
// container of the same compose project whose service is `sandbox`. Never a
// name from the request — other projects' sandboxes are none of our business.
let project = null
async function ownProject() {
  if (project) return project
  const self = await docker.getContainer(hostname()).inspect()
  project = self.Config.Labels['com.docker.compose.project']
  if (!project) throw new Error('not running under compose')
  return project
}

async function sandbox() {
  const filters = { label: [`com.docker.compose.project=${await ownProject()}`, `com.docker.compose.service=${SERVICE}`] }
  const [info] = await docker.listContainers({ all: true, filters })
  if (!info) throw new Error(`no ${SERVICE} container in this project — docker compose up -d ${SERVICE}`)
  const container = docker.getContainer(info.Id)
  if (info.State !== 'running') await container.start()
  return container
}

async function execIn(container, cmd, opts = {}) {
  const exec = await container.exec({ Cmd: cmd, User: USER, AttachStdout: true, AttachStderr: true, ...opts })
  return exec
}

async function signal(container, id, sig) {
  const name = /^SIG[A-Z0-9]+$/.test(sig) ? sig.slice(3) : 'TERM'
  const exec = await execIn(container, ['sh', '-c', `p=$(cat /tmp/.exec/${id} 2>/dev/null) && kill -${name} "$p"`])
  const stream = await exec.start({})
  stream.resume()
}

const server = createServer((req, res) => {
  if (req.url === '/health') {
    sandbox().then(
      () => { res.writeHead(200).end('ok') },
      (err) => { res.writeHead(503).end(String(err.message)) },
    )
    return
  }
  res.writeHead(404).end()
})

const wss = new WebSocketServer({ server, path: '/exec' })

wss.on('connection', (ws) => {
  const id = randomUUID()
  let container = null
  let started = false
  let exited = false
  let stream = null
  // Frames that arrive while the exec is still being set up (the SDK writes
  // its first message at once), replayed in order once it is.
  const early = []

  const send = (obj) => { if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(obj)) }
  const fail = (err) => {
    send({ type: 'error', message: String(err?.message ?? err) })
    ws.close()
  }

  const control = (msg) => {
    if (msg.type === 'eof') stream.end()
    else if (msg.type === 'kill') signal(container, id, String(msg.signal || 'SIGTERM')).catch(() => {})
  }

  ws.on('message', async (data, isBinary) => {
    if (started && !stream) {
      early.push([data, isBinary])
      return
    }
    if (isBinary) {
      stream?.write(data)
      return
    }
    let msg
    try { msg = JSON.parse(data.toString()) } catch { return fail('bad frame') }

    if (!started) {
      started = true
      try {
        if (!Array.isArray(msg.cmd) || !msg.cmd.length || !msg.cmd.every((a) => typeof a === 'string')) throw new Error('cmd must be a list of strings')
        const env = Object.entries(msg.env ?? {})
          .filter(([, v]) => typeof v === 'string')
          .map(([k, v]) => `${k}=${v}`)
        container = await sandbox()
        // Record the pid so kill() can reach the process: `docker exec` has no
        // signal of its own.
        const cmd = ['sh', '-c', `echo $$ > /tmp/.exec/${id}; exec "$@"`, 'sh', ...msg.cmd]
        const exec = await execIn(container, cmd, { AttachStdin: true, Env: env, WorkingDir: msg.cwd || undefined })
        stream = await exec.start({ hijack: true, stdin: true })
        const out = new PassThrough()
        const err = new PassThrough()
        out.on('data', (b) => ws.readyState === ws.OPEN && ws.send(Buffer.concat([Buffer.from([1]), b])))
        err.on('data', (b) => ws.readyState === ws.OPEN && ws.send(Buffer.concat([Buffer.from([2]), b])))
        docker.modem.demuxStream(stream, out, err)
        stream.on('end', async () => {
          exited = true
          // Flush what the demuxer still holds before saying it's over: the
          // CLI's last line is its result, and it must not trail the exit.
          const drained = (s) => new Promise((r) => (s.readableEnded ? r() : s.once('end', r)))
          out.end()
          err.end()
          await Promise.all([drained(out), drained(err)])
          let code = null
          try { code = (await exec.inspect()).ExitCode } catch { /* gone */ }
          send({ type: 'exit', code, signal: null })
          ws.close()
        })
        stream.on('error', fail)
        for (const [d, bin] of early.splice(0)) {
          if (bin) stream.write(d)
          else { try { control(JSON.parse(d.toString())) } catch { /* ignore */ } }
        }
      } catch (e) {
        fail(e)
      }
      return
    }

    if (stream) control(msg)
  })

  ws.on('close', () => {
    if (!container || exited) return
    // The engine went away (or dropped the process): don't leave it running.
    signal(container, id, 'SIGTERM').catch(() => {})
    setTimeout(() => { if (!exited) signal(container, id, 'SIGKILL').catch(() => {}) }, 3000).unref()
  })
})

server.listen(PORT, '0.0.0.0', () => console.log(`[sandbox-manager] :${PORT}`))
