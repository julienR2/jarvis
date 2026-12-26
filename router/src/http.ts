import type http from 'node:http'

const MAX_BODY = 16 * 1024
export const JWT_SHAPE = /^[\w-]+\.[\w-]+\.[\w-]+$/

export function send(res: http.ServerResponse, status: number, body: unknown, headers: http.OutgoingHttpHeaders = {}): void {
  res.writeHead(status, { 'content-type': 'application/json', ...headers }).end(JSON.stringify(body))
}

export const notFound = (res: http.ServerResponse) => send(res, 404, { error: 'Not found' })

/** The whole body, or undefined (and a 413 already sent) if it is over the limit. */
export function readBody(req: http.IncomingMessage, res: http.ServerResponse, max = MAX_BODY): Promise<Buffer | undefined> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    req.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size <= max) return void chunks.push(chunk)
      // Stop reading and close: the rest of the body is not worth receiving.
      req.removeAllListeners('data').pause()
      send(res, 413, { error: 'Request too large' }, { connection: 'close' })
      resolve(undefined)
    })
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

export function parseJson(body: Buffer): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(body.toString('utf8'))
    return value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

/** What a JWT says its email is. Its signature is NOT checked. */
export function claimedEmail(jwt: string): string | undefined {
  const { email } = parseJson(Buffer.from(jwt.split('.')[1], 'base64url'))
  return typeof email === 'string' ? email : undefined
}

export const bearerOf = (req: http.IncomingMessage) =>
  req.headers.authorization?.startsWith('Bearer ') ? req.headers.authorization.slice(7) : undefined

/** How the browser reached the proxy in front of us. */
export const protoOf = (req: http.IncomingMessage) =>
  String(req.headers['x-forwarded-proto'] ?? '').split(',')[0].trim() === 'https' ? 'https' : 'http'
