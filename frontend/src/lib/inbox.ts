import { useMemo } from 'react'
import { pendingQuestionOf, type Conversation, type RunListItem } from '../api'
import { useChatStore } from '../stores/chatStore'
import { useRecentRuns } from './runs'

/** Why a chat is on Today: it waits on you, it was worth a notification, or it merely has unread answers. */
export type InboxReason = 'action' | 'notified' | 'unread'

/** What Today lists, the sidebar counts and marks. `runs` is null until the runs feed has loaded. */
export function useInbox() {
  const conversations = useChatStore((s) => s.conversations)
  const { runs, error } = useRecentRuns()
  const entries = useMemo(() => buildInbox(Object.values(conversations), runs ?? []), [conversations, runs])
  return { entries, runs, error }
}

/** Markdown boiled down to a line or two of plain text, for a preview. */
export function plainText(markdown: string): string {
  return markdown
    .slice(0, 2000)
    .replace(/```[\s\S]*?(```|$)/g, ' ')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^\s*\|?[\s:|-]*-{3,}[\s:|-]*$/gm, ' ') // rules, and a table's second row
    .replace(/^\s*(?:#{1,6}|>|[-*+]|\d+\.)\s+/gm, '')
    .replace(/\*\*|__|`/g, '')
    .replace(/\s*\|\s*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

export interface InboxEntry {
  conv: Conversation
  reason: InboxReason
  runs: RunListItem[]
  failed?: { run: RunListItem; attempts: number }
  /** When its newest news landed — the order within a group. */
  at: number
}

const RANK: Record<InboxReason, number> = { action: 0, notified: 1, unread: 2 }

/**
 * Which chats have something new, and in what order. A chat waits on you when
 * Jarvis asked a question or wants an approval, or when one of its routines
 * failed and nothing has succeeded since (repeats of the same routine count as
 * attempts; a put-away failure no longer counts). It was worth a notification
 * when a push went out after it was last read. Otherwise it merely has unread
 * answers.
 */
function buildInbox(conversations: Conversation[], runs: RunListItem[]): InboxEntry[] {
  // A run is news in the conversation its routine runs in, wherever that hangs.
  const home = (r: RunListItem) => r.conversation_id
  const byConv = new Map<string, RunListItem[]>()
  for (const r of runs) {
    const list = byConv.get(home(r)) ?? []
    list.push(r)
    byConv.set(home(r), list)
  }

  const failedByConv = new Map<string, { run: RunListItem; attempts: number }>()
  const seen = new Set<string>()
  for (const run of runs) {
    if (run.status !== 'error' || run.dismissed) continue
    const key = run.source_id ?? run.id
    if (seen.has(key)) continue
    seen.add(key)
    const later = runs.some((r) => r.source_id && r.source_id === run.source_id && r.status === 'done' && r.started_at > run.started_at)
    if (later) continue
    const attempts = runs.filter((r) => r.status === 'error' && (r.source_id ?? r.id) === key).length
    if (!failedByConv.has(home(run))) failedByConv.set(home(run), { run, attempts })
  }

  const entries: InboxEntry[] = []
  for (const conv of conversations) {
    if (conv.archived_at) continue
    const convRuns = byConv.get(conv.id) ?? []
    const pending = pendingQuestionOf(conv)
    const failed = failedByConv.get(conv.id)
    const waiting = convRuns.some((r) => r.status === 'needs_you')
    const unread = (conv.unread_count ?? 0) > 0
    const notified = unread && (conv.notified_at ?? 0) > (conv.last_read_at ?? 0)
    const reason: InboxReason | null =
      pending || failed || waiting ? 'action' : notified ? 'notified' : unread ? 'unread' : null
    if (!reason) continue
    entries.push({
      conv,
      reason,
      runs: convRuns,
      failed,
      at: Math.max(conv.updated_at, failed?.run.started_at ?? 0),
    })
  }
  return entries.sort((a, b) => RANK[a.reason] - RANK[b.reason] || b.at - a.at)
}
