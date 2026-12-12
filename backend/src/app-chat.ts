import { mkdirSync } from 'fs'
import { join } from 'path'
import { getDb } from './db.js'
import { emitGlobalEvent } from './sse.js'
import { chatOf } from './threads.js'

// An app belongs to a chat at the top. A side chat can build or change one,
// but the app is its chat's: drawn in the chat's side pane, a tab beside the
// side chat, never inside the side chat (it has no pane of its own). So what
// is asked of a side chat's app — register, refresh, badge, delete — is asked
// of its chat's, and a side chat never gets an `app_path` of its own.

/** The chat whose app a conversation works on: itself at the top, its chat for a side chat. */
export const appChatOf = (conversationId: string): string | null => chatOf(conversationId)

/**
 * Give the conversation's chat an app, or find the one it has: its folder is
 * made if missing. A chat that has an app keeps its path — some have a name
 * (`apps/todos`). Null when the conversation does not exist.
 */
export function registerApp(
  conversationId: string,
  workspaceDir: string,
): { conversation_id: string; app_path: string; path: string } | null {
  const chat = appChatOf(conversationId)
  if (!chat) return null
  const row = getDb().prepare('SELECT app_path FROM conversations WHERE id = ?').get(chat) as { app_path: string | null }
  const appPath = row.app_path ?? `apps/${chat}`
  const path = join(workspaceDir, appPath)
  mkdirSync(path, { recursive: true })
  if (!row.app_path) {
    getDb().prepare('UPDATE conversations SET app_path = ? WHERE id = ?').run(appPath, chat)
    emitGlobalEvent({ type: 'conversation_changed', conversation_id: chat })
  }
  return { conversation_id: chat, app_path: appPath, path }
}
