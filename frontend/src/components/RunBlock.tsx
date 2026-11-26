import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { AlertCircle, ChevronRight, Loader2, MessageCircleQuestion, Repeat, Settings2, Square } from 'lucide-react'
import { api, type Message, type Run } from '../api'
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
 * A run with nothing to report (no notify call, nothing asked) is not hidden:
 * it folds to one line — the routine, "nothing to report", the gist of what
 * it said — and unfolds to the whole run. Only the badge depends on whether
 * Jarvis judged it worth telling; what it did is always there to read.
 */
export default function RunBlock({
  runId,
  run,
  quiet,
  msgs,
  live,
  lastMessageId,
  foreign,
  onMarkUnread,
}: {
  runId: string
  run?: Run
  /** It had nothing to report: drawn as one line until unfolded. */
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
}) {
  const navigate = useNavigate()
  const [showPrompt, setShowPrompt] = useState(false)
  const [open, setOpen] = useState(false)
  // What started the run: a message stamped with it (a share, a payload shown
  // as a message), else the trigger recorded with the run, fetched on unfold.
  const promptMsg = msgs.find((m) => m.role === 'user')
  const [trigger, setTrigger] = useState<string | null>(null)
  const output = msgs.filter((m) => m !== promptMsg)
  const running = run?.status === 'running' || (live && !run)
  const hasPrompt = !!promptMsg || !!run?.has_trigger
  const promptText = promptMsg?.content ?? trigger

  const togglePrompt = () => {
    setShowPrompt((v) => !v)
    if (!promptMsg && trigger === null && run?.has_trigger) {
      api.runTrigger(runId).then((r) => setTrigger(r.prompt), () => setTrigger('(not available)'))
    }
  }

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
  const header = foreign || newsworthy || hasPrompt || quiet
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
        {hasPrompt && (
          <button
            type='button'
            onClick={togglePrompt}
            className='inline-flex items-center gap-0.5 transition-colors hover:text-text-primary'
          >
            <ChevronRight size={9} className={`transition-transform ${showPrompt ? 'rotate-90' : ''}`} />
            prompt
          </button>
        )}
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

      {showPrompt && (
        <div className='mb-3 max-h-96 overflow-y-auto whitespace-pre-wrap break-words rounded-lg border border-border bg-bg-alt px-3 py-2 text-[12.5px] leading-relaxed text-text-secondary'>
          {promptText ?? <Loader2 size={12} className='animate-spin' />}
        </div>
      )}

      {output.map((m) => (
        <MessageBubble key={m.id} msg={m} live={live && m.id === lastMessageId} onMarkUnread={onMarkUnread} />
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
