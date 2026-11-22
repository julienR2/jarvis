import { useState } from 'react'
import { Sparkles, Undo2 } from 'lucide-react'
import { api } from '../api'

export interface TidySummary {
  change_id: string
  retired: { line: string; why: string }[]
  merged: { kept: string; dropped: string[] }[]
  confirmed: string[]
  added: string[]
  undone?: boolean
}

/** The tidy-up a message carries, if it is a tidy-up's card (backend dossier-tidy.ts). */
export function parseTidy(metadata?: string | null): TidySummary | null {
  if (!metadata || !metadata.includes('"dossier_tidy"')) return null
  try {
    return JSON.parse(metadata).dossier_tidy ?? null
  } catch {
    return null
  }
}

const strip = (line: string) => line.replace(/^[-*]\s+/, '')

/**
 * What the tidy-up of a dossier's memory did, in the dossier's chat: the lines
 * it retired, merged, confirmed and added — and one Undo for all of it.
 */
export default function TidyCard({ conversationId, summary }: { conversationId: string; summary: TidySummary }) {
  const [busy, setBusy] = useState(false)
  const undone = !!summary.undone
  const undo = async () => {
    setBusy(true)
    try {
      await api.undoDossierChange(conversationId, summary.change_id)
    } catch (e) {
      window.__jarvisToast?.error((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const Row = ({ mark, text, note, className }: { mark: string; text: string; note?: string; className: string }) => (
    <li className='flex gap-2'>
      <span className={`shrink-0 w-3 text-center ${className}`}>{mark}</span>
      <span className={`min-w-0 break-words ${mark === '−' ? 'line-through text-text-muted' : ''}`}>
        {text}
        {note && <span className='ml-1.5 text-[11px] text-text-muted no-underline'>({note})</span>}
      </span>
    </li>
  )
  return (
    <div className={`mb-5 rounded-xl border border-border bg-surface px-4 py-3 text-sm ${undone ? 'opacity-60' : ''}`} data-testid='tidy-card'>
      <div className='flex items-center gap-2 text-text-secondary'>
        <Sparkles size={14} className='text-accent shrink-0' />
        <span className='font-medium'>Memory tidied</span>
        <div className='flex-1' />
        {undone ? (
          <span className='text-xs italic text-text-muted'>undone</span>
        ) : (
          <button
            type='button'
            onClick={undo}
            disabled={busy}
            className='flex items-center gap-1 px-2 py-1 rounded-md text-xs text-text-muted hover:text-text-primary hover:bg-surface2 disabled:opacity-40'
          >
            <Undo2 size={12} /> Undo
          </button>
        )}
      </div>
      <ul className='mt-2 space-y-1 text-[13px] leading-snug'>
        {summary.retired.map((r, i) => <Row key={`r${i}`} mark='−' text={strip(r.line)} note={r.why} className='text-red-600 dark:text-red-400' />)}
        {summary.merged.flatMap((m, i) => m.dropped.map((d, j) => (
          <Row key={`m${i}-${j}`} mark='−' text={strip(d)} note={`same as: ${strip(m.kept)}`} className='text-red-600 dark:text-red-400' />
        )))}
        {summary.confirmed.map((l, i) => <Row key={`c${i}`} mark='✓' text={strip(l)} note='confirmed by you' className='text-accent' />)}
        {summary.added.map((l, i) => <Row key={`a${i}`} mark='+' text={strip(l)} className='text-green-700 dark:text-green-400' />)}
      </ul>
    </div>
  )
}
