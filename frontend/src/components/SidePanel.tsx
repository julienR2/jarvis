import { useEffect, useRef, useState, type CSSProperties, type DragEvent, type ReactNode } from 'react'
import { Archive, Brain, ExternalLink, FileText, FolderInput, FolderMinus, FolderOpen, Globe, Pin, Plus, RefreshCw, X } from 'lucide-react'
import { api, tabContentUrl, type ChatTab } from '../api'
import { useTabsStore } from '../stores/tabsStore'
import { Markdown } from './MessageBubble'
import DossierMemory from './DossierMemory'
import type { Area } from '../lib/tabAreas'

/**
 * A chat's tabs, in two areas: the main one (the chat's own tab first, then
 * whatever was moved there) and the side panel (the app and a dossier's
 * memory first, then documents, links and threads). On a phone the two are
 * one strip, a thin rule between them. Each area is a strip — `TabStrip` — and
 * what its selected tab shows — `PaneBody`.
 *
 * A key names a tab: `chat`, `app`, a document's id, `thread:<id>`,
 * `thread:new`, or the archived list.
 */
export type PanelKey = 'chat' | 'app' | string

/** The tab listing the chat's archived threads. */
export const ARCHIVED_KEY = 'archived-threads'

export interface StripItem {
  key: string
  title: string
  icon: ReactNode
  hint?: string
  /** Unread count, while the tab is in the background. */
  badge?: number
  /** The preview tab: in italics, replaced by the next one opened. */
  temporary?: boolean
  onPin?: () => void
  onClose?: () => void
  /** Can be dragged to the other area, or along its own. */
  movable?: boolean
  /** The chat's own tab: its name, always first, never closed. Drawn as the page's title. */
  primary?: boolean
  /** The chat's tab where its name is already above (a phone): a pill like the others. */
  home?: boolean
  /** Right after it, outside the tab: the title's menu. */
  after?: ReactNode
}

/** 'gap' pushes what follows to the end of the strip. */
export type StripEntry = StripItem | 'gap'

export interface StripDrag {
  area: Area
  /** The tab being dragged, from either strip. */
  dragging: string | null
  onStart: (key: string) => void
  onEnd: () => void
  /** Dropped here, before the area's movable tab at `index` (at the end without one). */
  onDrop: (key: string, index?: number) => void
}

/** The tab a document opened beside the chat gets. */
export function docItem(conversationId: string, tab: ChatTab): StripItem {
  const setTabs = useTabsStore.getState().setTabs
  return {
    key: tab.id,
    title: tab.title,
    icon: tab.dossier ? <Brain size={13} className='text-accent' /> : tab.topic ? <FolderOpen size={13} /> : tab.kind === 'doc' ? <FileText size={13} /> : <Globe size={13} />,
    hint: tab.dossier ? "The dossier's memory — what Jarvis keeps current here" : tab.topic ? `Pinned to ${tab.topic.name} — ${tab.target}` : tab.target,
    temporary: !tab.pinned,
    onPin: !tab.pinned
      ? () => api.updateTab(conversationId, tab.id, { pinned: true }).then(({ tabs }) => setTabs(conversationId, tabs)).catch(() => {})
      : undefined,
    // A topic's document is the topic's: removed there, not closed here.
    // …and the dossier's memory stays as long as the dossier does.
    onClose: tab.topic || tab.dossier
      ? undefined
      : () => api.closeTab(conversationId, tab.id).then(({ tabs }) => setTabs(conversationId, tabs)).catch(() => {}),
    movable: !tab.dossier,
  }
}

/**
 * One bar: what comes before the tabs (a phone's menu button), the tabs —
 * scrolling sideways once they outgrow it — a "+" after them, then the
 * actions: the selected tab's, then the bar's own. On desktop a movable tab
 * drags along its strip or onto the other one.
 */
