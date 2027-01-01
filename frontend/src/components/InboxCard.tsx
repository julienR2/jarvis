import { useEffect, useMemo, useState } from 'react'
import { Check, ChevronDown, Hash, Loader2, MessageSquare, RotateCcw, Square } from 'lucide-react'
import {
  api,
  pendingQuestionOf,
  questionsOf,
  reviewOf,
  type Conversation,
  type Message,
  type RunListItem,
} from '../api'
import AnswerCard, { answerFromComposer } from './AnswerCard'
import ChatInput, { type VoiceExtras } from './ChatInput'
import { hasDraft, settleUploads, spoken, useDrafts } from '../lib/drafts'
import { splitEmoji } from '../lib/emoji'
import { plainText, type InboxReason } from '../lib/inbox'
import { dayLabel, formatTime, startOfToday } from '../lib/runs'
import MessageBubble from './MessageBubble'
import RunBlock from './RunBlock'
import { useChatStore } from '../stores/chatStore'
import { dropQuietRuns, groupMessagesByDay } from '../lib/transcript'
import { isForeignRun, threadTitle } from '../lib/threads'
import type { Recording } from '../lib/dictation'

/**
 * One chat with something new, on Today: its name, where it lives, and a line
 * or two of what is new. The name opens the chat; the arrow reads it here,
 * drawn with the chat's own components, with a composer to reply. What waits
 * on you is answered without unfolding: a question's options, Approve / Deny
 * for a tool call, Retry for a failed run. Reading here marks nothing: the row
 * leaves when you mark it read (✓), open the chat, or answer.
 */
