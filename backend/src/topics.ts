// Categories (sections) and their optional brief.
//
// A section groups chats in the sidebar. It may carry a brief, written by the
// person: what the category is about and how to work in it. Every chat filed
// under it starts from that brief, and every routine posting into one of its
// chats runs with it. Jarvis does not rewrite it on its own — a subject that
// needs a memory kept for it is a dossier (dossiers.ts).
//
// Injection: the brief goes into the prompt of a chat's first turn, and again
// whenever it has been rewritten since (topicContextFor).

import { getDb, uuid } from './db.js'
import { listTopicDocs } from './tabs.js'
import { config } from './config.js'
import { emitGlobalEvent } from './sse.js'
import type { ConvRow, SectionRow } from './types.js'

/** Longer than this and the brief is a document, not a brief. */
export const MAX_CONTEXT_CHARS = 8000

export function getSection(id: string): SectionRow | undefined {
  return getDb().prepare('SELECT * FROM sections WHERE id = ?').get(id) as SectionRow | undefined
}

/**
 * Rewrite a topic's context. Stamps `context_updated_at` so chats whose
 * session already holds the old text get the new one on their next turn, and
 * nudges every open screen (the topic page, the sidebar) to refetch.
 */
export function setSectionContext(id: string, context: string): SectionRow | undefined {
  const clean = context.replace(/\r\n/g, '\n').trim().slice(0, MAX_CONTEXT_CHARS)
  const result = getDb()
    .prepare('UPDATE sections SET context = ?, context_updated_at = unixepoch() WHERE id = ?')
    .run(clean, id)
  if (result.changes === 0) return undefined
  emitGlobalEvent({ type: 'sections' })
  return getSection(id)
}

/**
 * The topic brief to put in front of this turn's prompt, or null when the
 * session already has it.
 *
 * "Already has it" is judged from what the session can remember: a fresh
 * session (no id yet, or an isolated run's throwaway one) has nothing, and a
 * warm one has whatever was injected before the brief was last rewritten.
 * The stamp is written here, on the same tick as the decision, so two turns
 * sent back to back don't both carry it.
 */
export function topicContextFor(conv: ConvRow, opts: { freshSession?: boolean } = {}): string | null {
  if (!conv.section_id) return null
  const section = getSection(conv.section_id)
  if (!section || section.brief_hidden) return null
  const brief = section.context.trim()
  const docs = listTopicDocs(section.id)
  if (!brief && !docs.length) return null
  const fresh = opts.freshSession || !conv.claude_session_id
  const changed = Math.max(section.context_updated_at ?? 0, section.docs_updated_at ?? 0) > (conv.topic_context_at ?? 0)
  if (!fresh && !changed) return null
  getDb()
    .prepare('UPDATE conversations SET topic_context_at = unixepoch() WHERE id = ?')
    .run(conv.id)
  return [
    '<article data-jarvis="topic-context">',
    ...(brief
      ? [
          `This chat is filed under the category "${section.name}". Its brief, written by the person and shared by every chat of the category:`,
          '',
          brief,
          '',
          'It is the person\'s text: change it only when they ask (the `topic` skill). Do not repeat it back to them.',
        ]
      : [`This chat is filed under the category "${section.name}".`]),
    ...(docs.length
      ? [
          '',
          "Documents pinned to the category — open beside every chat of it, as tabs. Read them when the task touches what they cover; edit the file itself and every chat's tab follows:",
          ...docs.map((d) => `- ${d.title}: ${d.kind === 'doc' ? d.target.replace(config.workspaceDir, '/jarvis/agent/workspace') : d.target}`),
        ]
      : []),
    '</article>',
  ].join('\n')
}

/** The conversations filed under a topic, most recent first. */
export function topicConversations(sectionId: string): Pick<ConvRow, 'id' | 'title' | 'updated_at'>[] {
  return getDb()
    .prepare('SELECT id, title, updated_at FROM conversations WHERE section_id = ? ORDER BY updated_at DESC')
    .all(sectionId) as Pick<ConvRow, 'id' | 'title' | 'updated_at'>[]
}