export function TabStrip({ label, items, active, onSelect, onNew, leading, actions, drag, compact, bare, testId }: {
  label: string
  items: StripEntry[]
  active: string
  onSelect: (key: string) => void
  onNew?: () => void
  leading?: ReactNode
  actions?: ReactNode
  drag?: StripDrag
  /** Many tabs in a narrow panel: the names are cut shorter, except the selected one's. */
  compact?: boolean
  /** Under a title that is already there (a phone): a lower row, no actions. */
  bare?: boolean
  testId?: string
}) {
  // The strip scrolls sideways once the tabs outgrow it: a vertical wheel
  // scrolls it too, its edges fade where more tabs hide, and the selected one
  // is always brought into view.
  const strip = useRef<HTMLDivElement>(null)
  const [hidden, setHidden] = useState({ left: false, right: false })
  const measure = () => {
    const el = strip.current
    if (!el) return
    const left = el.scrollLeft > 1
    const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 1
    setHidden((h) => (h.left === left && h.right === right ? h : { left, right }))
  }
  // Scrolls the strip only — scrollIntoView would move the page around it too.
  const reveal = () => {
    const el = strip.current
    const tab = el?.querySelector<HTMLElement>('[aria-selected="true"]')
    if (!el || !tab) return
    const start = tab.offsetLeft - el.offsetLeft
    const end = start + tab.offsetWidth
    if (start < el.scrollLeft) el.scrollLeft = start
    else if (end > el.scrollLeft + el.clientWidth) el.scrollLeft = end - el.clientWidth
  }
  useEffect(() => {
    const el = strip.current
    if (!el) return
    const observer = new ResizeObserver(() => { reveal(); measure() })
    observer.observe(el)
    for (const child of Array.from(el.children)) observer.observe(child)
    measure()
    return () => observer.disconnect()
  }, [items.length])
  useEffect(() => {
    reveal()
    measure()
  }, [active])
  const fade = `linear-gradient(to right, ${hidden.left ? 'transparent' : '#000'}, #000 ${hidden.left ? '1.5rem' : '0'}, #000 calc(100% - ${hidden.right ? '1.5rem' : '0px'}), ${hidden.right ? 'transparent' : '#000'})`

  // Where a dragged tab would land: before the movable tab at this index.
  const [dropAt, setDropAt] = useState<number | null>(null)
  const dropIndex = (e: DragEvent) => {
    const tabs = Array.from(strip.current?.querySelectorAll<HTMLElement>('[data-movable="true"]') ?? [])
    const i = tabs.findIndex((t) => { const r = t.getBoundingClientRect(); return e.clientX < r.left + r.width / 2 })
    return i === -1 ? tabs.length : i
  }
  const dropping = !!drag?.dragging
  const dropProps = drag ? {
    onDragOver: (e: DragEvent) => {
      if (!drag.dragging) return
      e.preventDefault()
      e.dataTransfer.dropEffect = 'move'
      const i = dropIndex(e)
      if (i !== dropAt) setDropAt(i)
    },
    onDragLeave: (e: DragEvent) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropAt(null)
    },
    onDrop: (e: DragEvent) => {
      if (!drag.dragging) return
      e.preventDefault()
      e.stopPropagation()
      drag.onDrop(drag.dragging, dropIndex(e))
      setDropAt(null)
    },
  } : {}
  useEffect(() => { if (!dropping) setDropAt(null) }, [dropping])

  let movableIndex = 0
  const marker = <span aria-hidden className='h-6 w-0.5 shrink-0 rounded-full bg-accent' />
  return (
    // box-content: 48px plus its border, the height of a title bar.
    <div
      data-testid={testId}
      className={`flex items-center gap-1 border-b border-transparent ${bare ? 'h-9 pb-1' : 'h-12'} box-content shrink-0 pl-2 pr-2 transition-colors ${dropAt !== null ? 'bg-accent/5' : ''}`}
      {...dropProps}
    >
      {leading}
      <div
        ref={strip}
        role='tablist'
        aria-label={label}
        onScroll={measure}
        onWheel={(e) => { if (strip.current && Math.abs(e.deltaY) > Math.abs(e.deltaX)) strip.current.scrollLeft += e.deltaY }}
        style={{ maskImage: fade, WebkitMaskImage: fade }}
        className='flex flex-1 min-w-0 items-center gap-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden py-1'
      >
        {items.map((item, i) => {
          if (item === 'gap') return <span key={`gap-${i}`} aria-hidden className='min-w-2 flex-1' />
          const at = item.movable ? movableIndex++ : -1
          return (
            <span key={item.key} className='contents'>
              {at !== -1 && dropAt === at && marker}
              <TabButton
                item={item}
                short={!!compact && active !== item.key}
                selected={active === item.key}
                onSelect={() => onSelect(item.key)}
                draggable={!!drag && !!item.movable}
                dragged={drag?.dragging === item.key}
                onDragStart={() => drag?.onStart(item.key)}
                onDragEnd={() => drag?.onEnd()}
              />
              {item.after}
            </span>
          )
        })}
        {dropAt !== null && dropAt === movableIndex && marker}
      </div>
      {onNew && (
        <button type='button' onClick={onNew} title='New thread' aria-label='New thread' data-testid={`${testId ?? 'strip'}-new-thread`} className={`${ACTION} shrink-0`}>
          <Plus size={14} />
        </button>
      )}
      {actions && <div className='flex items-center gap-0.5 shrink-0'>{actions}</div>}
    </div>
  )
}

