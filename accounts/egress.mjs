// The only way out of an account's containers: an HTTP proxy (CONNECT, and plain
// http) that reaches public addresses and nothing else. The networks those
// containers are on have no route anywhere (accounts/compose.yml), so ignoring
// the proxy gets a program nowhere; this file decides what going through it gets.
//
// The name is resolved here, once, and the connection made to the address that
// was checked: a name that points to a private address, or changes its answer
// between a check and a connection, is refused like the address itself. A
// redirect is a new request from the client, so it is checked too.
//
// Two ports. 3128 passes everything on as it is: the backend, the model gateway,
// the browser container, ssh. 3130, the engine's, also puts the connectors' real
// secrets on requests to the hosts they are bound to (swap.mjs). Both open their
// connections with dial() below, and nothing else here opens one.
import dns from 'node:dns/promises'
import { once } from 'node:events'
import http from 'node:http'
import net from 'node:net'

const PORT = Number(process.env.PORT ?? 3128)
const SWAP_PORT = Number(process.env.SWAP_PORT ?? 3130)
const CONNECT_TIMEOUT = 15_000

// Everything IANA lists as not globally reachable, plus multicast and 6to4 relays.
const blocked = new net.BlockList()
for (const range of [
  '0.0.0.0/8', '10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8', '169.254.0.0/16', '172.16.0.0/12',
  '192.0.0.0/24', '192.0.2.0/24', '192.88.99.0/24', '192.168.0.0/16', '198.18.0.0/15',
  '198.51.100.0/24', '203.0.113.0/24', '224.0.0.0/4', '240.0.0.0/4',
]) {
  const [address, prefix] = range.split('/')
  blocked.addSubnet(address, Number(prefix))
}

class Refused extends Error {
  status = 403
  reason = 'Not a public address'
}

/**
 * The public IPv4 address to connect to for `host`.
 *
 * IPv4 only, on purpose: machines on a home network usually have public IPv6
 * addresses, so no list of ranges would tell them from the internet.
 */
async function publicAddress(host) {
  // The system's resolver, which also normalises 127.1, 0x7f.1 or 2130706433.
  // An IPv6 literal comes back as it is, whatever the family asked for.
  const found = await dns.lookup(host, { family: 4, all: true })
  const ok = found.find(({ address }) => net.isIPv4(address) && !blocked.check(address))
  if (!ok) throw new Refused(`${host} is not a public IPv4 address`)
  return ok.address
}

/** A connection to host:port, at the address that was checked. */
async function dial(host, port) {
  const socket = net.connect({ host: await publicAddress(host), port })
  socket.setTimeout(CONNECT_TIMEOUT, () => socket.destroy(new Error('connection timed out')))
  await once(socket, 'connect')
  // No idle limit from here on: a model can think, and a stream wait, for long.
  socket.setTimeout(0)
  socket.setKeepAlive(true, 60_000)
  return socket
}

/** Relays bytes between a client and what it asked for. */
function join(client, upstream) {
  client.pipe(upstream).pipe(client)
  client.on('error', () => client.destroy())
  client.on('close', () => upstream.destroy())
  upstream.on('error', () => client.destroy())
}

const refusal = (err) => [err.status ?? 502, err.reason ?? 'Unreachable']

/** `swap`: see swap.mjs. Without it, nothing is read or changed. */
function proxy(swap) {
  const server = http.createServer(async (req, res) => {
    const fail = (err) => {
      if (res.headersSent) return res.destroy()
      res.writeHead(...refusal(err), { 'content-type': 'text/plain', connection: 'close' })
      res.end(`egress: ${err.message}\n`)
    }
    let url
    try {
      url = new URL(req.url)
      if (url.protocol !== 'http:') throw new Error()
    } catch {
      res.writeHead(400).end('egress: this is a proxy\n')
      return
    }
    try {
      swap?.checkPlain(req)
      const socket = await dial(url.hostname.replace(/^\[|\]$/g, ''), url.port || 80)
      if (res.destroyed) return socket.destroy()
      const upstream = http.request({
        createConnection: () => socket,
        method: req.method,
        path: url.pathname + url.search,
        headers: { ...endToEnd(req.headers), host: url.host },
      })
      upstream.on('response', (answer) => {
        answer.on('error', () => res.destroy())
        // Throws on a header Node reads but will not write.
        try { res.writeHead(answer.statusCode, answer.statusMessage, endToEnd(answer.headers)) } catch (err) { return fail(err) }
        answer.pipe(res)
      })
      upstream.on('error', fail)
      res.on('close', () => upstream.destroy())
      req.pipe(upstream)
    } catch (err) {
      fail(err)
    }
  })

  server.on('connect', async (req, client, head) => {
    client.on('error', () => client.destroy())
    try {
      // host:port, or [v6]:port.
      const [, host, port] = /^\[?([^\]]+?)\]?:(\d{1,5})$/.exec(req.url) ?? []
      if (!host || Number(port) < 1 || Number(port) > 65535) throw new Error('bad target')
      const established = () => client.write('HTTP/1.1 200 Connection established\r\n\r\n')
      if (swap?.takes(host, port)) {
        // Refused here as in a tunnel. Each request then goes through dial() again.
        await publicAddress(host)
        const accept = await swap.server(host)
        if (client.destroyed) return
        established()
        if (head.length) client.unshift(head)
        return accept(client)
      }
      const upstream = await dial(host, Number(port))
      if (client.destroyed) return upstream.destroy()
      client.setKeepAlive(true, 60_000)
      established()
      upstream.write(head)
      join(client, upstream)
    } catch (err) {
      client.end(`HTTP/1.1 ${refusal(err).join(' ')}\r\nConnection: close\r\n\r\n`)
    }
  })

  server.on('clientError', (_err, socket) => socket.destroy())
  // A long upload is not a stuck one.
  server.requestTimeout = 0
  return server
}

/** Headers minus those that only concern one connection. */
function endToEnd(headers) {
  const kept = { ...headers }
  for (const name of (headers.connection ?? '').split(',')) delete kept[name.trim().toLowerCase()]
  for (const name of ['connection', 'keep-alive', 'proxy-connection', 'proxy-authorization', 'upgrade']) delete kept[name]
  return kept
}

const listen = (server, port, name) =>
  server.listen(port, () => console.log(`egress: ${name} on ${server.address().port}`))

// Only when asked: this file is mounted from the checkout, and a container made
// before swap.mjs existed starts with the new one the next time it restarts.
if (process.env.SWAP_SECRETS) {
  const { createSwap } = await import('./swap.mjs')
  listen(proxy(createSwap({ dial, join })), SWAP_PORT, 'swapping')
}
listen(proxy(null), PORT, 'listening')
process.on('SIGTERM', () => process.exit(0))
