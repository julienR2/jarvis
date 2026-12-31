/**
 * Finding where something was said. Two callers: the agent (`/internal/search`),
 * which never sees private chats (private.ts), and the person's own search
 * (`/api/search`, the Ctrl K box), which does: they are the person's.
 */
import { getDb } from './db.js'
import { privateSql } from './private.js'

export const likeOf = (q: string) => `%${q.replace(/[\\%_]/g, (c) => '\\' + c)}%`

export interface MessageHit {
  conversation_id: string
  title: string
  parent_id: string | null
  topic: string | null
  role: string
  at: string
  snippet: string
}

/** The text of every message (an answer's final text, not its step log), newest first. */
export function searchMessages(q: string, { limit, scope = null, forAgent }: { limit: number; scope?: string | null; forAgent: boolean }): MessageHit[] {
  const rows = getDb()
    .prepare(
      `SELECT m.conversation_id, c.title, c.parent_id, s.name AS topic, m.role, m.created_at,
              CASE WHEN m.role = 'assistant' AND m.result IS NOT NULL THEN m.result ELSE m.content END AS text
         FROM messages m
         JOIN conversations c ON c.id = m.conversation_id
         LEFT JOIN sections s ON s.id = c.section_id
        WHERE m.type IS NULL
          AND ${forAgent ? `NOT ${privateSql('c')}` : 'c.hidden = 0 AND c.run_pending = 0'}
          AND (@scope IS NULL OR m.conversation_id = @scope)
          AND CASE WHEN m.role = 'assistant' AND m.result IS NOT NULL THEN m.result ELSE m.content END LIKE @like ESCAPE '\\'
        ORDER BY m.created_at DESC LIMIT @limit`,
    )
    .all({ scope, like: likeOf(q), limit }) as { conversation_id: string; title: string; parent_id: string | null; topic: string | null; role: string; created_at: number; text: string }[]

  // A window around the first hit, so the result says why it matched.
  const needle = q.toLowerCase()
  return rows.map(({ text, created_at, ...r }) => {
    const at = Math.max(text.toLowerCase().indexOf(needle), 0)
    const start = Math.max(at - 120, 0)
    const snippet = (start > 0 ? '…' : '') + text.slice(start, at + needle.length + 200).replace(/\s+/g, ' ').trim() + (at + needle.length + 200 < text.length ? '…' : '')
    return { ...r, at: new Date(created_at * 1000).toISOString(), snippet }
  })
}

export interface DocHit {
  id: string
  title: string
  kind: 'doc' | 'link'
  /** Where it opens: the chat it is a tab of, or the category it is pinned to. */
  conversation_id: string | null
  section_id: string | null
  /** That chat's or category's name. */
  home: string
}

/** The documents and links kept beside chats and pinned to categories, by title. */
export function searchDocs(q: string, limit: number): DocHit[] {
  return getDb()
    .prepare(
      `SELECT t.id, t.title, t.kind, t.conversation_id, NULL AS section_id, c.title AS home, t.created_at AS created_at
         FROM conversation_tabs t JOIN conversations c ON c.id = t.conversation_id
        WHERE t.title LIKE @like ESCAPE '\\' AND c.hidden = 0 AND c.run_pending = 0
       UNION ALL
       SELECT d.id, d.title, d.kind, NULL, d.section_id, s.name, d.created_at
         FROM section_docs d JOIN sections s ON s.id = d.section_id
        WHERE d.title LIKE @like ESCAPE '\\'
        ORDER BY created_at DESC LIMIT @limit`,
    )
    .all({ like: likeOf(q), limit })
    .map(({ created_at: _, ...d }: any) => d) as DocHit[]
}