/** The selected tab's own actions: a thread's archive, a document's or the app's reload and open. */
export function TabActions({ conversationId, active, tabs, app, topicId, onArchiveThread }: {
  conversationId: string
  active: string
  tabs: ChatTab[]
  app?: { onRefresh: () => void; url?: string }
  topicId?: string | null
  onArchiveThread: (id: string) => void
}) {
  const setTabs = useTabsStore((s) => s.setTabs)
  const bump = useTabsStore((s) => s.bump)
  const tab = tabs.find((t) => t.id === active)
  if (active.startsWith('thread:')) {
    if (active === 'thread:new') return null
    const id = active.slice('thread:'.length)
    return (
      <button type='button' onClick={() => onArchiveThread(id)} title='Archive this thread (it can be brought back from the Archive)' aria-label='Archive this thread' data-testid='thread-archive' className={ACTION}>
        <Archive size={14} />
      </button>
    )
  }
  const openUrl = tab ? (tab.kind === 'link' ? tab.target : tabContentUrl(tab)) : active === 'app' ? app?.url : undefined
  const refresh = tab ? () => bump(tab.id) : active === 'app' ? app?.onRefresh : undefined
  const shareWithTopic = (tab: ChatTab) =>
    api.shareTabWithTopic(conversationId, tab.id)
      .then(({ tabs }) => setTabs(conversationId, tabs))
      .catch((e: Error) => window.__jarvisToast?.error(e.message))
  // Every chat of the topic gets the new list by event, this one included.
  const removeFromTopic = (tab: ChatTab) =>
    api.removeTopicDoc(tab.topic!.id, tab.id).catch((e: Error) => window.__jarvisToast?.error(e.message))
  return (
    <>
      {tab && !tab.topic && !tab.dossier && topicId && (
        <button onClick={() => shareWithTopic(tab)} title='Pin to the category — a tab in each of its chats' className={ACTION}>
          <FolderInput size={14} />
        </button>
      )}
      {tab?.topic && (
        <button onClick={() => removeFromTopic(tab)} title={`Remove from ${tab.topic.name}`} className={ACTION}>
          <FolderMinus size={14} />
        </button>
      )}
      {refresh && (
        <button onClick={refresh} title='Reload' className={ACTION}>
          <RefreshCw size={14} />
        </button>
      )}
      {openUrl && (
        <a href={openUrl} target='_blank' rel='noopener noreferrer' title='Open in new tab' className={ACTION}>
          <ExternalLink size={14} />
        </a>
      )}
    </>
  )
}

/**
 * What an area's selected tab shows. The chat and the app stay mounted while
 * another tab is shown, and so does a thread once shown — switching back is a
 * toggle, not a fresh load of its whole transcript; closing its tab lets it go.
 */
