import type { FastifyInstance } from 'fastify'
import { getDb } from '../db.js'
import {
  disableDossier, enableDossier, getDossier, listChanges, MAX_MEMORY_CHARS, MAX_PURPOSE_CHARS, memoryPath,
  readMemory, treeOf, undoChange, writeMemoryByPerson, type DossierRow,
} from '../dossiers.js'
import { emitTabs } from '../tabs.js'
import { markCardUndone, tidyDossier } from '../dossier-tidy.js'
import { isPrivateConversation } from '../private.js'

/**
 * The owner's side of a dossier (see dossiers.ts). Registered under
 * /api/conversations. A dossier is a top-level chat's: its threads work for
 * it, they are not dossiers of their own.
 */
export async function dossierRoutes(app: FastifyInstance) {
  const auth = { onRequest: [app.authenticate] }
  const convOf = (id: string) =>
    getDb().prepare('SELECT id, parent_id FROM conversations WHERE id = ?').get(id) as { id: string; parent_id: string | null } | undefined

  const view = (d: DossierRow) => ({
    id: d.conversation_id,
    purpose: d.purpose,
    path: memoryPath(d.conversation_id),
    memory: readMemory(d.conversation_id),
    created_at: d.created_at,
  })
  // The memory tab comes and goes with the dossier, in its chat and every thread under it.
  const retab = (id: string) => { for (const c of treeOf(id)) emitTabs(c) }

  app.get<{ Params: { id: string } }>('/:id/dossier', auth, async (req, reply) => {
    const d = getDossier(req.params.id)
    if (!d) return reply.code(404).send({ error: 'Not a dossier' })
    const changes = listChanges(d.conversation_id).map((c) => ({
      id: c.id, source: c.source, conversation_id: c.conversation_id, before: c.before, after: c.after,
      undone_at: c.undone_at, created_at: c.created_at,
    }))
    return { dossier: view(getDossier(d.conversation_id)!), changes }
  })

  // Turn on, or change the purpose.
  app.put<{ Params: { id: string } }>('/:id/dossier', auth, async (req, reply) => {
    const conv = convOf(req.params.id)
    if (!conv) return reply.code(404).send({ error: 'Not found' })
    if (conv.parent_id) return reply.code(400).send({ error: 'A thread works for the dossier of its chat: make the chat a dossier' })
    if (isPrivateConversation(conv.id)) {
      return reply.code(400).send({ error: 'A private conversation cannot be a dossier: its memory would be a file the agent reads' })
    }
    const { purpose } = (req.body ?? {}) as { purpose?: string }
    if (purpose !== undefined && typeof purpose !== 'string') return reply.code(400).send({ error: 'purpose must be a string' })
    if ((purpose ?? '').length > MAX_PURPOSE_CHARS) return reply.code(400).send({ error: `purpose is limited to ${MAX_PURPOSE_CHARS} characters` })
    const was = !!getDossier(conv.id)
    const d = enableDossier(conv.id, purpose ?? getDossier(conv.id)?.purpose ?? '')
    if (!was) retab(conv.id)
    return { dossier: view(d) }
  })

  // Back to a plain chat; the memory file stays on disk.
  app.delete<{ Params: { id: string } }>('/:id/dossier', auth, async (req, reply) => {
    const tree = getDossier(req.params.id) ? treeOf(req.params.id) : []
    if (!disableDossier(req.params.id)) return reply.code(404).send({ error: 'Not a dossier' })
    for (const c of tree) emitTabs(c)
    return { ok: true }
  })

  app.put<{ Params: { id: string } }>('/:id/dossier/memory', auth, async (req, reply) => {
    if (!getDossier(req.params.id)) return reply.code(404).send({ error: 'Not a dossier' })
    const { memory } = (req.body ?? {}) as { memory?: string }
    if (typeof memory !== 'string') return reply.code(400).send({ error: 'memory must be a string' })
    if (memory.length > MAX_MEMORY_CHARS) return reply.code(400).send({ error: `memory is limited to ${MAX_MEMORY_CHARS} characters` })
    writeMemoryByPerson(req.params.id, memory)
    return { dossier: view(getDossier(req.params.id)!) }
  })

  // "Tidy now": the nightly tidy-up, on demand. Waits for it (a minute or so);
  // its card lands in the chat either way.
  app.post<{ Params: { id: string } }>('/:id/dossier/tidy', auth, async (req, reply) => {
    if (!getDossier(req.params.id)) return reply.code(404).send({ error: 'Not a dossier' })
    const result = await tidyDossier(req.params.id, { force: true })
    return result
  })

  app.post<{ Params: { id: string; changeId: string } }>('/:id/dossier/changes/:changeId/undo', auth, async (req, reply) => {
    if (!getDossier(req.params.id)) return reply.code(404).send({ error: 'Not a dossier' })
    const result = undoChange(req.params.id, req.params.changeId)
    if ('error' in result) return reply.code(result.error === 'Not found' ? 404 : 409).send(result)
    markCardUndone(req.params.id, req.params.changeId)
    return { dossier: view(getDossier(req.params.id)!) }
  })
}
