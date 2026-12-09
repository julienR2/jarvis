import { memo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { AlertCircle, ChevronRight, Loader2, MessageCircleQuestion, Repeat, Settings2, Square } from 'lucide-react'
import { api, type Message, type ReplyTo, type Run } from '../api'
import MessageBubble from './MessageBubble'

/**
 * A cron or webhook's contribution to the transcript, as ordinary messages.
 *
 * A run is not content — the message it produced is. So the run gets one thin
 * line of provenance (what fired, and its state only while that state is
 * news — the time is the message's own, underneath) and its messages render exactly like any other assistant turn: the
 * answer in full, no steps. The routine's own
 * prompt is machinery and stays behind a click.
 *
 * `run` can be missing — the runs list is capped, so an old enough block
 * outlives its row. The block still renders from the messages alone.
 *
 * A run with nothing to report (no notify call, nothing asked) is not in the
 * transcript at all — it is read from its routine's log (RoutineRuns). The one
 * place it is drawn is a conversation that would otherwise be blank (a thread
 * opened for a single call): there it folds to one line — "nothing to
 * report", the gist of what it said — and unfolds to the whole run.
 */
export default memo(RunBlock)

function RunBlock({
  runId,
  run,
  quiet,
  msgs,
  live,
  lastMessageId,
  foreign,
  onMarkUnread,
  onThread,
  modelLabels,
}: {
  runId: string
  run?: Run
  /** It had nothing to report, and is shown all the same: one line until unfolded. */
  quiet?: boolean
  msgs: Message[]
  /** A turn is being written into this block right now. */
  live: boolean
  lastMessageId?: string
  /**
   * The run is not of the routine whose conversation this is — one from
   * before routines had conversations of their own, or a card on Today. It
   * says which routine fired it, and leads to it. In its own routine's
   * conversation the name would only repeat the title: what's left is the
   * state, when it is news, and the prompt.
   */
  foreign?: boolean
  onMarkUnread?: (messageId: string) => void
  /** The same # as any message: a side chat from the run's answer. */
  onThread?: (quote: ReplyTo) => void
  modelLabels?: Map<string, string>
}) {
  const navigate = useNavigate()
  const [open, setOpen] = useState(false)
  // What started the run: the message it opened with (a share, a payload shown
  // as a message), else the trigger recorded with the run. Not a later message
  // of the person's — an answer to the run's question is theirs, shown as such.
  const first = msgs[0]
  const promptMsg = first?.role === 'user' && !(first.metadata ?? '').includes('"answer_to"') ? first : undefined
  const output = msgs.filter((m) => m !== promptMsg)
  const running = run?.status === 'running' || (live && !run)

  if (quiet && !open && !running) {
    const gist = quietGist(run, output)
    return (
      <div className='my-1.5 animate-fade-in' data-testid='quiet-run'>
        <button
          type='button'
          onClick={() => setOpen(true)}
          title='Show what it did'
          className='flex w-full min-w-0 items-center gap-1.5 text-left text-[12px] text-text-muted transition-colors hover:text-text-primary'
        >
          <ChevronRight size={10} className='shrink-0' />
          {foreign && <Repeat size={10} className='shrink-0' />}
          <span className='min-w-0 truncate'>
            {[foreign ? run?.source_name ?? 'automation' : null, 'nothing to report', gist].filter(Boolean).join(' · ')}
          </span>
          {msgs[0]?.created_at && <span className='shrink-0 text-text-muted/60'>{formatClock(msgs[0].created_at)}</span>}
        </button>
      </div>
    )
  }

  const newsworthy = running || (!!run && run.status !== 'done')
  const header = foreign || newsworthy || quiet
  return (
    <div className='my-3 animate-fade-in' data-testid='run-card'>
      {header && (
      <div className='mb-3 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-text-muted'>
        {foreign && (
          <span className='inline-flex items-center gap-1 rounded-full bg-surface2 px-2 py-px font-medium text-text-secondary'>
            <Repeat size={10} />
            {run?.source_name ?? 'automation'}
          </span>
        )}
        {quiet && (
          <button
            type='button'
            onClick={() => setOpen(false)}
            className='inline-flex items-center gap-0.5 transition-colors hover:text-text-primary'
          >
            <ChevronRight size={9} className='rotate-90' />
            nothing to report
          </button>
        )}
        <State run={run} running={running} />
        {run?.source_id && foreign && (
          <button
            type='button'
            onClick={() => navigate(`/routines?edit=${run.source_id}`)}
            title='Open this routine'
            className='rounded p-0.5 transition-colors hover:text-text-primary'
          >
            <Settings2 size={11} />
          </button>
        )}
      </div>
      )}

      {/* What started it, on the person's side: their own message when there
          is one (a share, the watch's text) — the routine's prompt unfolds
          from it — else what the routine sent in their name, folded. */}
      {promptMsg ? (
        <MessageBubble
          msg={promptMsg}
          onThread={onThread}
          runPrompt={run?.has_trigger ? { runId, source: foreign ? run.source_name : null } : undefined}
        />
      ) : run?.has_trigger ? (
        <AutoPrompt
          runId={runId}
          // The chip above already names another routine's run.
          source={foreign ? null : run.source_name}
          sourceId={run.source_id ?? null}
          preview={run.trigger_preview ?? ''}
          at={run.started_at}
        />
      ) : null}

      {output.map((m) => (
        <MessageBubble
          key={m.id}
          msg={m}
          live={live && m.id === lastMessageId}
          modelLabel={modelLabels?.get(m.id)}
          onMarkUnread={onMarkUnread}
          onThread={onThread}
        />
      ))}

      {output.length === 0 && !running && !run?.error && (
        <div className='mb-3 text-[13px] text-text-muted'>No output.</div>
      )}
      {run?.error && (
        <div className='mb-3 flex items-start gap-1.5 text-[13px] text-danger'>
          <AlertCircle size={13} className='mt-0.5 shrink-0' />
          <span className='break-words'>{run.error}</span>
        </div>
      )}
    </div>
  )
}

/** Only states that are news get a word; done is the default and says nothing. */
function State({ run, running }: { run?: Run; running: boolean }) {
  if (running || run?.status === 'running') {
    return <span className='inline-flex items-center gap-1 text-accent'><Loader2 size={10} className='animate-spin' /> running</span>
  }
  switch (run?.status) {
    case 'needs_you':
      return <span className='inline-flex items-center gap-1 text-warning'><MessageCircleQuestion size={10} /> waiting for you</span>
    case 'error':
      return <span className='inline-flex items-center gap-1 text-danger'><AlertCircle size={10} /> failed</span>
    case 'stopped':
      return <span className='inline-flex items-center gap-1'><Square size={8} fill='currentColor' /> stopped</span>
    case 'interrupted':
      return <span>interrupted</span>
    default:
      return null
  }
}

/** The first line of what a quiet run said, as plain text, for its folded line. */
function quietGist(run: Run | undefined, output: Message[]): string {
  const last = [...output].reverse().find((m) => m.result)
  const text = (last?.result ?? run?.result ?? '').trim()
  const line = text
    .split('\n')
    .map((l) => l.trim())
    // A table's header and its rule say nothing; the first row does.
    .filter((l) => l && !/^\|?[\s:|-]+\|?$/.test(l))
  const pick = line.find((l, i) => !(l.startsWith('|') && i === 0 && line.length > 1)) ?? ''
  return pick
    .replace(/^\||\|$/g, '')
    .replace(/\s*\|\s*/g, ' · ')
    .replace(/<[^>]+>/g, '')
    .replace(/[*_`#>]/g, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .trim()
    .slice(0, 160)
}

function formatClock(at: number): string {
  return new Date(at * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}

/**
 * What the routine sent in the person's name to start the run — a schedule, a
 * call from outside, an app — on their side of the chat: a bubble like theirs,
 * quieter, marked as sent automatically, folded to its first lines. The whole
 * of it (prompt and payload) is fetched when unfolded. A run the person
 * started with a message of their own shows that message instead.
 */
function AutoPrompt({ runId, source, sourceId, preview, at }: {
  runId: string
  source: string | null
  /** The routine that sent it: its name leads to its settings. */
  sourceId?: string | null
  preview: string
  at?: number
}) {
  const navigate = useNavigate()
  const [open, setOpen] = useState(false)
  const [text, setText] = useState<string | null>(null)
  const toggle = () => {
    setOpen((v) => !v)
    if (text === null) api.runTrigger(runId).then((r) => setText(r.prompt), () => setText(preview))
  }
  const shown = open ? text : preview
  return (
    <div className='mb-4 flex justify-end' data-testid='auto-prompt'>
      <div className='max-w-[75%] min-w-0 rounded-2xl rounded-br-md bg-accent-subtle/60 px-3.5 py-2.5'>
        <div className='mb-1 flex items-center gap-1 text-[11px] text-text-muted'>
          <Repeat size={10} />
          Sent automatically
          {source && <>
            {' · '}
            {sourceId ? (
              <button
                type='button'
                onClick={() => navigate(`/routines?edit=${sourceId}`)}
                title='Open this routine'
                data-testid='auto-prompt-routine'
                className='underline decoration-dotted underline-offset-2 hover:text-text-primary'
              >
                {source}
              </button>
            ) : source}
          </>}
        </div>
        {shown === null ? (
          <Loader2 size={12} className='animate-spin text-text-muted' />
        ) : (
          <div className={`whitespace-pre-wrap break-words text-[13px] leading-relaxed text-text-secondary ${open ? 'max-h-[60vh] overflow-y-auto' : 'line-clamp-2'}`}>
            {shown}
          </div>
        )}
        <div className='mt-1 flex items-center justify-end gap-2 text-[10px] text-text-muted/60'>
          <button
            type='button'
            onClick={toggle}
            className='inline-flex items-center gap-0.5 transition-colors hover:text-text-primary'
          >
            <ChevronRight size={10} className={`transition-transform ${open ? 'rotate-90' : ''}`} />
            {open ? 'Show less' : 'Show all'}
          </button>
          {at && <span>{formatClock(at)}</span>}
        </div>
      </div>
    </div>
  )
}
