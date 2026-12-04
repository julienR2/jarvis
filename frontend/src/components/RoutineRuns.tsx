import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { AlertCircle, Loader2, MessageCircleQuestion, Square } from 'lucide-react'
import { api, type RunListItem } from '../api'
import { firstLine, formatTime, relative, RUNS_NUDGE_EVENT } from '../lib/runs'

/**
 * A routine's latest runs, newest first — its log, on the Routines page and
 * behind the chip in its conversation. A run that said something opens its
 * chat at that run. One with nothing to report is not in any chat: it unfolds
 * here to what it answered. Kept fresh by the app-wide runs nudge, so a run
 * fired from here shows up.
 */
export default function RoutineRuns({ sourceId, limit = 15, onNavigate }: {
  sourceId: string
  limit?: number
  /** Called before leaving for a run's chat (a popover closes itself). */
  onNavigate?: () => void
}) {
  const navigate = useNavigate()
  const [runs, setRuns] = useState<RunListItem[] | null>(null)
  const [open, setOpen] = useState<string | null>(null)
  useEffect(() => {
    let alive = true
    const load = () => api.listRunsAll({ sourceId, limit }).then((r) => alive && setRuns(r)).catch(() => alive && setRuns((p) => p ?? []))
    load()
    window.addEventListener(RUNS_NUDGE_EVENT, load)
    return () => { alive = false; window.removeEventListener(RUNS_NUDGE_EVENT, load) }
  }, [sourceId, limit])
  if (runs === null) return <div className='mt-2 flex items-center gap-1.5 text-[11.5px] text-text-muted'><Loader2 size={11} className='animate-spin' /> Loading runs…</div>
  if (runs.length === 0) return <div className='mt-2 text-[11.5px] text-text-muted'>No runs yet.</div>
  return (
    <div className='mt-2 flex flex-col border-l border-border pl-3' data-testid='routine-runs'>
      {runs.map((run) => {
        const quiet = !!run.quiet && run.status === 'done'
        return (
          <div key={run.id} className='min-w-0'>
            <button
              onClick={(e) => {
                e.stopPropagation()
                if (quiet) return setOpen((id) => (id === run.id ? null : run.id))
                onNavigate?.()
                navigate(`/c/${run.conversation_id}?run=${run.id}`)
              }}
              title={quiet ? 'Nothing to report — show what it answered' : 'Open its chat at this run'}
              aria-expanded={quiet ? open === run.id : undefined}
              className='flex w-full min-w-0 items-center gap-2 rounded py-1 text-left text-[12px] text-text-secondary transition-colors hover:text-text-primary'
            >
              <RunStatusIcon run={run} />
              <span className='shrink-0 tabular-nums text-text-muted'>{relative(run.started_at)}</span>
              <span className={`truncate ${quiet ? 'text-text-muted' : ''}`}>
                {run.status === 'running' ? 'running…' : run.status === 'needs_you' ? 'waiting for you' : firstLine(run.error ?? run.result ?? '') || run.status}
              </span>
            </button>
            {quiet && open === run.id && (
              <div className='mb-1.5 ml-3.5 rounded-lg bg-surface2 px-2.5 py-2 text-[12px] text-text-secondary' data-testid='quiet-run-detail'>
                <div className='mb-1 text-[10.5px] text-text-muted'>{formatTime(run.started_at)} · nothing to report</div>
                <div className='max-h-60 overflow-y-auto whitespace-pre-wrap break-words'>{run.result?.trim() || 'No output.'}</div>
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}

function RunStatusIcon({ run }: { run: RunListItem }) {
  switch (run.status) {
    case 'running':
      return <Loader2 size={11} className='shrink-0 animate-spin text-accent' />
    case 'needs_you':
      return <MessageCircleQuestion size={11} className='shrink-0 text-warning' />
    case 'error':
    case 'interrupted':
      return <AlertCircle size={11} className='shrink-0 text-danger' />
    case 'stopped':
      return <Square size={9} className='shrink-0 text-text-muted' />
    default:
      return <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${run.quiet ? 'bg-border' : 'bg-success'}`} />
  }
}
