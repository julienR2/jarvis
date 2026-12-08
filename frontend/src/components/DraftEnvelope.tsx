import { useState } from 'react'
import { ChevronDown, Paperclip } from 'lucide-react'
import { openablePath, usePanelOpener } from '../lib/panelOpener'

/** What goes out with a text besides its body — each empty when not given. */
export interface Envelope {
  to?: string
  cc?: string
  subject?: string
  attachments?: string[]
}

export function hasEnvelope(e: Envelope): boolean {
  return !!(e.to || e.cc || e.subject || e.attachments?.length)
}

/**
 * An attachment as Jarvis gave it: a path (or a bare name, before the tool
 * asked for paths), maybe with a few words in parentheses after it.
 */
export function parseAttachment(entry: string): { name: string; note: string; path: string | null } {
  const m = entry.match(/^(.*?\.[A-Za-z0-9]{1,5})(?:\s+\((.*)\))?\s*$/)
  const file = (m?.[1] ?? entry).trim()
  const abs = file.startsWith('/') ? file : file.includes('/') ? `/jarvis/agent/workspace/${file.replace(/^\.\//, '')}` : file
  return { name: file.split('/').pop() || file, note: m?.[2]?.trim() ?? '', path: openablePath(abs) }
}

/**
 * Who a text goes to, its subject and its files, in full — above a draft being
 * reviewed (ReviewCard) and above it once approved (the person's bubble). Every
 * line wraps: approving a text is approving where it goes, so none of it may
 * hide behind an ellipsis. A file given by its path opens beside the chat.
 *
 * `collapsible`: one line (to, subject, how many files) until tapped — for the
 * full-screen editor on a phone, where the keyboard leaves little room. The
 * full envelope has been on the card it was opened from.
 */
export default function DraftEnvelope({ envelope, className = '', collapsible = false }: { envelope: Envelope; className?: string; collapsible?: boolean }) {
  const open = usePanelOpener()
  const [folded, setFolded] = useState(collapsible)
  if (!hasEnvelope(envelope)) return null
  const { to, cc, subject, attachments = [] } = envelope
  if (folded) {
    const summary = [to && `To ${to}`, subject, attachments.length && `${attachments.length} file${attachments.length > 1 ? 's' : ''}`].filter(Boolean).join(' · ')
    return (
      <button
        type='button'
        onClick={() => setFolded(false)}
        aria-expanded={false}
        className={`flex w-[calc(100%-2rem)] items-center gap-1.5 text-left text-[12.5px] text-text-secondary ${className}`}
        data-testid='draft-envelope'
      >
        <span className='min-w-0 flex-1 truncate'>{summary}</span>
        <ChevronDown size={13} className='shrink-0 text-text-muted' />
      </button>
    )
  }
  return (
    <div className={className}>
      <dl
        className='grid grid-cols-[auto_minmax(0,1fr)] gap-x-2.5 gap-y-1 text-[12.5px] leading-snug'
        data-testid='draft-envelope'
      >
        {to && <Row label='To'>{to}</Row>}
        {cc && <Row label='Cc'>{cc}</Row>}
        {subject && <Row label='Subject'><span className='font-medium text-text-primary'>{subject}</span></Row>}
        {attachments.length > 0 && (
          <Row label='Attached'>
            <span className='flex flex-wrap gap-1'>
              {attachments.map((entry, i) => {
                const { name, note, path } = parseAttachment(entry)
                const chip = 'inline-flex min-w-0 max-w-full items-center gap-1 rounded-md border border-border bg-surface px-1.5 py-0.5 text-[12px] text-text-secondary'
                const body = (
                  <>
                    <Paperclip size={11} className='shrink-0' />
                    <span className='break-words'>{name}</span>
                    {note && <span className='text-text-muted'>· {note}</span>}
                  </>
                )
                return path ? (
                  open ? (
                    <button key={i} type='button' title={`Open ${path}`} onClick={() => open(path)} className={`${chip} text-left hover:border-accent/50 hover:text-text-primary`}>{body}</button>
                  ) : (
                    <a key={i} href={path} target='_blank' rel='noreferrer' title={path} className={`${chip} hover:border-accent/50 hover:text-text-primary`}>{body}</a>
                  )
                ) : (
                  <span key={i} title={entry} className={chip}>{body}</span>
                )
              })}
            </span>
          </Row>
        )}
      </dl>
      {collapsible && (
        <button type='button' onClick={() => setFolded(true)} aria-expanded className='mt-1 flex items-center gap-1 text-[12px] text-text-muted hover:text-text-primary'>
          <ChevronDown size={12} className='rotate-180' /> Less
        </button>
      )}
    </div>
  )
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <>
      <dt className='text-text-muted'>{label}</dt>
      <dd className='min-w-0 break-words text-text-secondary'>{children}</dd>
    </>
  )
}
