/**
 * Private conversations: old chats a local model once answered in.
 *
 * Jarvis used to offer models served on this machine, and promised that what
 * was said to one never left it. Local models are gone, so no chat becomes
 * private any more, but the promise holds for what was already said: the agent
 * can't see these chats. They are missing from its conversation list, search
 * and read-back API (routes/internal.ts), from the dossier tidy-up, from the
 * activity digests other chats' prompts carry (threads.ts) and from generated
 * titles, and their old files stay outside its workspace (routes/uploads.ts).
 *
 * The mark is the model recorded on the messages, `local:<name>`. The person
 * still reads them like any chat, and can go on in one: that runs on an
 * ordinary model, which is not given what was said before.
 */
import { getDb } from './db.js'

/** SQL condition: conversation row `alias` is private. */
export function privateSql(alias: string): string {
  return `EXISTS (SELECT 1 FROM messages pm WHERE pm.conversation_id = ${alias}.id AND pm.model LIKE 'local:%')`
}

export function isPrivateConversation(id: string): boolean {
  return !!getDb()
    .prepare(`SELECT 1 FROM conversations c WHERE c.id = ? AND ${privateSql('c')}`)
    .get(id)
}
