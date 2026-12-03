import { timingSafeEqual } from 'crypto'
import { config } from './config.js'

// Constant-time string comparison for shared secrets and setup codes.
export function secureEquals(a: string, b: string): boolean {
  const ab = Buffer.from(a)
  const bb = Buffer.from(b)
  if (ab.length !== bb.length) {
    // Still burn a comparison so timing doesn't reveal the length match.
    timingSafeEqual(ab, ab)
    return false
  }
  return timingSafeEqual(ab, bb)
}

/**
 * Whether a request may use the internal API: it carries the internal secret
 * (the engine, or an agent still running in the engine) or the agent token (an
 * agent in its sandbox, which sends it in the same header).
 */
export function hasInternalSecret(req: { headers: Record<string, unknown> }): boolean {
  return hasEngineSecret(req) || hasAgentToken(req)
}

/**
 * The internal secret itself, not the agent token. For what the agent must not
 * do even though it can call /internal: restart the backend, say.
 */
export function hasEngineSecret(req: { headers: Record<string, unknown> }): boolean {
  const auth = req.headers['x-internal-secret']
  return typeof auth === 'string' && secureEquals(auth, config.internalSecret)
}

export function hasAgentToken(req: { headers: Record<string, unknown> }): boolean {
  const auth = req.headers['x-internal-secret']
  return typeof auth === 'string' && !!config.agentToken && secureEquals(auth, config.agentToken)
}
