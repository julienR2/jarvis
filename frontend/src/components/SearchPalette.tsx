import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useNavigate } from 'react-router-dom'
import { FileText, Globe, Hash, MessageSquare, PenLine, Search } from 'lucide-react'
import { api, type SearchResults } from '../api'
import { splitEmoji } from '../lib/emoji'
import { relative } from '../lib/runs'
import { threadTitle } from '../lib/threads'
import { useChatStore } from '../stores/chatStore'
import { useTabsStore } from '../stores/tabsStore'

interface Row {
  key: string
  icon: React.ReactNode
  title: string
  /** Where it is: its category, its chat. */
  hint?: string
  /** What was said, for a hit inside a chat. */
  snippet?: string
  go: () => void
}

/** Case and accents aside: "resume" finds "Résumé". */
const plain = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()

const EMPTY: SearchResults = { docs: [], messages: [] }

/**
 * Ctrl K: go to any chat, thread or document, find what was said, or start a
 * new chat with what was typed. Names are matched here, as you type; documents
 * and messages come from the server a moment later, under them.
 */
export default function SearchPalette({ onClose }: { onClose: () => void }) {
  const navigate = useNavigate()
  const conversations = useChatStore((s) => s.conversations)
  const sections = useChatStore((s) => s.sections)
  const [query, setQuery] = useState('')
  const [found, setFound] = useState<{ q: string; results: SearchResults }>({ q: '', results: EMPTY })
  const [picked, setPicked] = useState(0)
  const listRef = useRef<HTMLDivElement>(null)
  const q = query.trim()

  useEffect(() => {
    if (q.length < 2) return
    let alive = true
    const timer = setTimeout(() => {
      api.search(q)
        .then((results) => { if (alive) setFound({ q, results }) })
        .catch(() => { if (alive) setFound({ q, results: EMPTY }) })
    }, 200)
    return () => { alive = false; clearTimeout(timer) }
  }, [q])

  const rows = useMemo((): Row[] => {
    const to = (path: string, state?: object) => () => { onClose(); navigate(path, state ? { state } : undefined) }
    const list = Object.values(conversations).sort((a, b) => b.updated_at - a.updated_at)
    const where = (id: string | null | undefined, parent?: string | null) =>
      (parent && conversations[parent]?.title) || sections.find((s) => s.id === id)?.name
    const wanted = plain(q)
    const named = list
      .filter((c) => (wanted ? plain(c.title).includes(wanted) : !c.archived_at))
      // A name that starts with it first; each half stays newest first.
      .map((c, i) => ({ c, rank: (wanted && plain(splitEmoji(c.title)[1]).startsWith(wanted) ? 0 : list.length) + i }))
      .sort((a, b) => a.rank - b.rank)
      .slice(0, 8)
      .map(({ c }): Row => {
        const [emoji, name] = splitEmoji(c.title)
        return {
          key: `chat:${c.id}`,
          icon: c.parent_id ? <Hash size={14} /> : emoji || <MessageSquare size={14} />,
          title: c.parent_id ? threadTitle(c.title) : name,
          hint: [where(c.section_id, c.parent_id), c.archived_at ? 'archived' : ''].filter(Boolean).join(' · '),
          go: to(`/c/${c.id}`),
        }
      })
    if (!q) return named
    // Only what was found for these very words: an older answer would jump under the finger.
    const { docs, messages } = found.q === q ? found.results : EMPTY
    return [
      ...named,
      ...docs.map((d): Row => ({
        key: `doc:${d.id}`,
        icon: d.kind === 'link' ? <Globe size={14} /> : <FileText size={14} />,
        title: d.title,
        hint: d.home,
        go: d.conversation_id
          ? () => { useTabsStore.getState().ask(d.conversation_id!, d.id); to(`/c/${d.conversation_id}`)() }
          : to(`/t/${d.section_id}`),
      })),
      ...messages.map((m, i): Row => ({
        key: `said:${m.conversation_id}:${i}`,
        icon: <Search size={14} />,
        title: m.title,
        hint: relative(Date.parse(m.at) / 1000),
        snippet: m.snippet,
        go: to(`/c/${m.conversation_id}`),
      })),
      { key: 'new', icon: <PenLine size={14} />, title: `New chat: “${q}”`, go: to('/', { compose: Date.now(), draft: q }) },
    ]
  }, [conversations, sections, q, found, navigate, onClose])

  const at = Math.min(picked, rows.length - 1)
  useEffect(() => {
    listRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [at])

  function onKeyDown(e: React.KeyboardEvent) {
    // Enter that ends an accent or an IME word is not a choice.
    if (e.nativeEvent.isComposing) return
    if (e.key === 'Escape') onClose()
    else if (e.key === 'ArrowDown') setPicked((at + 1) % rows.length)
    else if (e.key === 'ArrowUp') setPicked((at - 1 + rows.length) % rows.length)
    else if (e.key === 'Enter') rows[at]?.go()
    else return
    e.preventDefault()
  }

  return createPortal(
    <div className='fixed inset-0 z-[300] flex items-start justify-center bg-black/40 px-3 pt-[max(0.75rem,env(safe-area-inset-top))] md:pt-[14vh]' onClick={onClose}>
      <div
        role='dialog'
        aria-label='Search'
        data-testid='search'
        onClick={(e) => e.stopPropagation()}
        onKeyDown={onKeyDown}
        className='flex max-h-[70dvh] w-full max-w-xl flex-col overflow-hidden rounded-2xl border border-border bg-surface shadow-xl animate-fade-in'
      >
        <label className='flex shrink-0 items-center gap-2.5 border-b border-border px-4'>
          <Search size={16} className='shrink-0 text-text-muted' />
          <input
            autoFocus
            value={query}
            onChange={(e) => { setQuery(e.target.value); setPicked(0) }}
            placeholder='Find a chat, a thread, a document, or what was said'
            aria-label='Search'
            role='combobox'
            aria-expanded
            aria-controls='search-results'
            aria-activedescendant={rows[at] ? `search-${at}` : undefined}
            // 16px on phones: under it, iOS zooms the page into the field.
            className='h-12 min-w-0 flex-1 bg-transparent text-base text-text-primary placeholder:text-text-muted md:text-sm'
          />
        </label>
        <div ref={listRef} id='search-results' role='listbox' aria-label='Results' className='overflow-y-auto p-1.5'>
          {rows.map((r, i) => (
            <button
              key={r.key}
              id={`search-${i}`}
              role='option'
              aria-selected={i === at}
              tabIndex={-1}
              onPointerMove={() => { if (i !== at) setPicked(i) }}
              onClick={r.go}
              className={`flex w-full items-start gap-2.5 rounded-lg px-2.5 py-2 text-left ${i === at ? 'bg-surface2' : ''}`}
            >
              <span className='flex h-5 w-5 shrink-0 items-center justify-center text-text-muted'>{r.icon}</span>
              <span className='min-w-0 flex-1'>
                <span className='flex items-baseline gap-3'>
                  <span className='min-w-0 flex-1 truncate text-sm text-text-primary'>{r.title}</span>
                  {r.hint && <span className='max-w-[45%] shrink-0 truncate text-xs text-text-muted'>{r.hint}</span>}
                </span>
                {r.snippet && <span className='mt-0.5 line-clamp-2 text-[12.5px] leading-snug text-text-muted'>{r.snippet}</span>}
              </span>
            </button>
          ))}
          {rows.length === 0 && <p className='px-3 py-6 text-center text-sm text-text-muted'>No chats yet.</p>}
        </div>
      </div>
    </div>,
    document.body,
  )
}
