import { createContext } from 'react'
import type { Conversation, ReplyTo } from '../api'

/** The kind of routine that runs in a conversation, if one does. */
export function routineKindOf(conv: Conversation | undefined): 'cron' | 'webhook' | null {
  const of = conv?.thread_of
  return of?.startsWith('cron:') ? 'cron' : of?.startsWith('webhook:') ? 'webhook' : null
}

/**
 * Whether a run's block should say which routine fired it: not in that
 * routine's own conversation, where it would only repeat the title. A run
 * whose row is gone (the list is capped) is taken for the conversation's own.
 */
export function isForeignRun(conv: Conversation | undefined, sourceId: string | null | undefined): boolean {
  // Its own conversation, or a thread one of its runs opened.
  const own = (conv?.thread_of ?? conv?.routine_of)?.split(':')[1]
  if (!own) return true
  return !!sourceId && sourceId !== own
}

/** `conv` is `ancestorId` itself or sits somewhere under it. */
export function isUnder(conv: Conversation, ancestorId: string, byId: Record<string, Conversation | undefined>): boolean {
  const seen = new Set<string>()
  for (let c: Conversation | undefined = conv; c && !seen.has(c.id); c = c.parent_id ? byId[c.parent_id] : undefined) {
    if (c.id === ancestorId) return true
    seen.add(c.id)
  }
  return false
}

/** Still in its parent's active list: not archived. */
export function isActiveThread(c: Conversation): boolean {
  return !c.archived_at
}

/** How long the Archive keeps a conversation (backend archive.ts). */
export const ARCHIVE_KEEP_DAYS = 7

/** When an archived conversation will be deleted, in words: "in 6 days". */
export function archiveDeadline(archivedAt: number): string {
  const left = Math.ceil((archivedAt + ARCHIVE_KEEP_DAYS * 86400 - Date.now() / 1000) / 86400)
  return left <= 0 ? 'within the hour' : `in ${left} day${left > 1 ? 's' : ''}`
}

// The threads open as tabs beside each chat, kept per device like the pane
// view: what was left open is still there on return.
const TABS_KEY = 'thread-tabs'
const MAX_CHATS = 200

function loadTabs(): Record<string, string[]> {
  try {
    return JSON.parse(localStorage.getItem(TABS_KEY) || '{}') as Record<string, string[]>
  } catch {
    return {}
  }
}

export function readThreadTabs(chatId: string): string[] {
  return loadTabs()[chatId] ?? []
}

export function saveThreadTabs(chatId: string, ids: string[]) {
  const all = loadTabs()
  delete all[chatId]
  if (ids.length) all[chatId] = ids
  const keys = Object.keys(all)
  for (const k of keys.slice(0, Math.max(0, keys.length - MAX_CHATS))) delete all[k]
  try {
    localStorage.setItem(TABS_KEY, JSON.stringify(all))
  } catch {
    /* site data blocked — tabs just won't persist */
  }
}

const LEADING_EMOJI = /^(?:\p{Extended_Pictographic}|\p{Regional_Indicator}|️|‍)+\s*/u

/**
 * A thread's title as listed under its chat: without the emoji older threads
 * were given — the # in front marks it, and an emoji makes a row read as a
 * chat of its own.
 */
export function threadTitle(title: string): string {
  return title.replace(LEADING_EMOJI, '').trim() || title
}

/**
 * How a thread shown beside its chat asks the chat for more side chats.
 * Threads go one level deep, so a side chat started from a thread is its
 * chat's: it opens as another tab of the same side pane, and a thread's
 * "started from" link opens the thread it came from there too.
 */
export interface ThreadOpener {
  /** A new side chat started from `sourceId` (a thread, or the chat itself), on a passage or blank. */
  openNew: (sourceId: string, quote: ReplyTo | null) => void
  /** Show an existing thread of the chat. */
  open: (id: string) => void
}
export const ThreadOpenerContext = createContext<ThreadOpener | null>(null)
