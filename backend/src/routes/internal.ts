/**
 * Internal routes — called by the agent via curl skill.
 * Protected by a shared secret (INTERNAL_SECRET env var), NOT by JWT.
 */
import type { FastifyInstance } from 'fastify'
import cron from 'node-cron'
import { readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import { getDb, uuid, normalizeEffort } from '../db.js'
import { processMessage, type Attachment } from './conversations.js'
import { getProposal, proposeHosts } from '../connector-proposals.js'
import { swapState } from '../connector-swap.js'
import { agentUpdateConnector, getAllConnectors, getConnector, holdsSecret, isSecretField, SECRETS_SWAP, type AgentConnectorInput, type ConnectorField } from '../connectors.js'
import { listOneConnections, oneActive } from '../one.js'
import { archiveAppDir } from '../app-archive.js'
import { schedule, rescheduleAll, fireCron } from '../crons.js'
import { fireWebhook, fireWebhookSync } from '../webhooks.js'
import { getSection, setSectionContext, topicConversations, MAX_CONTEXT_CHARS } from '../topics.js'
import { emitConversationEvent, emitGlobalEvent } from '../sse.js'
import { pushForConversation } from '../push.js'
import { config } from '../config.js'
import { transcribeFile } from '../stt.js'
import { hasInternalSecret } from '../security.js'
import { AGENT_SANDBOX, maskedVars } from '../agent-sandbox.js'
import type { CronRow, WebhookRow, ConvRow } from '../types.js'
import { afterRoutineWrite, chatOf, checkRoutineRefs, routineOfThread, setParent } from '../threads.js'
import { addTopicDoc, closeTab, emitTabs, getTab, listTabs, listTopicDocs, openTab, removeTopicDoc } from '../tabs.js'
import { isPrivateConversation, privateSql } from '../private.js'
import { dossierOf, enableDossier, getDossier, memoryPath, treeOf } from '../dossiers.js'
import { setAppBadge } from '../app-badge.js'
import { appChatOf, registerApp } from '../app-chat.js'
import { handleNotifyCall } from '../notify.js'
import { query as queryLaunches } from '../launches.js'
import { LAUNCHER_DIR } from './launcher.js'

export function checkSecret(req: any, reply: any): boolean {
  if (!hasInternalSecret(req)) {
    reply.code(403).send({ error: 'Forbidden' })
    return false
  }
  return true
}


/**
 * Die in whichever way actually brings us back on the code now on disk.
 * Plain `tsx src/index.ts`: exiting ends the container's `sh -c` chain and the
 * restart policy restarts it. `tsx watch`: the watcher outlives an exited child
 * and waits for a file change — so give it one, a byte-identical rewrite of our
 * own entry file. (Signalling PID 1 is not an option: a non-interactive sh as
 * init ignores SIGTERM.) Delayed so the reply gets out first.
 */
function scheduleRestart(): 'watch' | 'exit' {
  const underWatch = parentIsTsxWatch()
  setTimeout(() => {
    if (underWatch) {
      try {
        const entry = join(process.env.JARVIS_REPO_DIR || '/jarvis', 'backend/src/index.ts')
        writeFileSync(entry, readFileSync(entry))
        return
      } catch (err) {
        console.error('[restart] could not nudge tsx watch, exiting instead:', err)
      }
    }
    process.exit(0)
  }, 300)
  return underWatch ? 'watch' : 'exit'
}

/** True when our parent process is the `tsx watch` supervisor. Linux only, like the container. */
function parentIsTsxWatch(): boolean {
  try {
    const ppid = /PPid:\s*(\d+)/.exec(readFileSync('/proc/self/status', 'utf8'))?.[1]
    if (!ppid) return false
    const cmd = readFileSync(`/proc/${ppid}/cmdline`, 'utf8').split('\0').join(' ')
    return /\btsx\b.*\bwatch\b/.test(cmd)
  } catch {
    return false
  }
}

export async function internalRoutes(app: FastifyInstance) {
  // Restart this backend so it picks up new source. Prod mode runs without a
  // file watcher, so a deploy has to say when.
  //
  // Two ways to die, depending on how we were started. Plain `tsx src/index.ts`:
  // exiting ends the container's `sh -c` chain and the restart policy brings it
  // back on the code now on disk. `tsx watch`: the watcher outlives an exited
  // child and waits for a file change — so give it one, a byte-identical
  // rewrite of our own entry file, and it restarts us itself. (Signalling PID 1
  // is not an option: a non-interactive sh as init ignores SIGTERM.)
  app.post('/restart', async (req, reply) => {
    if (!checkSecret(req, reply)) return
    const mode = scheduleRestart()
    return { ok: true, restarting: true, mode }
  })

  // Create or update a cron. Upserts by `id` when given (which also allows a
  // rename), else by `name`. On update every field is optional: what is left
  // out is kept. `conversation_id: null` detaches it from its chat; `thread_id`
  // makes an existing thread (one opened to set the routine up) its home.
  app.post('/crons', async (req, reply) => {
    if (!checkSecret(req, reply)) return

    const body = req.body as {
      id?: string
      name?: string
      schedule?: string
      prompt?: string
      enabled?: boolean
      /** 'high' = think hard; anything else = the model's default. */
      effort?: string | boolean
      once?: boolean
      model?: string | null
      conversation_id?: string | null
      thread_id?: string
      /** The thread's notify mode: subscribe | unsubscribe | auto. */
      notify?: string
    }

    if (body.schedule !== undefined && !cron.validate(body.schedule)) {
      return reply.code(400).send({ error: `Invalid cron expression: ${body.schedule}` })
    }
    const problem = checkRoutineRefs(body)
    if (problem) return reply.code(400).send({ error: problem })

    const existing = (body.id
      ? getDb().prepare('SELECT * FROM crons WHERE id = ?').get(body.id)
      : body.name ? getDb().prepare('SELECT * FROM crons WHERE name = ?').get(body.name) : undefined) as CronRow | undefined
    if (body.id && !existing) return reply.code(404).send({ error: 'Cron not found' })

    if (existing) {
      getDb()
        .prepare('UPDATE crons SET name=?, schedule=?, prompt=?, enabled=?, once=?, model=?, effort=?, conversation_id=? WHERE id=?')
        .run(
          body.name ?? existing.name,
          body.schedule ?? existing.schedule,
          body.prompt ?? existing.prompt,
          body.enabled === undefined ? existing.enabled : body.enabled ? 1 : 0,
          body.once === undefined ? existing.once : body.once ? 1 : 0,
          body.model === undefined ? existing.model : body.model,
          body.effort === undefined ? existing.effort : normalizeEffort(body.effort),
          body.conversation_id === undefined ? existing.conversation_id : chatOf(body.conversation_id),
          existing.id,
        )
      const row = afterRoutineWrite('crons', existing.id, existing.name, body) as unknown as CronRow
      schedule(row)
      return { updated: true, cron: row }
    }

    if (!body.name || !body.schedule || !body.prompt) {
      return reply.code(400).send({ error: 'name, schedule, and prompt are required' })
    }
    const id = uuid()
    getDb()
      // model = null → "use the global default" (resolved at fire time); never
      // rely on the column default, which may be a stale value on older DBs.
      .prepare('INSERT INTO crons (id, name, schedule, prompt, enabled, once, conversation_id, model, effort) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, body.name, body.schedule, body.prompt, body.enabled !== false ? 1 : 0, body.once ? 1 : 0, chatOf(body.conversation_id), body.model ?? null, normalizeEffort(body.effort))
    const row = afterRoutineWrite('crons', id, null, body) as unknown as CronRow
    schedule(row)
    return { created: true, cron: row }
  })

  app.delete<{ Params: { name: string } }>('/crons/:name', async (req, reply) => {
    if (!checkSecret(req, reply)) return

    const result = getDb()
      .prepare('DELETE FROM crons WHERE name = ?')
      .run(req.params.name)

    if (result.changes === 0) return reply.code(404).send({ error: 'Cron not found' })
    rescheduleAll()
    return { ok: true }
  })

  app.get('/crons', async (req, reply) => {
    if (!checkSecret(req, reply)) return
    return getDb().prepare('SELECT * FROM crons ORDER BY created_at ASC').all()
  })

  // ── Where am I? ─────────────────────────────────────────────────────────
  //
  // The conversation the agent runs in, with the topic it is filed under —
  // what the `topic` skill reads before updating a brief.
  // Fire a routine now — "run it once so I see" during setup. By id or by
  // name: the agent usually knows a routine by its name, and a lookup first
  // is one more call to get wrong.
  app.post<{ Params: { id: string } }>('/crons/:id/trigger', async (req, reply) => {
    if (!checkSecret(req, reply)) return
    const row = getDb().prepare('SELECT * FROM crons WHERE id = ? OR name = ?').get(req.params.id, req.params.id) as CronRow | undefined
    if (!row) return reply.code(404).send({ error: 'Cron not found' })
    fireCron(row)
    return { ok: true }
  })

  // A JSON body is the run's payload, as on the public /api/hooks/<token>
  // route — so one routine can hand an item to another without fetching its
  // token and going out through the public URL. `?sync=1` waits for the run's
  // answer. `?show=1`: the person asked for this run — its thread shows under
  // its chat at once instead of once the run has something to say.
  app.post<{ Params: { id: string }; Querystring: { sync?: string; show?: string } }>('/webhooks/:id/trigger', async (req, reply) => {
    if (!checkSecret(req, reply)) return
    const row = getDb().prepare('SELECT * FROM webhooks WHERE id = ? OR name = ?').get(req.params.id, req.params.id) as WebhookRow | undefined
    if (!row) return reply.code(404).send({ error: 'Webhook not found' })
    // Paused means paused — by hand, or because its chat was archived. A
    // routine handing work to another must not wake one the person put away:
    // the caller is told, and routes the item elsewhere.
    if (!row.enabled) {
      return reply.code(409).send({
        error: `The routine "${row.name}" is paused${row.archived_pause ? ' (its chat was archived)' : ''}: nothing was run. Send this to another routine, or tell the user.`,
      })
    }
    const payload = req.body && typeof req.body === 'object' && Object.keys(req.body as object).length > 0
      ? req.body
      : undefined
    if (req.query.sync === 'true' || req.query.sync === '1') {
      try {
        return { ok: true, webhook: row.name, response: await fireWebhookSync(row, payload) }
      } catch {
        return reply.code(504).send({ error: 'Response timeout' })
      }
    }
    fireWebhook(row, payload, { show: req.query.show === 'true' || req.query.show === '1' })
    return { ok: true, webhook: row.name }
  })

  // The conversations, most recent first — what a routine or a thread can
  // hang under. `parent_id` says which are threads of which.
  app.get<{ Querystring: { limit?: string } }>('/conversations', async (req, reply) => {
    if (!checkSecret(req, reply)) return
    const asked = Number(req.query.limit)
    const limit = Math.min(Math.max(Number.isFinite(asked) ? asked : 50, 1), 200)
    return getDb()
      .prepare(
        `SELECT c.id, c.title, c.parent_id, s.name AS topic, c.updated_at FROM conversations c
           LEFT JOIN sections s ON s.id = c.section_id
          WHERE c.archived_at IS NULL AND c.hidden = 0 AND c.run_pending = 0 AND NOT ${privateSql('c')} ORDER BY c.updated_at DESC LIMIT ?`,
      )
      .all(limit)
  })

  app.get<{ Params: { id: string } }>('/conversations/:id', async (req, reply) => {
    if (!checkSecret(req, reply)) return
    const conv = getDb()
      .prepare('SELECT id, title, section_id, app_path, parent_id, archived_at, created_at, updated_at FROM conversations WHERE id = ?')
      .get(req.params.id) as Pick<ConvRow, 'id' | 'title' | 'section_id' | 'app_path' | 'parent_id' | 'archived_at' | 'created_at' | 'updated_at'> | undefined
    // Private conversations (a local model's, see private.ts) don't exist for
    // the agent: anything it reads goes to Anthropic or the gateway next turn.
    if (!conv || isPrivateConversation(conv.id)) return reply.code(404).send({ error: 'Conversation not found' })
    const section = conv.section_id ? getSection(conv.section_id) : undefined
    // The routine that runs in it, if any.
    const routine = routineOfThread(conv.id)
    // The app it works on: its own, or for a side chat its chat's.
    const appChat = appChatOf(conv.id)
    const appPath = appChat === conv.id ? conv.app_path
      : appChat ? (getDb().prepare('SELECT app_path FROM conversations WHERE id = ?').get(appChat) as { app_path: string | null }).app_path : null
    return {
      ...conv,
      app: appChat && appPath ? { conversation_id: appChat, app_path: appPath } : null,
      routine: routine ? { kind: routine.table === 'crons' ? 'cron' : 'webhook', ...routine.row } : null,
      topic: section ? { id: section.id, name: section.name, context: section.context, context_updated_at: section.context_updated_at } : null,
      dossier: dossierView(conv.id),
    }
  })

  // The dossier a conversation works for (its own, or its chat's), as the
  // agent sees it: the memory is a file it edits with its own tools.
  const dossierView = (conversationId: string) => {
    const d = dossierOf(conversationId)
    return d
      ? { id: d.conversation_id, purpose: d.purpose, memory_path: memoryPath(d.conversation_id).replace(config.workspaceDir, '/jarvis/agent/workspace') }
      : null
  }

  // Make a top-level chat a dossier, or change its purpose — when the person
  // asks for it. The memory starts from a template; fill it in the same turn.
  app.put<{ Params: { id: string } }>('/conversations/:id/dossier', async (req, reply) => {
    if (!checkSecret(req, reply)) return
    const conv = getDb().prepare('SELECT id, parent_id FROM conversations WHERE id = ?').get(req.params.id) as
      | { id: string; parent_id: string | null }
      | undefined
    if (!conv || isPrivateConversation(conv.id)) return reply.code(404).send({ error: 'Conversation not found' })
    if (conv.parent_id) return reply.code(400).send({ error: 'A thread works for the dossier of its chat: make the chat a dossier' })
    const { purpose } = (req.body ?? {}) as { purpose?: string }
    if (purpose !== undefined && typeof purpose !== 'string') return reply.code(400).send({ error: 'purpose must be a string' })
    const was = !!getDossier(conv.id)
    enableDossier(conv.id, purpose ?? getDossier(conv.id)?.purpose ?? '')
    if (!was) for (const c of treeOf(conv.id)) emitTabs(c)
    return dossierView(conv.id)
  })

  // Open a new chat — filed under a topic, or as a thread under another
  // conversation (`parent_id`) — optionally started with a first message,
  // which the new chat's agent answers at once. Without a message the chat is
  // swept after an hour like any empty one (empty-chats.ts).
  app.post('/conversations', async (req, reply) => {
    if (!checkSecret(req, reply)) return
    const { title, topic_id, parent_id, content } = (req.body ?? {}) as {
      title?: string
      topic_id?: string | null
      parent_id?: string | null
      content?: string
    }
    const section = topic_id ? getSection(topic_id) : undefined
    if (topic_id && !section) return reply.code(400).send({ error: 'Unknown topic_id' })
    if (topic_id && parent_id) return reply.code(400).send({ error: 'A thread sits under its parent: give topic_id or parent_id, not both' })
    if (parent_id && (!getDb().prepare('SELECT 1 FROM conversations WHERE id = ?').get(parent_id) || isPrivateConversation(parent_id))) {
      return reply.code(400).send({ error: 'Unknown parent_id' })
    }

    const id = uuid()
    getDb()
      .prepare(
        `INSERT INTO conversations (id, title, model, effort, last_read_at, notify, section_id, parent_id)
         VALUES (?, ?, NULL, 'default', unixepoch(), 'auto', ?, ?)`,
      )
      // Left as the placeholder, the title is generated from the first message.
      // Under a thread means under its chat: threads go one level deep.
      .run(id, title?.trim() || 'New conversation', section?.id ?? null, chatOf(parent_id))
    const conv = getDb().prepare('SELECT * FROM conversations WHERE id = ?').get(id) as ConvRow

    const messageId = content?.trim() ? processMessage(id, conv, content.trim(), [], {}) : null
    emitGlobalEvent({ type: 'conversation_changed', conversation_id: id })
    return { id, title: conv.title, parent_id: conv.parent_id, topic: section ? { id: section.id, name: section.name } : null, message_id: messageId }
  })

  // Re-hang a conversation: under another (`parent_id`), or at the top level
  // (null). A routine running in it follows. Refused when it would hang under
  // itself or one of its own threads.
  app.patch<{ Params: { id: string } }>('/conversations/:id', async (req, reply) => {
    if (!checkSecret(req, reply)) return
    const body = (req.body ?? {}) as { parent_id?: string | null }
    if (!('parent_id' in body)) return reply.code(400).send({ error: 'Nothing to update: send parent_id' })
    if (!getDb().prepare('SELECT 1 FROM conversations WHERE id = ?').get(req.params.id) || isPrivateConversation(req.params.id)) {
      return reply.code(404).send({ error: 'Conversation not found' })
    }
    if (body.parent_id && isPrivateConversation(body.parent_id)) return reply.code(400).send({ error: 'Unknown parent_id' })
    if (!setParent(req.params.id, body.parent_id ?? null)) {
      return reply.code(400).send({ error: 'parent_id must be another conversation, not this one or one under it — and a chat with an app stays at the top' })
    }
    const conv = getDb().prepare('SELECT id, title, parent_id, section_id FROM conversations WHERE id = ?').get(req.params.id)
    return conv
  })

  // Find where something was said: chat and thread titles, and the text of
  // every message (an answer's final text, not its step log). Newest first.
  app.get<{ Querystring: { q?: string; limit?: string; conversation_id?: string } }>('/search', async (req, reply) => {
    if (!checkSecret(req, reply)) return
    const q = (req.query.q ?? '').trim()
    if (q.length < 2) return reply.code(400).send({ error: 'q (at least 2 characters) is required' })
    const asked = Number(req.query.limit)
    const limit = Math.min(Math.max(Number.isFinite(asked) ? asked : 20, 1), 100)
    const like = `%${q.replace(/[\\%_]/g, (c) => '\\' + c)}%`
    const scope = req.query.conversation_id ?? null

    const conversations = scope
      ? []
      : getDb()
          .prepare(
            `SELECT c.id, c.title, c.parent_id, s.name AS topic, c.updated_at FROM conversations c
               LEFT JOIN sections s ON s.id = c.section_id
              WHERE c.title LIKE ? ESCAPE '\\' AND c.hidden = 0 AND c.run_pending = 0 AND NOT ${privateSql('c')} ORDER BY c.updated_at DESC LIMIT ?`,
          )
          .all(like, limit)

    const rows = getDb()
      .prepare(
        `SELECT m.conversation_id, c.title, c.parent_id, s.name AS topic, m.role, m.created_at,
                CASE WHEN m.role = 'assistant' AND m.result IS NOT NULL THEN m.result ELSE m.content END AS text
           FROM messages m
           JOIN conversations c ON c.id = m.conversation_id
           LEFT JOIN sections s ON s.id = c.section_id
          WHERE m.type IS NULL
            AND NOT ${privateSql('c')}
            AND (@scope IS NULL OR m.conversation_id = @scope)
            AND CASE WHEN m.role = 'assistant' AND m.result IS NOT NULL THEN m.result ELSE m.content END LIKE @like ESCAPE '\\'
          ORDER BY m.created_at DESC LIMIT @limit`,
      )
      .all({ scope, like, limit }) as { conversation_id: string; title: string; parent_id: string | null; topic: string | null; role: string; created_at: number; text: string }[]

    // A window around the first hit, so the result says why it matched.
    const needle = q.toLowerCase()
    const messages = rows.map(({ text, created_at, ...r }) => {
      const at = Math.max(text.toLowerCase().indexOf(needle), 0)
      const start = Math.max(at - 120, 0)
      const snippet = (start > 0 ? '…' : '') + text.slice(start, at + needle.length + 200).replace(/\s+/g, ' ').trim() + (at + needle.length + 200 < text.length ? '…' : '')
      return { ...r, at: new Date(created_at * 1000).toISOString(), snippet }
    })

    return { query: q, conversations, messages }
  })

  // ── Topics ──────────────────────────────────────────────────────────────

  app.get('/topics', async (req, reply) => {
    if (!checkSecret(req, reply)) return
    return getDb().prepare('SELECT id, name, context, context_updated_at FROM sections ORDER BY position ASC, created_at ASC').all()
  })

  app.get<{ Params: { id: string } }>('/topics/:id', async (req, reply) => {
    if (!checkSecret(req, reply)) return
    const section = getSection(req.params.id)
    if (!section) return reply.code(404).send({ error: 'Topic not found' })
    return { ...section, conversations: topicConversations(section.id), docs: listTopicDocs(section.id) }
  })

  // Pin a document (or a link) to the topic: a tab in every chat of it, and
  // listed in the brief its chats are given. The same target twice is one.
  app.post<{ Params: { id: string } }>('/topics/:id/docs', async (req, reply) => {
    if (!checkSecret(req, reply)) return
    if (!getSection(req.params.id)) return reply.code(404).send({ error: 'Topic not found' })
    const { path, url, title } = (req.body ?? {}) as { path?: string; url?: string; title?: string }
    if (!path === !url) return reply.code(400).send({ error: 'give either path (a file) or url (a link)' })
    const result = addTopicDoc(req.params.id, { kind: path ? 'doc' : 'link', target: (path ?? url)!, title })
    if ('error' in result) return reply.code(400).send(result)
    return { doc: result.doc }
  })

  app.delete<{ Params: { id: string; docId: string } }>('/topics/:id/docs/:docId', async (req, reply) => {
    if (!checkSecret(req, reply)) return
    if (!removeTopicDoc(req.params.id, req.params.docId)) return reply.code(404).send({ error: 'Not found' })
    return { ok: true }
  })

  // Rewrite a topic's brief. The whole text, not a patch: the brief is meant
  // to be re-read and re-written as one piece, which is also what keeps it
  // short.
  app.patch<{ Params: { id: string } }>('/topics/:id/context', async (req, reply) => {
    if (!checkSecret(req, reply)) return
    const { context } = (req.body ?? {}) as { context?: unknown }
    if (typeof context !== 'string') return reply.code(400).send({ error: 'context (string) is required' })
    if (context.length > MAX_CONTEXT_CHARS * 2) {
      return reply.code(400).send({ error: `context is too long (max ${MAX_CONTEXT_CHARS} characters)` })
    }
    const section = setSectionContext(req.params.id, context)
    if (!section) return reply.code(404).send({ error: 'Topic not found' })
    return { ok: true, topic: { id: section.id, name: section.name, context: section.context, context_updated_at: section.context_updated_at } }
  })

  // ── Conversation history ───────────────────────────────────────────────
  //
  // Read back what was said in a conversation.
  //
  // The CLI carries its own transcript, but it is gone whenever the session is
  // replaced without a resume — crossing between Anthropic and a gateway does
  // exactly that, and a cron pinned to a cheap model on one provider posting
  // into a chat you continue on the other is the ordinary way to hit it. The
  // messages are still in Jarvis's database either way, so this is how the
  // agent reads what it can no longer remember, rather than answering from the
  // shape of the question.
  //
  // Newest-first in SQL so LIMIT takes the recent end, returned oldest-first
  // because that is the order it reads in.
  app.get<{ Params: { id: string }; Querystring: { limit?: string } }>(
    '/conversations/:id/messages',
    async (req, reply) => {
      if (!checkSecret(req, reply)) return

      const conv = getDb()
        .prepare('SELECT id, title FROM conversations WHERE id = ?')
        .get(req.params.id) as { id: string; title: string } | undefined
      if (!conv || isPrivateConversation(conv.id)) return reply.code(404).send({ error: 'Conversation not found' })

      const asked = Number(req.query.limit)
      const limit = Math.min(Math.max(Number.isFinite(asked) ? asked : 20, 1), 100)

      const rows = getDb()
        .prepare(
          `SELECT role, content, result, metadata, created_at
             FROM messages
            WHERE conversation_id = ?
              AND type IS NULL
            ORDER BY created_at DESC, rowid DESC
            LIMIT ?`,
        )
        .all(req.params.id, limit) as {
        role: string
        content: string
        result: string | null
        metadata: string | null
        created_at: number
      }[]

      // A single turn can run to tens of kilobytes once its reasoning is
      // included. Capped per message so asking for history can't blow up the
      // context it was meant to restore.
      const MAX_CHARS = 2000

      const messages = rows.reverse().map((r) => {
        // A finished answer reads as its answer, not the step log it was
        // assembled from.
        const full = r.role === 'assistant' && r.result ? r.result : (r.content ?? '')
        let attachments: string[] = []
        try {
          const meta = r.metadata ? JSON.parse(r.metadata) : null
          attachments = (meta?.attachments ?? []).map(
            (a: { originalName?: string; url?: string }) => a.originalName || a.url || 'file',
          )
        } catch {
          /* metadata that won't parse simply has no attachments to report */
        }
        return {
          role: r.role,
          at: new Date(r.created_at * 1000).toISOString(),
          content: full.length > MAX_CHARS ? full.slice(0, MAX_CHARS) : full,
          truncated: full.length > MAX_CHARS,
          ...(attachments.length ? { attachments } : {}),
        }
      })

      return { conversation_id: conv.id, title: conv.title, count: messages.length, messages }
    },
  )

  // Post into a conversation the agent is not currently running in.
  //
  // The owner-facing POST /api/conversations/:id/messages needs a JWT, which the
  // agent has no way to obtain — so relaying something into another chat used to
  // mean a one-shot cron pinned a few minutes out. This is the same call behind
  // the shared secret: the message lands as a user turn and the target
  // conversation answers it, immediately and with no cron row left behind.
  app.post<{ Params: { id: string } }>(
    '/conversations/:id/messages',
    async (req, reply) => {
      if (!checkSecret(req, reply)) return

      const { content, attachments } = req.body as {
        content?: string
        attachments?: Attachment[]
      }

      const conv = getDb()
        .prepare('SELECT * FROM conversations WHERE id = ?')
        .get(req.params.id) as ConvRow | undefined
      if (!conv || isPrivateConversation(conv.id)) return reply.code(404).send({ error: 'Conversation not found' })

      if (!content?.trim() && !attachments?.length) {
        return reply.code(400).send({ error: 'Empty message' })
      }

      const id = processMessage(
        req.params.id,
        conv,
        content?.trim() || '',
        attachments || [],
        { model: conv.model ?? undefined, effort: normalizeEffort(conv.effort) },
      )

      return { id, conversation_id: conv.id, title: conv.title }
    },
  )

  // ── Tabs beside a chat ────────────────────────────────────────────────
  //
  // Jarvis opens a document or a link beside the chat (see tabs.ts). The open
  // screens switch to it: unpinned it is the chat's temporary tab, replacing
  // the last one; `pin: true` keeps it.
  app.get<{ Params: { id: string } }>('/conversations/:id/tabs', async (req, reply) => {
    if (!checkSecret(req, reply)) return
    return { tabs: listTabs(req.params.id) }
  })

  app.post<{ Params: { id: string } }>('/conversations/:id/tabs', async (req, reply) => {
    if (!checkSecret(req, reply)) return
    if (!getDb().prepare('SELECT 1 FROM conversations WHERE id = ?').get(req.params.id)) {
      return reply.code(404).send({ error: 'Conversation not found' })
    }
    const { path, url, title, pin } = (req.body ?? {}) as { path?: string; url?: string; title?: string; pin?: boolean }
    if (!path === !url) return reply.code(400).send({ error: 'give either path (a file) or url (a link)' })
    const result = openTab(req.params.id, { kind: path ? 'doc' : 'link', target: (path ?? url)!, title, pinned: pin })
    if ('error' in result) return reply.code(400).send(result)
    emitTabs(req.params.id, result.tab.id)
    return { tab: result.tab }
  })

  app.delete<{ Params: { id: string; tabId: string } }>('/conversations/:id/tabs/:tabId', async (req, reply) => {
    if (!checkSecret(req, reply)) return
    const tab = getTab(req.params.id, req.params.tabId)
    if (!tab) return reply.code(404).send({ error: 'Tab not found' })
    if (tab.topic) return reply.code(409).send({ error: `pinned to the topic: DELETE /internal/topics/${tab.topic.id}/docs/${tab.id}` })
    closeTab(tab)
    emitTabs(req.params.id)
    return { ok: true }
  })

  // ── Webhooks ───────────────────────────────────────────────────────────

  app.get('/webhooks', async (req, reply) => {
    if (!checkSecret(req, reply)) return
    return getDb().prepare('SELECT * FROM webhooks ORDER BY created_at ASC').all()
  })

  // Create or update a webhook — same upsert rules as /crons. The token is
  // kept across updates.
  app.post('/webhooks', async (req, reply) => {
    if (!checkSecret(req, reply)) return

    const body = req.body as {
      id?: string
      name?: string
      prompt?: string
      enabled?: boolean
      effort?: string | boolean
      model?: string | null
      user_message_key?: string | null
      conversation_id?: string | null
      thread_id?: string
      notify?: string
      /** Each call opens a thread of its own (a `thread_key` in the payload sends a follow-up back to it). */
      thread_per_fire?: boolean
    }
    const problem = checkRoutineRefs(body)
    if (problem) return reply.code(400).send({ error: problem })

    const existing = (body.id
      ? getDb().prepare('SELECT * FROM webhooks WHERE id = ?').get(body.id)
      : body.name ? getDb().prepare('SELECT * FROM webhooks WHERE name = ?').get(body.name) : undefined) as WebhookRow | undefined
    if (body.id && !existing) return reply.code(404).send({ error: 'Webhook not found' })

    if (existing) {
      if (body.thread_per_fire !== undefined) {
        getDb().prepare('UPDATE webhooks SET thread_per_fire = ? WHERE id = ?').run(body.thread_per_fire ? 1 : 0, existing.id)
      }
      getDb()
        .prepare('UPDATE webhooks SET name=?, prompt=?, enabled=?, model=?, effort=?, user_message_key=?, conversation_id=? WHERE id=?')
        .run(
          body.name ?? existing.name,
          body.prompt ?? existing.prompt,
          body.enabled === undefined ? existing.enabled : body.enabled ? 1 : 0,
          body.model === undefined ? existing.model : body.model,
          body.effort === undefined ? existing.effort : normalizeEffort(body.effort),
          body.user_message_key === undefined ? existing.user_message_key : body.user_message_key,
          body.conversation_id === undefined ? existing.conversation_id : chatOf(body.conversation_id),
          existing.id,
        )
      const row = afterRoutineWrite('webhooks', existing.id, existing.name, body)
      return { updated: true, webhook: row }
    }

    if (!body.name || !body.prompt) {
      return reply.code(400).send({ error: 'name and prompt are required' })
    }
    const id = uuid()
    const token = uuid()
    getDb()
      // model = null → "use the global default" (resolved at fire time)
      .prepare('INSERT INTO webhooks (id, name, token, prompt, enabled, conversation_id, model, effort, user_message_key, thread_per_fire) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, body.name, token, body.prompt, body.enabled !== false ? 1 : 0, chatOf(body.conversation_id), body.model ?? null, normalizeEffort(body.effort), body.user_message_key ?? null, body.thread_per_fire ? 1 : 0)
    const row = afterRoutineWrite('webhooks', id, null, body)
    return { created: true, webhook: row }
  })

  app.delete<{ Params: { name: string } }>('/webhooks/:name', async (req, reply) => {
    if (!checkSecret(req, reply)) return

    const result = getDb()
      .prepare('DELETE FROM webhooks WHERE name = ?')
      .run(req.params.name)

    if (result.changes === 0) return reply.code(404).send({ error: 'Webhook not found' })
    return { ok: true }
  })

  // ── Notify (for auto-notify conversations) ──────────────────────────────

  app.post('/notify', async (req, reply) => {
    if (!checkSecret(req, reply)) return

    const { conversation_id, title, body } = req.body as {
      conversation_id?: string
      title?: string
      body?: string
    }

    if (!conversation_id) {
      return reply.code(400).send({ error: 'conversation_id is required' })
    }

    const conv = getDb()
      .prepare('SELECT id, title FROM conversations WHERE id = ?')
      .get(conversation_id) as ConvRow | undefined

    if (!conv) {
      return reply.code(404).send({ error: 'Conversation not found' })
    }

    await pushForConversation(conversation_id, title || conv.title, body || '')

    return { ok: true }
  })

  // The notify tool (engine: mcp__jarvis__notify) — the model deciding how the
  // person hears about an answer. See notify.ts.
  app.post('/notify-call', async (req, reply) => {
    if (!checkSecret(req, reply)) return
    const body = (req.body ?? {}) as { session_key?: string; conversation_id?: string; summary?: string; push?: boolean; chat?: string | null }
    if (!body.conversation_id || typeof body.summary !== 'string') {
      return reply.code(400).send({ error: 'conversation_id and summary are required' })
    }
    const result = handleNotifyCall({
      sessionKey: body.session_key || body.conversation_id,
      conversationId: body.conversation_id,
      summary: body.summary,
      push: body.push === true,
      chat: body.chat || null,
    })
    if (!result.ok) return reply.code(400).send({ error: result.error })
    return result
  })

  // ── Apps ─────────────────────────────────────────────────────────────────

  // A side chat's app is its chat's (app-chat.ts): registered from one, the
  // chat gets it — or the side chat is pointed at the one the chat has.
  app.post('/apps', async (req, reply) => {
    if (!checkSecret(req, reply)) return

    const body = req.body as { conversation_id: string }
    if (!body.conversation_id) {
      return reply.code(400).send({ error: 'conversation_id is required' })
    }
    const app = registerApp(body.conversation_id, config.workspaceDir)
    if (!app) return reply.code(404).send({ error: 'Conversation not found' })
    return { ok: true, ...app }
  })

  app.post<{ Params: { conversationId: string } }>('/apps/:conversationId/notify', async (req, reply) => {
    if (!checkSecret(req, reply)) return

    emitConversationEvent(appChatOf(req.params.conversationId) ?? req.params.conversationId, { type: 'app_updated' })
    return { ok: true }
  })

  // The chat's badge, set from outside its app — a routine that syncs the
  // inbox keeps the count right while nobody has the app open. Body:
  // { "count": 6 }, or { "count": null } to clear. See app-badge.ts.
  app.put<{ Params: { conversationId: string } }>('/apps/:conversationId/badge', async (req, reply) => {
    if (!checkSecret(req, reply)) return
    if (isPrivateConversation(req.params.conversationId)) return reply.code(404).send({ error: 'Conversation not found' })
    const { count } = (req.body ?? {}) as { count?: unknown }
    const error = setAppBadge(appChatOf(req.params.conversationId) ?? req.params.conversationId, count ?? null)
    if (error) return reply.code(error === 'Conversation not found' ? 404 : 400).send({ error })
    return { ok: true }
  })

  // ── Transcribe (local only) ────────────────────────────────────────────────
  //
  // Stateless speech-to-text for external integrations (e.g. the Telegram
  // "transcribe this audio" bot driven by n8n). n8n can't reach the stt
  // container directly — it lives on a different Docker network — but it can
  // reach the backend, which proxies the upload to stt:9000. Language is
  // auto-detected. Returns { transcript }.
  // The phone apps the owner opened from the Jarvis Launcher, and when (launches.ts).
  // Read-only: the file sits in agent/data, which the agent cannot see.
  app.get<{ Querystring: { from?: string; to?: string } }>('/launches', async (req, reply) => {
    if (!checkSecret(req, reply)) return
    const { from, to } = req.query
    const day = /^\d{4}-\d{2}-\d{2}$/
    if ((from && !day.test(from)) || (to && !day.test(to))) return reply.code(400).send({ error: 'from and to are days: YYYY-MM-DD' })
    return { days: queryLaunches(LAUNCHER_DIR, from, to) }
  })

  app.post('/transcribe', async (req, reply) => {
    if (!checkSecret(req, reply)) return

    const file = await req.file()
    if (!file) {
      return reply.code(400).send({ error: 'No audio file (send multipart field "audio_file")' })
    }

    const buffer = await file.toBuffer()
    const blob = new Blob([new Uint8Array(buffer)], {
      type: file.mimetype || 'application/octet-stream',
    })
    try {
      return { transcript: await transcribeFile(blob, file.filename || 'audio') }
    } catch (err) {
      return reply.code(502).send({ error: (err as Error).message })
    }
  })

  app.delete<{ Params: { conversationId: string } }>('/apps/:conversationId', async (req, reply) => {
    if (!checkSecret(req, reply)) return

    const conversationId = appChatOf(req.params.conversationId) ?? req.params.conversationId
    const conv = getDb()
      .prepare('SELECT id, app_path FROM conversations WHERE id = ?')
      .get(conversationId) as ConvRow | undefined

    if (!conv) return reply.code(404).send({ error: 'Conversation not found' })

    // Archive the app files (instead of deleting) so they can be recovered.
    archiveAppDir(conversationId, (conv as any).app_path)

    getDb()
      .prepare('UPDATE conversations SET app_path = NULL, updated_at = unixepoch() WHERE id = ?')
      .run(conversationId)

    return { ok: true }
  })

  // ── Connectors (for skills) ────────────────────────────────────────────────
  // Skills fetch credentials on demand instead of reading injected env vars.

  // GET /runs?source_id=<routine id>&contains=<text>&limit=20 — a routine's
  // log, newest first: what each run was sent (prompt and payload) and what it
  // answered. A run starts from nothing and its thread is deleted when it had
  // nothing to say, so this is how one knows what earlier runs saw and did.
  app.get<{ Querystring: { source_id?: string; contains?: string; limit?: string } }>('/runs', async (req, reply) => {
    if (!checkSecret(req, reply)) return
    if (!req.query.source_id) return reply.code(400).send({ error: 'source_id is required: the routine\'s id' })
    const asked = Number(req.query.limit)
    const limit = Math.min(Math.max(Number.isFinite(asked) ? asked : 20, 1), 200)
    const like = req.query.contains ? `%${req.query.contains.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null
    const rows = getDb()
      .prepare(
        `SELECT r.id, r.started_at, r.status, r.quiet, r.conversation_id, r.result, r.error, t.prompt AS trigger
           FROM runs r LEFT JOIN run_triggers t ON t.run_id = r.id
          WHERE r.source_id = ?
            ${like ? "AND (COALESCE(t.prompt, '') LIKE @like ESCAPE '\\' OR COALESCE(r.result, '') LIKE @like ESCAPE '\\')" : ''}
          ORDER BY r.started_at DESC, r.rowid DESC LIMIT ?`,
      )
      .all(...(like ? [{ like }] : []), req.query.source_id, limit) as Record<string, unknown>[]
    const clip = (v: unknown, n: number) => (typeof v === 'string' && v.length > n ? `${v.slice(0, n)}…` : v)
    return rows.map((r) => ({
      ...r,
      started_at: new Date((r.started_at as number) * 1000).toISOString(),
      quiet: !!r.quiet,
      result: clip(r.result, 1500),
      trigger: clip(r.trigger, 3000),
    }))
  })

  // GET /connectors — inventory: every connector + its field labels, NO values.
  // Connections made through One are listed too, as `source: 'one'`: they hold
  // no values here — the agent acts on them through the `one` MCP server,
  // passing `connectionKey`.
  app.get('/connectors', async (req, reply) => {
    if (!checkSecret(req, reply)) return
    const own = getAllConnectors().map((c) => ({
      id: c.id,
      source: 'jarvis' as const,
      name: c.name,
      description: c.description,
      hasProxy: !!c.proxy,
      // 'values': read them with GET /connectors/:id. 'proxy': the secret ones
      // are withheld; call the service through the proxy, which adds them.
      access: c.hideValues ? 'proxy' : 'values',
      fields: c.fields.map(({ key, label }) => ({ key, label })),
    }))
    if (!oneActive()) return own
    // One being unreachable must not hide the connectors Jarvis holds itself.
    const viaOne = await listOneConnections().catch((err) => {
      console.error('[internal] One connections unavailable:', err)
      return []
    })
    return [
      ...own,
      ...viaOne.map((c) => ({
        id: `one:${c.id}`,
        source: 'one' as const,
        name: c.name,
        description: c.identity ? `${c.description} (${c.identity})` : c.description,
        platform: c.platform,
        connectionKey: c.key,
        state: c.state,
      })),
    ]
  })

  // GET /connectors/:id — one connector's field values, plus a flat `env`
  // convenience map keyed by field key (e.g. `jq -r .env.GMAIL_APP_PASSWORD`).
  //
  // A connector set to hide its values from Jarvis keeps its secret fields
  // here: they come back as `hidden`, left out of `env`, and the answer says
  // how to reach the service instead — through the proxy, which attaches them.
  //
  // With SECRETS_SWAP the answer has the same shape, so that skills and scripts
  // use it unchanged: `value` and `env` hold a placeholder where one can be used.
  // A secret with nowhere to go yet has neither: it is `pending`.
  app.get<{ Params: { id: string } }>('/connectors/:id', async (req, reply) => {
    if (!checkSecret(req, reply)) return
    const conn = getConnector(req.params.id)
    if (!conn) return reply.code(404).send({ error: 'Unknown connector' })
    if (SECRETS_SWAP && !conn.hideValues) {
      const { placeholders, readable, pending, hosts } = swapState(conn)
      const proposed = pending.length ? getProposal(conn.id)?.hosts : undefined
      const value = (f: { key: string; value: string }) => placeholders.get(f.key) ?? f.value
      const notes = [
        placeholders.size && `${[...placeholders.keys()].join(', ')}: a placeholder. Use it as you would the value: in a header, or as the password of basic auth or git. ` +
          `The real one is put in on the way out, on HTTPS requests to ${hosts.join(', ')} only; it does nothing anywhere else, in a browser page included. ` +
          'If it is refused where it should work, the user can check this connector in Settings → Connectors: where its secrets may go, and Text as the type of what is no secret (an account id).',
        readable.length && `${readable.join(', ')}: the real value, which you can read, because it cannot be put in on the way out. Do not repeat it in the chat or send it anywhere but to its service.`,
        pending.length && `${pending.join(', ')}: withheld, because nobody said yet where it may go. ` +
          (proposed
            ? `You proposed ${proposed.join(', ')}: the user has to approve it, in the chat or in Settings → Connectors.`
            : 'Find in the service\'s documentation which host its API takes this key on (HTTPS, port 443), and propose it with your propose_hosts tool: the user approves it in one tap. ' +
              'If it is no secret (an address, an account id), ask them to make its type Text in Settings → Connectors.'),
      ].filter(Boolean)
      return {
        id: conn.id,
        name: conn.name,
        description: conn.description,
        access: 'values',
        fields: conn.fields.map((f) => pending.includes(f.key) ? { key: f.key, label: f.label, pending: true } : ({
          key: f.key,
          label: f.label,
          value: value(f),
          ...(placeholders.has(f.key) && { placeholder: true }),
          ...(readable.includes(f.key) && { readable: true }),
        })),
        env: Object.fromEntries(conn.fields.filter((f) => !pending.includes(f.key)).map((f) => [f.key, value(f)])),
        ...(placeholders.size && { hosts }),
        ...(notes.length && { note: notes.join(' ') }),
      }
    }
    // In the agent's sandbox, a masked secret is already in the agent's
    // environment as a placeholder that only works toward the connector's
    // hosts (agent-sandbox.ts). Its value is never handed out here.
    const masked = AGENT_SANDBOX ? maskedVars() : null
    const maskedName = (key: string) => masked?.get(`${conn.id}/${key}`)?.name
    const hidden = (f: ConnectorField) =>
      (conn.hideValues && (SECRETS_SWAP ? isSecretField(conn, f) : (f.type ?? 'password') === 'password')) || !!maskedName(f.key)
    const env: Record<string, string> = {}
    for (const f of conn.fields) if (!hidden(f)) env[f.key] = f.value
    const inEnv = conn.fields.filter((f) => maskedName(f.key)).map((f) => ({ key: f.key, variable: maskedName(f.key)! }))
    if (inEnv.length) {
      return {
        id: conn.id,
        name: conn.name,
        description: conn.description,
        access: 'masked',
        fields: conn.fields.map((f) => {
          const v = maskedName(f.key)
          return v ? { key: f.key, label: f.label, variable: v } : { key: f.key, label: f.label, value: f.value }
        }),
        env,
        hosts: conn.hosts,
        note:
          'Secret values are already in your environment, under the variables listed (' +
          inEnv.map((m) => `$${m.variable}`).join(', ') +
          '). They hold a placeholder: use them as you would the value, in a header or a request body, and the ' +
          `sandbox's proxy puts the real value in — only on requests to ${conn.hosts.join(', ')}. ` +
          'Printing one shows the placeholder; that is expected.',
      }
    }
    return {
      id: conn.id,
      name: conn.name,
      description: conn.description,
      access: conn.hideValues ? 'proxy' : 'values',
      fields: conn.fields.map((f) =>
        hidden(f) ? { key: f.key, label: f.label, hidden: true } : { key: f.key, label: f.label, value: f.value },
      ),
      env,
      ...(conn.hideValues
        ? conn.proxy
          ? {
              proxy: `${config.internalUrl}/api/connectors/${conn.id}/proxy/`,
              note: 'Secret values are withheld. Call the service through `proxy` + the API path, with the X-Internal-Secret header; the credential is added for you.',
            }
          : { note: 'Secret values are withheld and this connector has no proxy set up, so it cannot be used. Ask the user to configure its proxy in Settings → Connectors.' }
        : {}),
    }
  })

  // POST /connectors/:id/hosts { hosts, reason? } — the agent proposes where a
  // connector's secrets may go. It is only recorded: the person approves it, with
  // a route of their own (routes/connectors.ts).
  app.post<{ Params: { id: string } }>('/connectors/:id/hosts', async (req, reply) => {
    if (!checkSecret(req, reply)) return
    if (!SECRETS_SWAP) return reply.code(404).send({ error: 'Not found' })
    if (!getConnector(req.params.id)) return reply.code(404).send({ error: 'Unknown connector' })
    try {
      const proposal = proposeHosts(req.params.id, (req.body ?? {}) as { hosts?: unknown; reason?: unknown })
      console.log(`[internal] connector "${req.params.id}": the agent proposes ${proposal.hosts.join(', ')}`)
      return { ...proposal, status: 'waiting for the user' }
    } catch (err: any) {
      return reply.code(400).send({ error: err?.message ?? 'Invalid proposal' })
    }
  })

  // PATCH /connectors/:id — the agent adds or changes a field, or sets the
  // proxy, on a connector whose values it already reads (agentUpdateConnector).
  // Hidden or masked values: refused — that connector is the person's to change.
  app.patch<{ Params: { id: string } }>('/connectors/:id', async (req, reply) => {
    if (!checkSecret(req, reply)) return
    const conn = getConnector(req.params.id)
    if (!conn) return reply.code(404).send({ error: 'Unknown connector' })
    if (AGENT_SANDBOX && [...maskedVars().keys()].some((k) => k.startsWith(`${conn.id}/`))) {
      return reply.code(403).send({ error: 'This connector\'s secrets are masked: only the user changes it, in Settings → Connectors.' })
    }
    try {
      const updated = agentUpdateConnector(conn.id, (req.body ?? {}) as AgentConnectorInput)!
      console.log(`[internal] connector "${conn.id}" changed by the agent`)
      return {
        id: updated.id,
        fields: updated.fields.map(({ key, label }) => ({ key, label })),
        proxy: updated.proxy ?? null,
      }
    } catch (err: any) {
      return reply.code(conn.hideValues || (SECRETS_SWAP && holdsSecret(conn)) ? 403 : 400).send({ error: err?.message ?? 'Invalid change' })
    }
  })

}
