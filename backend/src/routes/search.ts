import type { FastifyInstance } from 'fastify'
import { searchDocs, searchMessages } from '../search.js'

/**
 * The person's search box. Chat and thread titles are matched in the browser,
 * which has them all; this adds what it does not have: documents, and what
 * was said.
 */
export async function searchRoutes(app: FastifyInstance) {
  app.get<{ Querystring: { q?: string } }>('/', { onRequest: [app.authenticate] }, async (req, reply) => {
    const q = (req.query.q ?? '').trim()
    if (q.length < 2) return reply.code(400).send({ error: 'q (at least 2 characters) is required' })
    return { docs: searchDocs(q, 5), messages: searchMessages(q, { limit: 8, forAgent: false }) }
  })
}