export function PaneBody({ conversationId, keys, active, tabs, chat, app, renderThread, archived }: {
  conversationId: string
  /** Every tab of the area. */
  keys: string[]
  active: string
  tabs: ChatTab[]
  chat?: ReactNode
  app?: ReactNode
  renderThread?: (key: string) => ReactNode
  archived?: ReactNode
}) {
  const threads = keys.filter((k) => k.startsWith('thread:'))
  const [visited, setVisited] = useState<string[]>([])
  if (active.startsWith('thread:') && !visited.includes(active)) setVisited([...visited, active])
  const kept = threads.filter((k) => k === active || visited.includes(k))
  const tab = tabs.find((t) => t.id === active)
  // Kept out of sight rather than display:none, which would lose the scroll position.
  const shown = (on: boolean) => (on ? 'flex flex-1 min-h-0 flex-col' : 'invisible pointer-events-none absolute inset-0 flex flex-col')
  return (
    <div className='relative flex-1 min-h-0 flex flex-col bg-bg'>
      {chat && <div aria-hidden={active !== 'chat'} className={shown(active === 'chat')}>{chat}</div>}
      {app && <div className={`${active === 'app' ? 'flex' : 'hidden'} flex-1 min-h-0 flex-col`}>{app}</div>}
      {tab?.dossier && <DossierMemory conversationId={conversationId} dossierId={tab.dossier.id} />}
      {tab?.kind === 'doc' && !tab.dossier && <DocView key={tab.id} tab={tab} />}
      {tab?.kind === 'link' && <LinkView key={tab.id} tab={tab} />}
      {active === ARCHIVED_KEY && archived}
      {kept.map((k) => (
        <div
          key={k}
          aria-hidden={k !== active}
          // The one on screen only: those kept behind are not the thread you are in.
          data-testid={k === active ? 'thread-panel' : undefined}
          className={shown(k === active)}
        >
          {renderThread?.(k)}
        </div>
      ))}
    </div>
  )
}

const ACTION = 'p-1.5 rounded-lg text-text-muted hover:text-text-primary hover:bg-surface2 transition-colors'

function TabButton({ item, short, selected, onSelect, draggable, dragged, onDragStart, onDragEnd }: {
  item: StripItem
  short: boolean
  selected: boolean
  onSelect: () => void
  draggable: boolean
  dragged: boolean
  onDragStart: () => void
  onDragEnd: () => void
}) {
  const { title, icon, hint, temporary, onPin, onClose, primary, home } = item
  const badge = !selected && item.badge ? item.badge : undefined
  // The pin and the close take no room: hovered, they show over the end of the
  // title, which fades out under them. Where nothing hovers (a phone) they
  // sit after it, taking their room.
  const buttons = onPin || onClose
  return (
    <div
      role='tab'
      aria-selected={selected}
      title={hint ?? title}
      onClick={onSelect}
      onDoubleClick={onPin}
      data-movable={item.movable ? 'true' : undefined}
      data-primary={primary || home ? 'true' : undefined}
      draggable={draggable || undefined}
      onDragStart={draggable ? (e) => {
        e.dataTransfer.effectAllowed = 'move'
        // Firefox starts no drag without data.
        e.dataTransfer.setData('text/plain', title)
        onDragStart()
      } : undefined}
      onDragEnd={draggable ? onDragEnd : undefined}
      className={`group flex items-center gap-1.5 h-8 ${primary ? 'px-1.5 max-w-[20rem] rounded-lg' : `pl-2.5 rounded-full ${short ? 'max-w-[6.5rem]' : 'max-w-[11rem]'} ${buttons ? 'relative pr-2.5 [@media(hover:none)]:pr-1' : 'pr-3'}`} shrink-0 cursor-pointer select-none transition-colors ${
        primary
          ? `text-sm font-semibold ${selected ? 'text-text-primary' : 'text-text-muted hover:text-text-primary'}`
          : `text-[13px] ${selected ? 'bg-accent-subtle font-medium text-accent' : 'text-text-secondary hover:bg-surface2 hover:text-text-primary'}`
      } ${dragged ? 'opacity-40' : ''}`}
    >
      {icon && <span className='shrink-0'>{icon}</span>}
      <span
        className={`truncate ${temporary ? 'italic' : ''} ${buttons ? 'group-hover:[mask-image:linear-gradient(to_left,transparent_var(--under),black_calc(var(--under)+1rem))] [@media(hover:none)]:![mask-image:none]' : ''}`}
        style={buttons ? { '--under': onPin && onClose ? '1.75rem' : '0.5rem' } as CSSProperties : undefined}
      >{title}</span>
      {badge ? <span className='shrink-0 rounded-full bg-accent px-1.5 text-[10px] font-medium text-white'>{badge}</span> : null}
      {buttons && <span className='absolute inset-y-0 right-1 flex items-center gap-0.5 opacity-0 group-hover:opacity-100 [@media(hover:none)]:static [@media(hover:none)]:opacity-100'>
      {onPin && (
        <button
          onClick={(e) => { e.stopPropagation(); onPin() }}
          title='Keep this tab'
          aria-label={`Keep ${title}`}
          className='p-0.5 rounded hover:bg-border'
        >
          <Pin size={11} />
        </button>
      )}
      {onClose && (
        <button
          onClick={(e) => { e.stopPropagation(); onClose() }}
          title='Close'
          aria-label={`Close ${title}`}
          className='p-0.5 rounded hover:bg-border [@media(hover:none)]:opacity-70'
        >
          <X size={12} />
        </button>
      )}
      </span>}
    </div>
  )
}

