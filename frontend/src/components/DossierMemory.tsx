import { useEffect, useState } from 'react'
import { ChevronDown, Loader2, Pencil, Sparkles, Undo2 } from 'lucide-react'
import { api, type Dossier, type DossierChange } from '../api'
import { useTabsStore } from '../stores/tabsStore'
import { useChatStore } from '../stores/chatStore'
import { Markdown } from './MessageBubble'
import DossierDialog from './DossierDialog'

/**
 * A dossier's memory, beside its chat (and its threads): the purpose, the
 * memory as Jarvis keeps it, and every change with where it came from — any
 * of which can be taken back. Re-reads whenever the file changes.
 */
export default function DossierMemory({ conversationId, dossierId }: { conversationId: string; dossierId: string }) {
  const version = useTabsStore((s) => s.versions['memory'] ?? 0)
  const [dossier, setDossier] = useState<Dossier | null>(null)
  const [changes, setChanges] = useState<DossierChange[]>([])
  const [error, setError] = useState<string | null>(null)
  const [mode, setMode] = useState<'view' | 'edit' | 'history'>('view')
  const [draft, setDraft] = useState('')
  const [editingPurpose, setEditingPurpose] = useState(false)
  const [busy, setBusy] = useState(false)

  const load = () =>
    api.getDossier(dossierId)
      .then(({ dossier, changes }) => { setDossier(dossier); setChanges(changes); setError(null) })
      .catch((e: Error) => setError(e.message))

  useEffect(() => { load() }, [dossierId, version])

  async function save() {
    setBusy(true)
    try {
      const { dossier } = await api.setDossierMemory(dossierId, draft)
      setDossier(dossier)
      setMode('view')
      load()
    } catch (e) {
      window.__jarvisToast?.error((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const [tidying, setTidying] = useState(false)
  async function tidy() {
    setTidying(true)
    try {
      const r = await api.tidyDossier(dossierId)
      if (r.status === 'done') window.__jarvisToast?.success('Memory tidied — History says what changed.')
      else if (r.status === 'nothing') window.__jarvisToast?.success('Nothing to tidy.')
      else window.__jarvisToast?.error(`Tidy-up ${r.status}: ${r.reason ?? ''}`)
      load()
    } catch (e) {
      window.__jarvisToast?.error((e as Error).message)
    } finally {
      setTidying(false)
    }
  }

  async function undo(change: DossierChange) {
    try {
      await api.undoDossierChange(dossierId, change.id)
      load()
    } catch (e) {
      window.__jarvisToast?.error((e as Error).message)
    }
  }

  if (error) return <div className='p-6 text-sm text-text-muted'>Couldn't open the memory: {error}</div>
  if (!dossier) return <div className='flex-1' data-testid='doc-loading' />

  const SEGMENT = (on: boolean) =>
    `px-2.5 py-1 rounded-md text-xs transition-colors ${on ? 'bg-bg text-text-primary shadow-sm' : 'text-text-muted hover:text-text-primary'}`
  const ACTION = (on: boolean) =>
    `flex items-center gap-1 px-2 py-1 rounded-md text-xs transition-colors disabled:opacity-40 ${on ? 'bg-surface2 text-text-primary' : 'text-text-muted hover:text-text-primary hover:bg-surface2/60'}`

  return (
    <div className='flex-1 min-h-0 flex flex-col' data-testid='dossier-memory'>
      {/* One line, whatever the width: what is shown on the left, what can be done on the right. */}
      <div className='shrink-0 border-b border-border px-3 py-1.5 flex items-center gap-1'>
        <div className='flex items-center gap-0.5 p-0.5 rounded-lg bg-surface2'>
          <button type='button' onClick={() => setMode('view')} aria-pressed={mode !== 'history'} className={SEGMENT(mode !== 'history')}>
            Memory
          </button>
          <button type='button' onClick={() => setMode('history')} aria-pressed={mode === 'history'} className={SEGMENT(mode === 'history')}>
            History
          </button>
        </div>
        <div className='flex-1' />
        <button
          type='button'
          onClick={tidy}
          disabled={tidying}
          title='Merge duplicates, retire what is done or stale — what the nightly tidy-up does, now'
          className={ACTION(false)}
        >
          {tidying ? <Loader2 size={12} className='animate-spin' /> : <Sparkles size={12} />} Tidy
        </button>
        <button
          type='button'
          onClick={() => { if (mode === 'edit') setMode('view'); else { setDraft(dossier.memory); setMode('edit') } }}
          className={ACTION(mode === 'edit')}
        >
          <Pencil size={12} /> Edit
        </button>
      </div>

      {mode === 'view' && (
        <div className='doc-view flex-1 overflow-y-auto' data-testid='doc-view'>
          <div className='max-w-3xl mx-auto px-6 pt-5'>
            <button
              type='button'
              onClick={() => setEditingPurpose(true)}
              title='Edit the purpose'
              className='group w-full text-left rounded-lg bg-surface2/60 hover:bg-surface2 px-3.5 py-2.5 transition-colors'
            >
              <span className='flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wide text-text-muted'>
                Purpose
                <Pencil size={11} className='opacity-0 group-hover:opacity-100 transition-opacity' />
              </span>
              <span className='block mt-1 text-sm leading-relaxed text-text-secondary'>
                {dossier.purpose || <span className='italic'>None yet — tap to write one</span>}
              </span>
            </button>
          </div>
          <Markdown text={dossier.memory} className='text-base leading-relaxed max-w-3xl mx-auto px-6 pb-5 pt-2' />
        </div>
      )}

      {mode === 'edit' && (
        <div className='flex-1 min-h-0 flex flex-col p-3 gap-2'>
          <textarea
            aria-label='Memory'
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) save() }}
            className='flex-1 min-h-0 w-full px-3 py-2 rounded-lg bg-bg border border-border text-sm font-mono text-text-primary focus:outline-none focus:border-accent resize-none'
          />
          <div className='flex justify-end gap-2'>
            <button onClick={() => setMode('view')} className='px-3 py-1.5 text-sm text-text-secondary hover:text-text-primary transition-colors'>
              Cancel
            </button>
            <button
              onClick={save}
              disabled={busy || draft === dossier.memory}
              className='px-3 py-1.5 text-sm bg-accent text-white rounded-lg hover:bg-accent-hover transition-colors disabled:opacity-40'
            >
              Save
            </button>
          </div>
        </div>
      )}

      {mode === 'history' && (
        <div className='flex-1 overflow-y-auto px-4 py-3 space-y-3' data-testid='dossier-history'>
          {changes.length === 0 && <p className='text-sm text-text-muted'>No changes yet.</p>}
          {changes.map((c) => <ChangeRow key={c.id} change={c} onUndo={() => undo(c)} conversationId={conversationId} />)}
        </div>
      )}

      {editingPurpose && <DossierDialog conversationId={dossierId} onClose={() => { setEditingPurpose(false); load() }} />}
    </div>
  )
}

function sourceLabel(source: string, threadTitle: string | undefined): string {
  if (source === 'person') return 'You, here'
  if (source === 'undo') return 'Undo'
  if (source === 'tidy') return 'Tidy-up'
  if (source.startsWith('routine:')) return `Routine · ${source.slice('routine:'.length)}`
  if (source === 'chat') return threadTitle ? `Jarvis · ${threadTitle}` : 'Jarvis'
  return 'Edited outside a turn'
}

function ChangeRow({ change, onUndo }: { change: DossierChange; onUndo: () => void; conversationId: string }) {
  const thread = useChatStore((s) => (change.conversation_id ? s.conversations[change.conversation_id]?.title : undefined))
  const { added, removed } = lineDiff(change.before, change.after)
  const [open, setOpen] = useState(false)
  const when = new Date(change.created_at * 1000).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
  const counts = [added.length && `+${added.length}`, removed.length && `−${removed.length}`].filter(Boolean).join(' ')
  // Long lines read as a wall: each shows its start, the whole on a tap.
  const long = [...added, ...removed].some((l) => l.length > 160)
  const Line = ({ text, mark, tone }: { text: string; mark: string; tone: string }) => (
    <li className='flex gap-2'>
      <span className={`shrink-0 w-3 text-center font-medium ${tone}`}>{mark}</span>
      <span className={`min-w-0 break-words ${open ? '' : 'line-clamp-2'} ${mark === '−' ? 'text-text-muted' : 'text-text-primary'}`}>
        {text.replace(/^[-*]\s+/, '')}
      </span>
    </li>
  )
  return (
    <div className={`rounded-lg border border-border px-3 py-2.5 ${change.undone_at ? 'opacity-50' : ''}`} data-testid='dossier-change'>
      <div className='flex items-center gap-2 text-xs text-text-muted'>
        <span className='font-medium text-text-secondary truncate'>{sourceLabel(change.source, thread)}</span>
        {counts && <span className='shrink-0 tabular-nums'>{counts}</span>}
        <div className='flex-1' />
        <span className='shrink-0'>{when}</span>
        {change.undone_at ? (
          <span className='shrink-0 italic'>undone</span>
        ) : (
          <button type='button' onClick={onUndo} title='Put the memory back as it was before this change' className='shrink-0 flex items-center gap-1 px-1.5 py-0.5 rounded hover:bg-surface2 hover:text-text-primary'>
            <Undo2 size={12} /> Undo
          </button>
        )}
      </div>
      <ul className='mt-2 text-[13px] leading-snug space-y-1.5'>
        {removed.map((l, i) => <Line key={`r${i}`} text={l} mark='−' tone='text-red-600 dark:text-red-400' />)}
        {added.map((l, i) => <Line key={`a${i}`} text={l} mark='+' tone='text-green-700 dark:text-green-400' />)}
        {!added.length && !removed.length && <li className='text-text-muted'>Spacing only</li>}
      </ul>
      {long && (
        <button type='button' onClick={() => setOpen(!open)} className='mt-1.5 ml-5 flex items-center gap-1 text-xs text-text-muted hover:text-text-primary'>
          <ChevronDown size={12} className={open ? 'rotate-180' : ''} /> {open ? 'Less' : 'Whole lines'}
        </button>
      )}
    </div>
  )
}

/** Lines added and removed, as multisets — the same measure as the backend's (dossiers.ts). */
function lineDiff(before: string, after: string): { added: string[]; removed: string[] } {
  const lines = (t: string) => t.split('\n').map((l) => l.trimEnd()).filter((l) => l.trim())
  const count = new Map<string, number>()
  for (const l of lines(before)) count.set(l, (count.get(l) ?? 0) + 1)
  const added: string[] = []
  for (const l of lines(after)) {
    const n = count.get(l) ?? 0
    if (n > 0) count.set(l, n - 1)
    else added.push(l)
  }
  const removed: string[] = []
  for (const [l, n] of count) for (let i = 0; i < n; i++) removed.push(l)
  return { added, removed }
}
