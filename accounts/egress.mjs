// The only way out of an account's containers: an HTTP proxy (CONNECT, and plain
// http) that reaches public addresses and nothing else. The networks those
// containers are on have no route anywhere (accounts/compose.yml), so ignoring
// the proxy gets a program nowhere; this file decides what going through it gets.
//
// The name is resolved here, once, and the connection made to the address that
// was checked: a name that points to a private address, or changes its answer
// between a check and a connection, is refused like the address itself. A
// redirect is a new request from the client, so it is checked too.
import dns from 'node:dns/promises'
import http from 'node:http'
import net from 'node:net'

const PORT = 3128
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

class Refused extends Error {}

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

const status = (err) => (err instanceof Refused ? 403 : 502)
const reason = (err) => (err instanceof Refused ? 'Not a public address' : 'Unreachable')

const server = http.createServer(async (req, res) => {
  const fail = (err) => {
    if (res.headersSent) return res.destroy()
    res.writeHead(status(err), reason(err), { 'content-type': 'text/plain', connection: 'close' })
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
    const host = await publicAddress(url.hostname.replace(/^\[|\]$/g, ''))
    if (res.destroyed) return
    const upstream = http.request({
      host,
      port: url.port || 80,
      method: req.method,
      path: url.pathname + url.search,
      headers: { ...endToEnd(req.headers), host: url.host },
      agent: false,
    })
    const timer = setTimeout(() => upstream.destroy(new Error('connection timed out')), CONNECT_TIMEOUT)
    upstream.on('socket', (s) => s.once('connect', () => clearTimeout(timer)))
    upstream.on('response', (answer) => {
      answer.on('error', () => res.destroy())
      // Throws on a header Node reads but will not write.
      try { res.writeHead(answer.statusCode, answer.statusMessage, endToEnd(answer.headers)) } catch (err) { return fail(err) }
      answer.pipe(res)
    })
    upstream.on('error', fail)
    upstream.on('close', () => clearTimeout(timer))
    res.on('close', () => upstream.destroy())
    req.pipe(upstream)
  } catch (err) {
    fail(err)
  }
})

/** Headers minus those that only concern one connection. */
function endToEnd(headers) {
  const kept = { ...headers }
  for (const name of (headers.connection ?? '').split(',')) delete kept[name.trim().toLowerCase()]
  for (const name of ['connection', 'keep-alive', 'proxy-connection', 'proxy-authorization', 'upgrade']) delete kept[name]
  return kept
}

server.on('connect', async (req, client, head) => {
  client.on('error', () => client.destroy())
  const fail = (err) => client.end(`HTTP/1.1 ${status(err)} ${reason(err)}\r\nConnection: close\r\n\r\n`)
  // host:port, or [v6]:port.
  const [, host, port] = /^\[?([^\]]+?)\]?:(\d{1,5})$/.exec(req.url) ?? []
  if (!host || Number(port) < 1 || Number(port) > 65535) return fail(new Error('bad target'))
  try {
    const address = await publicAddress(host)
    if (client.destroyed) return
    const upstream = net.connect({ host: address, port: Number(port) })
    let open = false
    upstream.setTimeout(CONNECT_TIMEOUT, () => upstream.destroy(new Error('connection timed out')))
    upstream.on('connect', () => {
      open = true
      // No idle limit from here on: a model can think, and a stream wait, for long.
      upstream.setTimeout(0)
      upstream.setKeepAlive(true, 60_000)
      client.setKeepAlive(true, 60_000)
      client.write('HTTP/1.1 200 Connection established\r\n\r\n')
      upstream.write(head)
      client.pipe(upstream).pipe(client)
    })
    upstream.on('error', (err) => (open ? client.destroy() : fail(err)))
    client.on('close', () => upstream.destroy())
  } catch (err) {
    fail(err)
  }
})

server.on('clientError', (_err, socket) => socket.destroy())
// A long upload is not a stuck one.
server.requestTimeout = 0
server.listen(PORT, () => console.log(`egress: listening on ${PORT}`))
process.on('SIGTERM', () => process.exit(0))
