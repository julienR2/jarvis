// The connector routes, the agent's and the proxy, in an app of their own.
import Fastify from 'fastify'
import jwt from '@fastify/jwt'
import { config } from '../config.js'
import { initDb } from '../db.js'
import { authenticate } from '../request-auth.js'
import { connectorRoutes } from '../routes/connectors.js'
import { internalRoutes } from '../routes/internal.js'

export const agent = { 'x-internal-secret': config.internalSecret }

export async function connectorApp() {
  initDb()
  const app = Fastify()
  await app.register(jwt, { secret: config.jwtSecret })
  app.decorate('authenticate', async (req: any, reply: any) => {
    if (req.headers.authorization !== 'Bearer test-person') return authenticate(req, reply)
  })
  await app.register(internalRoutes, { prefix: '/internal' })
  await app.register(connectorRoutes, { prefix: '/api/connectors' })
  return app
}
