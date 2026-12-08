import { getDb } from './db.js'
import { processMessage, type Attachment } from './routes/conversations.js'
import { startRun } from './runs.js'
import { titleRunThread } from './titles.js'
import { ensureThread, revealRunThread, runTarget, threadNotifyOf } from './threads.js'
import { unarchiveConversation } from './archive.js'
import type { ConvRow, WebhookRow } from './types.js'

/** The key a call names its thread by: `thread_key` in its payload. */
function threadKeyOf(payload: unknown): string | null {
  const key = payload && typeof payload === 'object' ? (payload as Record<string, unknown>).thread_key : undefined
  return typeof key === 'string' && key.trim() ? key.trim().slice(0, 200) : null
}

/**
 * Where a call runs (threads.ts runTarget): the routine's own conversation, or
 * a thread of its own under its chat — the one its `thread_key` opened before,
 * when a call names one (a reply in the same email exchange).
 */
function fireTarget(entry: WebhookRow, payload: unknown): { conv: ConvRow; resume: boolean } {
  const home = ensureThread('webhooks', entry, threadNotifyOf(entry.notify))
  return runTarget('webhooks', entry, home, threadKeyOf(payload), unarchiveConversation)
}

/**
 * `show`: someone asked for this run and will want to watch it (a chat
 * handing an item over on the person's word) — its thread shows under its
 * chat at once, titled, instead of once it has something to say.
 */
export function fireWebhook(entry: WebhookRow, payload?: unknown, opts: { show?: boolean } = {}): void {
  console.log(`[webhook] firing "${entry.name}"${opts.show ? ' (shown)' : ''}`)
  _fireWebhook(entry, payload, false, undefined, opts.show)
}

/** What the share sheet hands a webhook: the shared text and link, and files already uploaded into its thread. */
export interface SharedContent {
  title?: string
  text?: string
  url?: string
  attachments?: Attachment[]
}

/**
 * Fire a webhook from the share sheet. The shared content is the run's own
 * message — text in the bubble, files as its attachments — so the thread shows
 * what was sent, unlike a payload from outside, which only the prompt sees.
 */
export function fireWebhookShare(entry: WebhookRow, shared: SharedContent): string {
  console.log(`[webhook] firing "${entry.name}" from the share sheet`)
  return _fireWebhook(entry, undefined, false, shared).conversationId
}

export function fireWebhookSync(entry: WebhookRow, payload?: unknown): Promise<string> {
  console.log(`[webhook] firing sync "${entry.name}"`)
  return _fireWebhook(entry, payload, true).done!
}

function _fireWebhook(
  entry: WebhookRow,
  payload?: unknown,
  sync?: boolean,
  shared?: SharedContent,
  show?: boolean,
): { conversationId: string; done?: Promise<string> } {
  getDb()
    .prepare('UPDATE webhooks SET last_run = unixepoch() WHERE id = ?')
    .run(entry.id)

  const { conv: thread, resume } = fireTarget(entry, payload)
  const conversationId = thread.id

  let prompt = entry.prompt
  if (payload !== undefined && payload !== null) {
    prompt += `\n\nWebhook payload:\n${JSON.stringify(payload, null, 2)}`
  }

  const sharedText = shared ? [shared.title, shared.text, shared.url].filter((x) => x?.trim()).join('\n') : ''
  if (sharedText) prompt += `\n\nShared content:\n${sharedText}`
  const attachments = shared?.attachments ?? []

  // Extract display message from payload if user_message_key is set
  const userMessageKey = entry.user_message_key
  let displayMessage: string | undefined
  if (shared) {
    displayMessage = sharedText
  } else if (userMessageKey && payload && typeof payload === 'object') {
    const val = (payload as Record<string, unknown>)[userMessageKey]
    if (typeof val === 'string' && val.trim()) {
      displayMessage = val.trim()
    }
  }

  // A run that opens with the person's own message (a share, a dictated
  // note) answers them, so it is never quiet: its thread shows from the start
  // — they are usually sent straight to it.
  if (shared || displayMessage || show) revealRunThread(conversationId)

  // See crons.ts: a fresh session per trigger, in the routine's thread.
  const runKey = `hook-${entry.id}-${Date.now()}`

  // Two fires of the same webhook land two runs in the same thread, in
  // parallel and by design. That only stays legible because each carries its
  // own id — the messages it writes are stamped with it, and Stop targets one
  // run rather than "whatever is running here".
  const run = startRun({
    kind: 'webhook',
    sourceId: entry.id,
    sourceName: entry.name,
    conversationId,
    runKey,
    trigger: prompt,
  })
  // Shown from the start: titled from what it was sent, not after its turn.
  if (show) void titleRunThread(conversationId)

  const recordDone = (text: string) => {
    getDb()
      .prepare('UPDATE webhooks SET last_result = ? WHERE id = ?')
      .run(text, entry.id)
  }

  const msgOptions = {
    // A share always shows its message: the files are on it, even with no text.
    skipUserMessage: !shared && !displayMessage,
    userMessageOverride: displayMessage,
    model: entry.model ?? undefined,
    effort: entry.effort,
    runKey,
    runId: run.id,
    routine: { name: entry.name, id: entry.id, kind: 'webhook' as const },
    resumeSession: resume,
  }

  const donePromise = sync
    ? new Promise<string>((resolve, reject) => {
        const timeout = setTimeout(() => {
          // The caller gets an error, but the run itself is still going — the
          // timeout is on the HTTP response, not on the work. Leaving it
          // `running` is correct: it is, and it is still stoppable.
          reject(new Error('Webhook response timeout'))
        }, 120_000)
        processMessage(conversationId, thread, prompt, attachments, {
          ...msgOptions,
          onDone: (text) => {
            clearTimeout(timeout)
            recordDone(text)
            resolve(text)
          },
        })
      })
    : undefined

  if (!sync) {
    processMessage(conversationId, thread, prompt, attachments, {
      ...msgOptions,
      onDone: recordDone,
    })
  }

  return { conversationId, done: donePromise }
}