export default function InboxCard({
  conversation,
  runs,
  failed,
  reason,
  at,
  onOpen,
  onRead,
  onRetry,
  onStop,
}: {
  conversation: Conversation
  /** This chat's recent runs — provenance for its run blocks, and its state. */
  runs: RunListItem[]
  /** A run that failed and nothing has fixed since. */
  failed?: { run: RunListItem; attempts: number }
  reason: InboxReason
  /** When its newest news landed. */
  at: number
  onOpen: () => void
  onRead: () => void
  onRetry?: (run: RunListItem) => Promise<void>
  onStop?: (run: RunListItem) => Promise<void>
}) {
  // A reply begun here and left unsent is not hidden behind the arrow.
  const [open, setOpen] = useState(() => hasDraft(useDrafts.getState()[conversation.id]))
  const [page, setPage] = useState<Message[] | null>(null)
  const [hasMore, setHasMore] = useState(false)
  // How many read messages to show above the new ones ("Show earlier").
  const [earlier, setEarlier] = useState(0)
  const [busy, setBusy] = useState(false)

  const pending = pendingQuestionOf(conversation)
  const isQuestion = !!pending && (questionsOf(pending).length > 0 || !!reviewOf(pending))
  const waitingRun = runs.find((r) => r.status === 'needs_you')
  const runningRun = runs.find((r) => r.status === 'running')
  const readAt = conversation.last_read_at ?? 0

  // The newest page, fetched without marking anything read (the chat's own GET
  // would). Refetched when the chat moves: a new answer, a new question.
  useEffect(() => {
    let alive = true
    api.getMessages(conversation.id, 30)
      .then((p) => { if (alive) { setPage(p.messages); setHasMore(p.has_more) } })
      .catch(() => { if (alive) setPage([]) })
    return () => { alive = false }
  }, [conversation.id, conversation.updated_at, conversation.unread_count, conversation.pending_question])

  const all = page ?? []
  const firstNewIdx = all.findIndex((m) => m.created_at > readAt)
  const newMessages = firstNewIdx >= 0 ? all.slice(firstNewIdx) : []
  const readBefore = firstNewIdx >= 0 ? all.slice(0, firstNewIdx) : all
  const shown = [...readBefore.slice(Math.max(0, readBefore.length - earlier)), ...newMessages]
  const canShowEarlier = earlier < readBefore.length || hasMore

  async function showEarlier() {
    if (earlier < readBefore.length) {
      setEarlier((n) => Math.min(readBefore.length, n + 6))
      return
    }
    if (!hasMore || all.length === 0) return
    const older = await api.getOlderMessages(conversation.id, all[0].seq, 20)
    setPage([...older.messages, ...all])
    setHasMore(older.has_more)
    setEarlier((n) => n + older.messages.length)
  }

  const runsById = useMemo(() => new Map(runs.map((r) => [r.id, r])), [runs])
  const items = useMemo(() => dropQuietRuns(groupMessagesByDay(shown, null), runsById), [shown, runsById])

  const parent = useChatStore((s) => (conversation.parent_id ? s.conversations[conversation.parent_id] : undefined))
  const section = useChatStore((s) => s.sections.find((x) => x.id === (parent ?? conversation).section_id))
  const [emoji, name] = splitEmoji(conversation.title)
  const [parentEmoji, parentName] = splitEmoji(parent?.title ?? '')
  const title = parent ? threadTitle(conversation.title) : name
  // The end of the news: what a long exchange came to.
  const latest = [...newMessages].reverse().find((m) => m.role === 'assistant')
  const preview = failed ? failed.run.error ?? 'The run failed.' : plainText(latest?.result ?? (latest?.type === 'error' ? latest.content : ''))
  const newCount = conversation.unread_count ?? 0

  const status = failed ? 'error' : waitingRun || pending ? 'needs_you' : runningRun ? 'running' : reason

  async function answer(text: string, attachments: Parameters<typeof answerFromComposer>[3], answers?: Record<string, string>) {
    if (pending) await answerFromComposer(conversation.id, pending, text, attachments, answers)
  }
  async function answerAudio(recording: Recording, { text, files }: VoiceExtras) {
    if (!pending) return
    const [{ transcript }, attachments] = await Promise.all([api.transcribeAudio(recording), settleUploads(files)])
    const words = spoken(text, transcript)
    if (words || attachments.length) await answerFromComposer(conversation.id, pending, words, attachments)
  }
  // A plain reply: sent, and the chat counts as read — the answer coming back
  // brings the card back with it.
  async function reply(text: string, attachments: Parameters<typeof answerFromComposer>[3]) {
    await api.sendMessage(conversation.id, text, attachments.length ? attachments : undefined)
    useChatStore.getState().markRead(conversation.id)
  }
  async function replyAudio(recording: Recording, { text, files }: VoiceExtras) {
    await api.sendAudio(conversation.id, recording, { text, attachments: await settleUploads(files) })
    useChatStore.getState().markRead(conversation.id)
  }
  async function act(fn?: (run: RunListItem) => Promise<void>, run?: RunListItem) {
    if (!fn || !run) return
    setBusy(true)
    try { await fn(run) } finally { setBusy(false) }
  }

  const button = 'inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs transition-colors disabled:opacity-50'
  const iconButton = 'rounded-lg p-1.5 text-text-muted transition-colors hover:bg-surface2 hover:text-text-primary'
  return (
    <div
      className='border-b border-border/70 pb-3'
      data-testid='today-row'
      data-status={status}
      data-reason={reason}
    >
      {/* Sticky while the row scrolls by: a long answer keeps its name and ✓ in reach. */}
      <div className={`sticky top-0 z-10 flex items-center gap-2 bg-bg pt-2.5 ${open ? 'pb-1.5' : ''}`} data-testid='today-row-head'>
        <span className='flex w-6 shrink-0 justify-center text-base leading-none text-text-muted'>
          {emoji || parentEmoji || (parent ? <Hash size={14} /> : <MessageSquare size={14} />)}
        </span>
        <button onClick={onOpen} aria-label={`Open ${conversation.title}`} className='group flex min-w-0 flex-1 items-baseline gap-2 text-left'>
          <span className='max-w-[75%] shrink-0 truncate text-sm font-semibold text-text-primary transition-colors group-hover:text-accent'>{title}</span>
          <span className='min-w-0 truncate text-[12.5px] text-text-muted'>{parent ? parentName : section && splitEmoji(section.name)[1]}</span>
        </button>
        <span className='flex shrink-0 items-center gap-0.5'>
          {newCount > 1 && <span className='mr-1.5 text-xs text-text-muted' data-testid='today-row-count'>{newCount} messages</span>}
          <span className='mr-1 whitespace-nowrap text-xs tabular-nums text-text-muted'>{at >= startOfToday() ? formatTime(at) : dayLabel(new Date(at * 1000))}</span>
          <button
            onClick={() => setOpen((v) => !v)}
            aria-expanded={open}
            aria-label={open ? 'Fold' : 'Read here'}
            title={open ? 'Fold' : 'Read and reply here'}
            className={iconButton}
          >
            <ChevronDown size={14} className={`transition-transform ${open ? 'rotate-180' : ''}`} />
          </button>
          <button onClick={onRead} aria-label={`Mark ${conversation.title} as read`} title='Mark as read' className={iconButton}>
            <Check size={14} />
          </button>
        </span>
      </div>

      {/* Folded, under its name; unfolded, the whole width, as in the chat. */}
      <div className={open ? '' : 'pl-8'}>
        {/* A failure's error stays as the news even unfolded, when the run wrote nothing. */}
        {preview && (failed ? (
          <p className='line-clamp-3 whitespace-pre-wrap text-[13.5px] text-danger' data-testid='inbox-error'>{preview}</p>
        ) : !open && !pending && (
          <p onClick={onOpen} className='line-clamp-2 cursor-pointer text-[13.5px] leading-normal text-text-secondary' data-testid='today-row-preview'>{preview}</p>
        ))}

        {((failed && onRetry) || (runningRun && onStop)) && (
          <div className='mt-2 flex gap-1.5'>
            {failed && onRetry && (
              <button onClick={() => act(onRetry, failed.run)} disabled={busy} className={`${button} bg-accent font-medium text-white hover:bg-accent-hover`}>
                {busy ? <Loader2 size={12} className='animate-spin' /> : <RotateCcw size={12} />} Retry
              </button>
            )}
            {runningRun && onStop && (
              <button onClick={() => act(onStop, runningRun)} disabled={busy} className={`${button} border border-border text-text-secondary hover:bg-surface2 hover:text-text-primary`}>
                <Square size={10} fill='currentColor' /> Stop
              </button>
            )}
          </div>
        )}

        {/* What is new, drawn as the chat draws it. */}
        {open && (shown.length > 0 || canShowEarlier || page === null) && (
          <div className='pt-3' data-testid='inbox-messages'>
            {canShowEarlier && (
              <div className='mb-2 flex justify-center'>
                <button onClick={showEarlier} className='inline-flex items-center gap-1 text-[11.5px] text-text-muted transition-colors hover:text-text-primary'>
                  <ChevronDown size={11} className='rotate-180' /> Show earlier
                </button>
              </div>
            )}
            {page === null ? (
              <div className='flex justify-center py-3'><Loader2 size={14} className='animate-spin text-text-muted' /></div>
            ) : (
              items.map((item) =>
                item.type === 'separator' ? (
                  // "Today" goes without saying on Today; older days are worth a label.
                  item.label === 'Today' ? null : (
                    <div key={item.key} className='my-2 text-center text-[11px] text-text-muted'>{item.label}</div>
                  )
                ) : item.type === 'unread' ? null : item.type === 'runBlock' ? (
                  <RunBlock key={item.key} runId={item.runId} run={runsById.get(item.runId)} msgs={item.msgs} live={false} foreign={isForeignRun(conversation, runsById.get(item.runId)?.source_id)} />
                ) : (
                  <MessageBubble key={item.msg.id} msg={item.msg} />
                ),
              )
            )}
          </div>
        )}

        {/* The way to act, in place: the chat's own composer. */}
        {(open || pending) && (
          <div className='mt-2'>
            {isQuestion ? (
              <ChatInput onSend={answer} onSendAudio={answerAudio} onCancel={() => {}} isProcessing={false} conversationId={conversation.id} question={pending!} compact />
            ) : pending ? (
              <AnswerCard conversationId={conversation.id} question={pending} />
            ) : (
              <ChatInput onSend={reply} onSendAudio={replyAudio} onCancel={() => {}} isProcessing={!!runningRun} conversationId={conversation.id} placeholder='Reply…' compact />
            )}
          </div>
        )}
      </div>
    </div>
  )
}
