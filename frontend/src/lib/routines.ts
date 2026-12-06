import { api, type Cron, type CronInput, type Effort, type Webhook, type WebhookInput } from '../api'
import { useChatStore } from '../stores/chatStore'
import type { NewRoutine } from '../components/RoutineStrip'

/**
 * A routine is a saved prompt Jarvis runs without you: on a schedule, or when
 * something calls its link. Under the hood still two rows (a cron, a webhook);
 * to the person, one thing — a thread that runs by itself.
 */
export type Routine =
  | { kind: 'cron'; row: Cron }
  | { kind: 'webhook'; row: Webhook }

export type RoutineKind = Routine['kind']

/** The public URL a webhook routine answers to. The token is the secret. */
export function webhookUrl(token: string): string {
  return `${window.location.origin}/api/hooks/${token}/trigger`
}

export const ROUTINE_CHANGED_EVENT = 'jarvis:routine-changed'

/** Where a routine is seen and edited: its own chat (settings open, if asked), or the Routines page. */
export function routinePath(r: Routine, open = true): string {
  // Under a chat its conversation only holds its settings: they open on the Routines page.
  if (r.row.conversation_id || !r.row.thread_id) return `/routines?edit=${r.row.id}`
  return `/c/${r.row.thread_id}${open ? '?routine=open' : ''}`
}

export async function listRoutines(): Promise<Routine[]> {
  const [crons, hooks] = await Promise.all([api.getCrons(), api.getWebhooks()])
  const all: Routine[] = [
    ...crons.map((row): Routine => ({ kind: 'cron', row })),
    ...hooks.map((row): Routine => ({ kind: 'webhook', row })),
  ]
  return all.sort((a, b) => a.row.name.localeCompare(b.row.name))
}

/** A thread's routine, from its `thread_of` (`cron:<id>` / `webhook:<id>`). */
export async function routineOf(threadOf: string): Promise<Routine | null> {
  const [kind, id] = threadOf.split(':') as [RoutineKind, string]
  if (kind === 'cron') {
    const row = (await api.getCrons()).find((c) => c.id === id)
    return row ? { kind, row } : null
  }
  const row = (await api.getWebhooks()).find((h) => h.id === id)
  return row ? { kind: 'webhook', row } : null
}

export function updateRoutine(r: Routine, patch: Partial<CronInput & WebhookInput>): Promise<Cron | Webhook> {
  if (r.kind === 'cron') {
    const { thread_per_fire: _perFire, ...cron } = patch
    return api.updateCron(r.row.id, cron)
  }
  const { schedule: _schedule, once: _once, ...rest } = patch
  return api.updateWebhook(r.row.id, rest)
}

/**
 * Create a routine from the composer (RoutineStrip). A routine belongs to a
 * chat: its runs that have something to say become threads there, and it has
 * no conversation of its own to show. Started in a chat (or one of its
 * threads), it is that chat's; from Today, a new chat named after it is made
 * for it. Answers with the chat.
 */
export async function createRoutine(
  r: NewRoutine,
  where: { chatId?: string | null; model?: string; effort?: Effort },
): Promise<string> {
  const chatId = where.chatId ?? (await api.createConversation(r.name)).id
  const common = {
    name: r.name,
    prompt: r.prompt,
    model: where.model,
    effort: where.effort,
    conversation_id: chatId,
  }
  if (r.kind === 'cron') await api.createCron({ ...common, schedule: r.schedule })
  else await api.createWebhook({ ...common, thread_per_fire: r.thread_per_fire })
  await useChatStore.getState().loadConversations()
  window.__jarvisToast?.info(r.kind === 'cron'
    ? `${r.name} is set. What its runs have to say comes here as threads; its settings are under Routines, in the # list.`
    : `${r.name} is set. Its link and settings are under Routines, in the # list.`)
  return chatId
}