const TEXT_KINDS = /\.(md|markdown|txt|log|csv|json|ya?ml)$/i
const IMAGE_KINDS = /\.(png|jpe?g|gif|webp|svg)$/i

/**
 * A document, rendered. Markdown through the chat's own renderer, other text
 * as-is, everything else (PDF, HTML, images) in a frame. It re-reads whenever
 * the file changes on disk.
 */
function DocView({ tab }: { tab: ChatTab }) {
  const version = useTabsStore((s) => s.versions[tab.id] ?? 0)
  const isText = TEXT_KINDS.test(tab.target)
  const [text, setText] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!isText) return
    let cancelled = false
    api.getTabText(tab.conversation_id, tab.id)
      .then((t) => { if (!cancelled) { setText(t); setError(null) } })
      .catch((e: Error) => { if (!cancelled) setError(e.message) })
    return () => { cancelled = true }
  }, [tab.id, tab.conversation_id, isText, version])

  if (error) {
    return (
      <div className='p-6 text-sm text-text-muted'>
        Couldn't open <code>{tab.target}</code>: {error}
      </div>
    )
  }

  const src = `${tabContentUrl(tab)}${tabContentUrl(tab).includes('?') ? '&' : '?'}v=${version}`
  if (!isText) {
    if (IMAGE_KINDS.test(tab.target)) {
      return (
        <div className='flex-1 overflow-auto p-4 flex items-start justify-center'>
          <img src={src} alt={tab.title} className='max-w-full' />
        </div>
      )
    }
    // HTML runs sandboxed (the server sends the same as a CSP): a document is
    // content to read, not an app. PDFs need the browser's own viewer.
    const html = /\.html?$/i.test(tab.target)
    return (
      <iframe
        src={src}
        title={tab.title}
        className='flex-1 w-full border-0 bg-white'
        {...(html ? { sandbox: '' } : {})}
      />
    )
  }

  if (text === null) return <div className='flex-1' data-testid='doc-loading' />
  const markdown = /\.(md|markdown)$/i.test(tab.target)
  return (
    <div className='doc-view flex-1 overflow-y-auto' data-testid='doc-view'>
      {markdown ? (
        <Markdown text={text} className='text-base leading-relaxed max-w-3xl mx-auto px-6 py-5' />
      ) : (
        <pre className='text-xs whitespace-pre-wrap break-words px-5 py-4 font-mono'>{text}</pre>
      )}
    </div>
  )
}

/**
 * A web page beside the chat. Many sites refuse to be framed (and the browser
 * says nothing the page could catch), so the way out is always on screen.
 */
function LinkView({ tab }: { tab: ChatTab }) {
  return (
    <div className='flex-1 min-h-0 flex flex-col'>
      <iframe
        src={tab.target}
        title={tab.title}
        className='flex-1 w-full border-0 bg-white'
        referrerPolicy='no-referrer'
        sandbox='allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox'
      />
      <div className='shrink-0 border-t border-border px-3 py-1.5 text-[11px] text-text-muted flex items-center gap-2'>
        <span className='truncate flex-1'>{tab.target}</span>
        <a href={tab.target} target='_blank' rel='noopener noreferrer' className='shrink-0 hover:text-text-primary'>
          Blank page? Open in a new tab ↗
        </a>
      </div>
    </div>
  )
}
