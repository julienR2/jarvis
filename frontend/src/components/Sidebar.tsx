import { Fragment, useCallback, useEffect, useRef, useState } from 'react'
import { badgeParts } from '../lib/badge'
import ChatBadge from './ChatBadge'
import { useNavigate, useLocation } from 'react-router-dom'
import { BASE_PATH } from '../base'
import { splitEmoji } from '../lib/emoji'
import { useInbox } from '../lib/inbox'
import {
  Plus,
  Clock,
  Link2,
  Archive,
  AppWindow,
  ChevronUp,
  ChevronDown,
  ChevronRight,
  MoreHorizontal,
  Pencil,
  Trash2,
  FolderPlus,
  Settings,
  Moon,
  Sun,
  Monitor,
  BellOff,
  RefreshCw,
  SlidersHorizontal,
  Blocks,
  Globe,
  Hash,
  Brain,
  Search,
  SquarePen,
} from 'lucide-react'
import { useTheme } from '../hooks/useTheme'
import { hasDraft, useDrafts } from '../lib/drafts'
import { reloadApp } from '../lib/reload'
import { useNotifications } from '../hooks/useNotifications'
import { useLongPress } from '../hooks/useLongPress'
import ConversationMenu, {
  type ConversationMenuHandle,
} from './ConversationMenu'
import NameModal from './NameModal'
import SectionPicker from './SectionPicker'
import Popover from './Popover'
import type { Conversation, Section } from '../api'
import { useChatStore } from '../stores/chatStore'
import { api } from '../api'
import { startOfToday, useRecentRuns } from '../lib/runs'
import { routineKindOf, threadTitle } from '../lib/threads'
import { useShallow } from 'zustand/react/shallow'

interface Props {
  onNew: () => void
  onSearch: () => void
  onArchive: (id: string) => void
  onRename: (id: string, title: string) => void
  onMove: (id: string, sectionId: string | null) => void
  onSelect: () => void
  /** Desktop only — omitted on mobile, where `w-64` applies. */
  width?: number
}

/** Collapse state is per-device, so localStorage rather than the DB. */
const COLLAPSE_KEY = 'sidebar-sections-collapsed'
/** The chats whose threads are all listed, not only the ones with news. Per device too. */
const THREADS_OPEN_KEY = 'sidebar-threads-open'
/** The groups whose every chat is listed, not only the latest. Per device too. */
const FULL_KEY = 'sidebar-groups-full'
/** How many chats a group lists before "n more". */
const SHOWN = 3
/**
 * A row's emoji has a column of its own (20px, and the 8px gap after it), so
 * titles line up whether they have one or not. A thread's # starts where its
 * chat's title starts, so it reads as under it.
 */
const ROW_PAD = 10
/** Lucide's # is drawn 2px inside its 12px box: shifted back, the mark itself lines up. */
const HASH_INSET = 2
const THREAD_PAD = ROW_PAD + 28 - HASH_INSET
/**
 * Touch devices never hover, so a hover-revealed section menu would be
 * unreachable there — show it permanently instead.
 */
const CAN_HOVER = window.matchMedia('(hover: hover)').matches
/** Stand-in id for the default group, which has no row of its own. */
const DEFAULT_ID = '__default__'
function readCollapsed(key = COLLAPSE_KEY): string[] {
  try {
    const raw = JSON.parse(localStorage.getItem(key) || '[]')
    return Array.isArray(raw) ? raw.filter((x) => typeof x === 'string') : []
  } catch {
    return []
  }
}

export default function Sidebar({
  onNew,
  onSearch,
  onArchive,
  onRename,
  onMove,
  onSelect,
  width,
}: Props) {
  const createSection = useChatStore((s) => s.createSection)
  const [creatingSection, setCreatingSection] = useState(false)

  const navigate = useNavigate()
  const location = useLocation()

  // Everything the Settings menu opens lights it up.
  const onSettings =
    location.pathname.startsWith('/settings') ||
    location.pathname.startsWith('/routines') ||
    location.pathname === '/archive' ||
    location.pathname === '/browser'

  function handleNav(path: string) {
    // On mobile, fully animate the sidebar closed before navigating, so the
    // back-navigation snapshot the system caches already shows it closed.
    const isMobile = !window.matchMedia('(min-width: 768px)').matches
    if (isMobile) {
      onSelect()
      setTimeout(() => navigate(path), 220)
    } else {
      navigate(path)
    }
  }

  return (
    <aside
      // Width comes from the parent on desktop, where the seam is draggable.
      // Left to `w-64` on mobile: there the sidebar is an overlay, and a width
      // dragged on a laptop has no business narrowing a phone's.
      className={`${width ? '' : 'w-64'} bg-bg-alt flex flex-col h-full shrink-0 safe-area-insets`}
      style={width ? { width } : undefined}
    >
      <div className='px-3 pt-3 pb-1'>
        <div className='mb-2 flex items-center gap-2 pl-1.5'>
          <img src={`${BASE_PATH}/images/jarvis_mark.png`} alt='' className='h-7 w-7' />
          <span className='flex-1 text-[15px] font-semibold text-text-primary'>Jarvis</span>
          <button onClick={onSearch} title={`Search (${MOD} K)`} aria-label='Search' className={HEAD_BUTTON}>
            <Search size={16} />
          </button>
          <button onClick={onNew} title='New chat' aria-label='New chat' className={HEAD_BUTTON}>
            <SquarePen size={16} />
          </button>
        </div>
        <TodayRow active={location.pathname === '/'} onNav={() => handleNav('/')} />
        {creatingSection && (
          <NameModal
            title='New category'
            placeholder='Work, Home, a project…'
            confirmLabel='Create'
            onSubmit={(name) => createSection(name)}
            onClose={() => setCreatingSection(false)}
          />
        )}
      </div>

      {/* Scrollable list */}
      {/* Groups sit tight against each other; the breathing room lives *inside* an
          expanded group (see SectionGroup) so a run of collapsed headers reads as
          a compact list rather than a widely spaced one. */}
      <div className='flex-1 overflow-y-auto px-3 pb-2 flex flex-col'>
        <ChatList onNav={handleNav} onArchive={onArchive} onRename={onRename} onMove={onMove} />
      </div>

      <div className='px-3 pb-3 pt-1'>
        <SettingsMenu active={onSettings} path={location.pathname} onNav={handleNav} onNewCategory={() => setCreatingSection(true)} />
      </div>
    </aside>
  )
}

const HEAD_BUTTON = 'p-1.5 rounded-lg text-text-muted hover:text-text-primary hover:bg-surface2 transition-colors'
const MOD = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl'

/** Home: how many chats have something new, and a dot for the most urgent signal. */
function TodayRow({ active, onNav }: { active: boolean; onNav: () => void }) {
  const { entries } = useInbox()
  return (
    <button
      onClick={onNav}
      style={{ paddingLeft: ROW_PAD }}
      className={`flex h-8 w-full items-center gap-2 rounded-lg pr-3 text-sm font-medium text-text-primary transition-colors ${active ? ROW_ACTIVE : 'hover:bg-surface2'}`}
    >
      <span className='flex w-5 justify-center'><Sun size={16} className='text-accent' /></span>
      <span>Today</span>
      <span className='ml-auto flex items-center gap-2'>
        <StatusDot />
        {entries.length > 0 && <span className='text-xs tabular-nums text-text-muted' title={`${entries.length} with something new`} data-testid='today-count'>{entries.length}</span>}
      </span>
    </button>
  )
}

/** The row you are on: a chip of the sheet's own colour. */
const ROW_ACTIVE = 'bg-surface text-text-primary shadow-sm ring-1 ring-border/60'

/**
 * The chats by topic — sections in their own order, then the default group
 * last; inside each, most recent activity first (the store's list order) —
 * each with its threads under it and its unread marks.
 * `onNav` gets the address of what was tapped: `/c/<id>`,
 * `/c/<chat>?thread=<id>`, or `/t/<topic>`.
 */
function ChatList({ onNav, onArchive, onRename, onMove }: {
  onNav: (path: string) => void
  onArchive: (id: string) => void
  onRename: (id: string, title: string) => void
  onMove: (id: string, sectionId: string | null) => void
}) {
  const conversations = useChatStore(
    useShallow((s) => s.order.map((id) => s.conversations[id])),
  )
  const sections = useChatStore(useShallow((s) => s.sections))
  const [collapsed, setCollapsed] = useState<string[]>(readCollapsed)
  const [full, setFull] = useState<string[]>(() => readCollapsed(FULL_KEY))
  const [threadsOpen, setThreadsOpen] = useState<string[]>(() => readCollapsed(THREADS_OPEN_KEY))

  useEffect(() => {
    localStorage.setItem(COLLAPSE_KEY, JSON.stringify(collapsed))
  }, [collapsed])
  useEffect(() => {
    localStorage.setItem(FULL_KEY, JSON.stringify(full))
  }, [full])
  useEffect(() => {
    localStorage.setItem(THREADS_OPEN_KEY, JSON.stringify(threadsOpen))
  }, [threadsOpen])
  const toggleThreads = useCallback(
    (id: string) => setThreadsOpen((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id])),
    [],
  )
  const toggleCollapsed = useCallback((id: string) => {
    setCollapsed((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    )
  }, [])

  const { entries } = useInbox()
  const signals = new Map(entries.filter((e) => e.reason === 'action').map((e) => [e.conv.id, e.failed ? 'failed' as const : 'waiting' as const]))

  const location = useLocation()
  // A conversation under another (a thread) is listed under it, not here.
  const openThread = new URLSearchParams(location.search).get('thread')
  const isOpen = (c: Conversation) => location.pathname === `/c/${c.id}` || openThread === c.id
  const byId = new Map(conversations.filter(Boolean).map((c) => [c.id, c]))
  const chats = conversations.filter((c) => c && !(c.parent_id && byId.has(c.parent_id)) && (!c.archived_at || isOpen(c)))
  const groups: { id: string; section: Section | null; convs: Conversation[] }[] = [
    ...sections.map((section) => ({
      id: section.id,
      section,
      convs: chats.filter((c) => c.section_id === section.id),
    })),
    {
      id: DEFAULT_ID,
      section: null,
      convs: chats.filter((c) => !c.section_id),
    },
  ]
  const children = useNestedThreads(conversations, byId, isOpen, threadsOpen)

  return (
    <>
      {chats.length === 0 && (
        <div className='px-3 py-6 text-text-muted text-xs text-center'>
          No conversations yet
        </div>
      )}
      {groups.map((group, i) => (
        <SectionGroup
          key={group.id}
          section={group.section}
          convs={group.convs}
          collapsed={collapsed.includes(group.id)}
          onToggle={() => toggleCollapsed(group.id)}
          full={full.includes(group.id)}
          onToggleFull={() => setFull((prev) => (prev.includes(group.id) ? prev.filter((x) => x !== group.id) : [...prev, group.id]))}
          signals={signals}
          canMoveUp={i > 0}
          canMoveDown={!!group.section && i < sections.length - 1}
          activePath={location.pathname}
          activeThread={openThread}
          onNav={onNav}
          onArchive={onArchive}
          onRename={onRename}
          onMove={onMove}
          childrenOf={children}
          threadsOpen={threadsOpen}
          onToggleThreads={toggleThreads}
        />
      ))}
    </>
  )
}

/**
 * One collapsible sidebar group. `section` is null for the default "Chats" group,
 * which can't be renamed, moved, or deleted — and has no page: a topic's name
 * opens its page, the chevron beside it folds the list.
 */
function SectionGroup({
  section,
  convs,
  collapsed,
  onToggle,
  full,
  onToggleFull,
  signals,
  canMoveUp,
  canMoveDown,
  activePath,
  activeThread,
  onNav,
  onArchive,
  onRename,
  onMove,
  childrenOf,
  threadsOpen,
  onToggleThreads,
}: {
  section: Section | null
  convs: Conversation[]
  collapsed: boolean
  onToggle: () => void
  /** Every chat listed, rather than the latest and those with something to say. */
  full: boolean
  onToggleFull: () => void
  /** What waits on the person, by conversation. */
  signals: Map<string, Signal>
  canMoveUp: boolean
  canMoveDown: boolean
  activePath: string
  /** The thread open beside the chat (`?thread=`): threads live in their chat's side pane. */
  activeThread?: string | null
  onNav: (path: string) => void
  onArchive: (id: string) => void
  onRename: (id: string, title: string) => void
  onMove: (id: string, sectionId: string | null) => void
  /** The threads to show under each chat (useNestedThreads). */
  childrenOf: Map<string, ChatThreads>
  threadsOpen: string[]
  onToggleThreads: (id: string) => void
}) {
  const renameSection = useChatStore((s) => s.renameSection)
  const deleteSection = useChatStore((s) => s.deleteSection)
  const moveSection = useChatStore((s) => s.moveSection)
  const createConversation = useChatStore((s) => s.createConversation)
  const [renaming, setRenaming] = useState(false)

  const unread = convs.reduce((n, c) => n + (c.unread_count || 0), 0)
  const appCount = convs.reduce((n, c) => n + badgeParts(c).app, 0)
  // Collapsed groups still show the open conversation, so navigating into one
  // never makes it disappear.
  const isActive = (id: string) => activePath === `/c/${id}` || activeThread === id
  const leadsToOpen = (id: string): boolean => isActive(id) || !!childrenOf.get(id)?.shown.some((t) => isActive(t.id))
  const drafts = useDrafts()
  // Past the latest few, a chat is listed for a reason: open, unread, waiting,
  // a thread of it shown, or a message begun there.
  const speaks = (c: Conversation) => {
    const { app, unread: news } = badgeParts(c)
    return leadsToOpen(c.id) || app > 0 || news > 0 || signals.has(c.id) || hasDraft(drafts[c.id])
      || !!childrenOf.get(c.id)?.shown.length
  }
  const latest = convs.filter((c, i) => i < SHOWN || speaks(c))
  // "1 more" would take the very line the chat could have.
  const rest = convs.length - latest.length > 1 ? convs.length - latest.length : 0
  const visible = collapsed ? convs.filter((c) => leadsToOpen(c.id)) : full || !rest ? convs : latest
  // Under a chat, its threads — one level, however deep they sit (a thread of
  // a thread is listed with the others). Folded group: only the open one.
  const threadRows = (chatId: string): React.ReactNode =>
    (childrenOf.get(chatId)?.shown ?? [])
      .filter((t) => !collapsed || isActive(t.id))
      .map((t) => (
        <ConvItem
          key={t.id}
          conv={t}
          depth={1}
          signal={signals.get(t.id)}
          active={isActive(t.id)}
          onNav={() => onNav(`/c/${chatId}?thread=${t.id}`)}
          onArchive={() => onArchive(t.id)}
          onRename={(title) => onRename(t.id, title)}
          onMove={(sectionId) => onMove(t.id, sectionId)}
        />
      ))

  return (
    // Top padding stays put whether open or closed, so toggling doesn't nudge the
    // header down; only the bottom grows, which is what sets an expanded group apart.
    <div
      className={`gap-px flex flex-col ${collapsed ? 'pt-1.5' : 'pt-1.5 pb-2.5'}`}
    >
      {/* Same height as a chat row (py-1.5 + a 20px line), so a topic reads as an
          entry of the list rather than a thinner label squeezed between rows. */}
      <div className={`h-8 flex items-center group/section pr-1.5 rounded-lg ${section && activePath === `/t/${section.id}` ? ROW_ACTIVE : ''}`}>
        <button
          onClick={section ? () => onNav(`/t/${section.id}`) : onToggle}
          title={section ? 'Open the category' : undefined}
          style={{ paddingLeft: ROW_PAD }}
          className={`min-w-0 self-stretch flex items-center text-[13px] font-semibold transition-colors ${section && activePath === `/t/${section.id}` ? 'text-text-primary' : 'text-text-secondary hover:text-text-primary'}`}
        >
          <span className='truncate'>{section ? splitEmoji(section.name)[1] : 'Chats'}</span>
        </button>
        {/* Folding is rare: its arrow shows on hover, and while folded. */}
        <button
          onClick={onToggle}
          title={collapsed ? 'Show the chats' : 'Fold the chats'}
          aria-label={`${collapsed ? 'Expand' : 'Collapse'} ${section ? section.name : 'Chats'}`}
          className={`shrink-0 self-stretch px-1.5 text-text-muted/70 hover:text-text-secondary transition-opacity ${collapsed || !CAN_HOVER ? '' : 'opacity-0 group-hover/section:opacity-100 focus-visible:opacity-100'}`}
        >
          <ChevronRight size={12} className={`transition-transform ${collapsed ? '' : 'rotate-90'}`} />
        </button>
        <span className='flex-1' />
        {/* Only what waits is worth a badge here — a plain chat count on every group
            was more noise than signal. An empty group still reads as empty via
            its "Empty — move a chat here" row, which a collapsed one never shows. */}
        {collapsed && <ChatBadge app={appCount} unread={unread} small />}
        {section && (
          <SectionMenu
            canMoveUp={canMoveUp}
            canMoveDown={canMoveDown}
            onNewChat={async () => {
              const conv = await createConversation(undefined, section.id)
              onNav(`/c/${conv.id}`)
            }}
            onRename={() => setRenaming(true)}
            onMoveUp={() => moveSection(section.id, -1)}
            onMoveDown={() => moveSection(section.id, 1)}
            onDelete={() => {
              if (
                confirm(
                  `Delete the category "${section.name}"? Its chats move back to Chats; its brief is lost.`,
                )
              )
                deleteSection(section.id)
            }}
          />
        )}
      </div>
      {renaming && section && (
        <NameModal
          title='Rename category'
          initialValue={section.name}
          onSubmit={(name) => renameSection(section.id, name)}
          onClose={() => setRenaming(false)}
        />
      )}
      {visible.map((conv) => (
        <Fragment key={conv.id}>
          <ConvItem
            conv={conv}
            signal={signals.get(conv.id)}
            active={activePath === `/c/${conv.id}`}
            onNav={() => onNav(`/c/${conv.id}`)}
            onNewThread={conv.parent_id ? undefined : () => onNav(`/c/${conv.id}?thread=new`)}
            onArchive={() => onArchive(conv.id)}
            onRename={(title) => onRename(conv.id, title)}
            onMove={(sectionId) => onMove(conv.id, sectionId)}
            threads={
              childrenOf.get(conv.id)?.total
                ? { open: threadsOpen.includes(conv.id), onToggle: () => onToggleThreads(conv.id) }
                : undefined
            }
          />
          {threadRows(conv.id)}
        </Fragment>
      ))}
      {!collapsed && rest > 0 && (
        <button
          onClick={onToggleFull}
          style={{ paddingLeft: ROW_PAD + 28 }}
          className='py-1 pr-3 text-left text-[12.5px] text-text-muted transition-colors hover:text-text-primary'
        >
          {full ? 'Show fewer' : `${rest} more`}
        </button>
      )}
      {!collapsed && convs.length === 0 && (
        <div style={{ paddingLeft: ROW_PAD }} className='pr-3 py-1 text-[12px] text-text-muted'>
          {section ? 'Empty — move a chat here' : 'No chats'}
        </div>
      )}
    </div>
  )
}

/** Per-section ⋯ menu. Reordering is up/down rather than drag-and-drop. */
function SectionMenu({
  canMoveUp,
  canMoveDown,
  onNewChat,
  onRename,
  onMoveUp,
  onMoveDown,
  onDelete,
}: {
  canMoveUp: boolean
  canMoveDown: boolean
  onNewChat: () => void
  onRename: () => void
  onMoveUp: () => void
  onMoveDown: () => void
  onDelete: () => void
}) {
  const [open, setOpen] = useState(false)
  const btnRef = useRef<HTMLButtonElement>(null)

  return (
    <div className='relative shrink-0'>
      <button
        ref={btnRef}
        onClick={() => setOpen((o) => !o)}
        title='Category options'
        className={`p-1 rounded-lg text-text-muted hover:text-text-primary hover:bg-surface2 transition-colors ${
          open
            ? 'bg-surface2 text-text-primary'
            : CAN_HOVER
              ? 'hidden group-hover/section:block'
              : 'block'
        }`}
      >
        <MoreHorizontal size={14} />
      </button>
      <Popover anchor={btnRef} open={open} onClose={() => setOpen(false)} className='min-w-[150px] bg-surface border border-border rounded-xl shadow-md/5 p-1'>
          <MenuButton
            icon={<Plus size={14} />}
            label='New chat'
            onClick={() => {
              setOpen(false)
              onNewChat()
            }}
          />
          <MenuButton
            icon={<Pencil size={14} />}
            label='Rename'
            onClick={() => {
              setOpen(false)
              onRename()
            }}
          />
          {canMoveUp && (
            <MenuButton
              icon={<ChevronUp size={14} />}
              label='Move up'
              onClick={() => {
                setOpen(false)
                onMoveUp()
              }}
            />
          )}
          {canMoveDown && (
            <MenuButton
              icon={<ChevronDown size={14} />}
              label='Move down'
              onClick={() => {
                setOpen(false)
                onMoveDown()
              }}
            />
          )}
          <MenuButton
            icon={<Trash2 size={14} />}
            label='Delete'
            danger
            onClick={() => {
              setOpen(false)
              onDelete()
            }}
          />
      </Popover>
    </div>
  )
}

function MenuButton({
  icon,
  label,
  danger,
  onClick,
}: {
  icon: React.ReactNode
  label: string
  danger?: boolean
  onClick: () => void
}) {
  return (
    <button
      onClick={onClick}
      className={`w-full flex items-center gap-2.5 px-2 py-1.5 text-sm rounded-lg hover:bg-surface2 transition-colors ${
        danger ? 'text-danger' : 'text-text-secondary'
      }`}
    >
      {icon}
      {label}
    </button>
  )
}

/** A question or an approval waiting, or a routine that failed. */
type Signal = 'waiting' | 'failed'

function ConvItem({
  conv,
  signal,
  active,
  onNav,
  onArchive,
  onRename,
  onMove,
  onNewThread,
  depth = 0,
  threads,
}: {
  conv: Conversation
  signal?: Signal
  /** 1 for a thread listed under its chat, 0 for the chat itself. */
  depth?: number
  /** A chat that has threads: whether all of them are listed, and the switch. */
  threads?: { open: boolean; onToggle: () => void }
  active: boolean
  onNav: () => void
  onArchive: () => void
  onRename: (title: string) => void
  onMove: (sectionId: string | null) => void
  /** A side chat of it, opened beside it (`?thread=new`). Not on a thread: threads go one level deep. */
  onNewThread?: () => void
}) {
  const nested = depth > 0
  const [emoji, name] = splitEmoji(conv.title)
  const menuRef = useRef<ConversationMenuHandle>(null)
  const containerRef = useRef<HTMLDivElement>(null)
  const unread = conv.unread_count > 0 && !active
  // The numbers: what its app set (jarvis.setBadge), and its unread replies.
  const badge = badgeParts(conv, active)
  // Something typed or attached here and left unsent — shown, as in Slack,
  // on the chats you are not in.
  const drafted = useDrafts((s) => hasDraft(s[conv.id])) && !active
  const [renaming, setRenaming] = useState(false)
  const [moving, setMoving] = useState(false)

  const longPress = useLongPress(() => {
    menuRef.current?.open()
  })

  return (
    <>
      {renaming && (
        <NameModal
          title='Edit name'
          initialValue={conv.title}
          onSubmit={(title) => {
            if (title !== conv.title) onRename(title)
          }}
          onClose={() => setRenaming(false)}
        />
      )}
      {moving && (
        <SectionPicker
          currentId={conv.section_id}
          onPick={onMove}
          onClose={() => setMoving(false)}
        />
      )}
      <div
        ref={containerRef}
        onClick={onNav}
        {...longPress}
        style={{ paddingLeft: nested ? THREAD_PAD : ROW_PAD }}
        className={`
          relative flex items-center pr-3 ${nested ? 'py-1' : 'py-1.5'} rounded-lg cursor-pointer group select-none transition-colors gap-2
          ${active ? ROW_ACTIVE : 'text-text-secondary hover:bg-surface2'}
        `}
      >
        {nested && (
          <span className='shrink-0 flex items-center'>
            <Hash size={12} className='text-text-muted/70' />
          </span>
        )}
        <span
          className={`flex-1 overflow-hidden text-ellipsis whitespace-nowrap ${nested ? 'text-[13px]' : 'text-sm'} min-w-0 ${unread ? 'font-medium text-text-primary' : nested && !active ? 'text-text-muted' : ''}`}
        >
          {nested ? threadTitle(conv.title) : (
            <>
              {/* No emoji: a dot holds the column (drawn, not text). */}
              <span className={`mr-1 inline-block w-5 text-center ${emoji ? '' : "text-text-muted before:content-['·']"}`}>{emoji}</span>{' '}
              {name}
            </>
          )}
        </span>
        {/* List all its threads, or only the ones with news. Shown on hover, and
            always once open. */}
        {threads && (
          <button
            type='button'
            onClick={(e) => {
              e.stopPropagation()
              threads.onToggle()
            }}
            title={threads.open ? 'Only the threads with news' : 'All its threads'}
            aria-label={threads.open ? 'Hide its threads' : 'Show its threads'}
            aria-expanded={threads.open}
            className={`-my-0.5 h-5 w-5 shrink-0 items-center justify-center rounded text-text-muted/60 hover:text-text-secondary ${threads.open || !CAN_HOVER ? 'flex' : 'hidden group-hover:flex'}`}
          >
            <ChevronRight size={11} className={`transition-transform ${threads.open ? 'rotate-90' : ''}`} />
          </button>
        )}
        <span className='flex items-center gap-2 shrink-0'>
          {drafted && (
            <span title='Draft' data-testid='draft-marker'>
              <Pencil size={11} className='text-accent' />
            </span>
          )}
          {!!conv.is_dossier && (
            <span title='Dossier — keeps a memory of its own' data-testid='dossier-mark'>
              <Brain size={11} className='text-accent' />
            </span>
          )}
          {!!conv.app_path && (
            <span title='App'>
              <AppWindow size={11} className='text-text-muted' />
            </span>
          )}
          {/* What feeds it besides you: a schedule, or a webhook. */}
          {routineKindOf(conv) === 'cron' && (
            <span title='Runs on a schedule' data-testid='routine-mark'>
              <Clock size={11} className='text-text-muted' />
            </span>
          )}
          {routineKindOf(conv) === 'webhook' && (
            <span title='Runs when its webhook is called' data-testid='routine-mark'>
              <Link2 size={11} className='text-text-muted' />
            </span>
          )}
        </span>
        {signal && !active && (
          signal === 'failed'
            ? <span className='shrink-0 h-2 w-2 rounded-full bg-danger' title='A run failed' data-testid='failed-dot' />
            : <span className='shrink-0 h-2 w-2 rounded-full bg-warning' title='Waiting for you' data-testid='waiting-dot' />
        )}
        <ChatBadge app={badge.app} unread={badge.unread} />
        <ConversationMenu
          ref={menuRef}
          conversationId={conv.id}
          onArchive={onArchive}
          onRename={() => setRenaming(true)}
          // A thread lives in its chat: it has no category of its own.
          onMove={nested ? undefined : () => setMoving(true)}
          onNewThread={onNewThread}
          triggerClassName='hidden group-hover:flex'
          compact
        />
      </div>
    </>
  )
}

const SETTINGS_ITEMS: { path: string; label: string; hint: string; icon: React.ReactNode }[] = [
  { path: '/settings', label: 'General', hint: 'Appearance, notifications, API keys', icon: <SlidersHorizontal size={14} /> },
  { path: '/routines', label: 'Routines', hint: 'What Jarvis does on its own', icon: <Clock size={14} /> },
  { path: '/settings/customize', label: 'Capabilities', hint: 'Models, connectors, apps, skills', icon: <Blocks size={14} /> },
  { path: '/browser', label: 'Browser', hint: 'The logged-in Chromium', icon: <Globe size={14} /> },
  { path: '/archive', label: 'Archive', hint: 'Put away, kept a week', icon: <Archive size={14} /> },
]

/**
 * Settings is a menu of the rarely-visited places, not a page of tabs: each
 * entry is a page of its own, so none is squeezed into a tab's shape.
 */
function SettingsMenu({ active, path, onNav, onNewCategory }: { active: boolean; path: string; onNav: (path: string) => void; onNewCategory: () => void }) {
  const { permission, requestPermission } = useNotifications()
  const { theme, preference, cycle } = useTheme()
  const [open, setOpen] = useState(false)
  const btnRef = useRef<HTMLButtonElement>(null)
  const current = (p: string) => path === p
  return (
    <>
      <button
        ref={btnRef}
        onClick={() => setOpen((o) => !o)}
        aria-haspopup='menu'
        aria-expanded={open}
        style={{ paddingLeft: ROW_PAD }}
        className={`w-full text-left h-8 pr-3 text-sm rounded-lg flex items-center gap-2 transition-colors ${
          active ? ROW_ACTIVE : open ? 'text-text-primary bg-surface2' : 'text-text-secondary hover:text-text-primary hover:bg-surface2'
        }`}
      >
        <span className='flex w-5 justify-center'><Settings size={15} /></span>
        Settings
      </button>
      <Popover anchor={btnRef} open={open} onClose={() => setOpen(false)} placement='top-start' className='w-64 bg-surface border border-border rounded-xl shadow-md/5 p-1'>
        <div role='menu'>
          {SETTINGS_ITEMS.map((item) => (
            <button
              key={item.path}
              role='menuitem'
              onClick={() => { setOpen(false); onNav(item.path) }}
              className={`w-full flex items-start gap-2.5 px-2 py-1.5 rounded-lg text-left transition-colors ${current(item.path) ? 'bg-selected' : 'hover:bg-surface2'}`}
            >
              <span className='mt-0.5 text-text-muted'>{item.icon}</span>
              <span className='min-w-0'>
                <span className='block text-sm text-text-primary'>{item.label}</span>
                <span className='block text-[11px] text-text-muted truncate'>{item.hint}</span>
              </span>
            </button>
          ))}
          <div className='my-1 h-px bg-border' />
          <MenuButton icon={<FolderPlus size={14} />} label='New category' onClick={() => { setOpen(false); onNewCategory() }} />
          {permission !== 'granted' && (
            <MenuButton icon={<BellOff size={14} />} label='Enable notifications' onClick={() => { setOpen(false); requestPermission() }} />
          )}
          {/* Stays open: the theme goes round, and you see it change. */}
          <MenuButton
            icon={preference === 'system' ? <Monitor size={14} /> : theme === 'dark' ? <Moon size={14} /> : <Sun size={14} />}
            label={`Theme: ${preference}`}
            onClick={cycle}
          />
          <MenuButton icon={<RefreshCw size={14} />} label='Reload app' onClick={reloadApp} />
        </div>
      </Popover>
    </>
  )
}

/**
 * Today's signal, in order of urgency: something waits on you (amber),
 * something is running now (accent, pulsing), something failed today (red).
 * Read from the shared recent runs feed. Today is where all three are acted on,
 * so the dot sits on its entry — there is no Activity page to point at.
 */
function StatusDot() {
  const { runs } = useRecentRuns()
  const startOfDay = startOfToday()
  const waiting = !!runs?.some((r) => r.status === 'needs_you')
  const running = !waiting && !!runs?.some((r) => r.status === 'running')
  const failedToday = !!runs?.some((r) => r.status === 'error' && r.started_at >= startOfDay)
  if (waiting) return <span className='h-2 w-2 rounded-full bg-warning' title='Jarvis is waiting for you' data-testid='activity-waiting' />
  if (running) return <span className='h-2 w-2 rounded-full bg-accent animate-pulse' title='Something is running' data-testid='activity-running' />
  if (failedToday) return <span className='h-2 w-2 rounded-full bg-danger' title='Something failed today' data-testid='activity-failed' />
  return null
}

/** A chat's threads in the sidebar: the ones listed, and how many it has. */
interface ChatThreads {
  shown: Conversation[]
  total: number
}

/**
 * Which threads show under which chat. Every thread is listed under its
 * top-level chat, one level, however deep it sits. Listed: the open one, and
 * the ones with something for you (unread, a question waiting) — or all of
 * them, for a chat whose threads were unfolded, its routines' conversations
 * aside (those are on the Routines page). Put away, a thread shows only
 * while open. A conversation whose parent is gone sits at the top.
 */
function useNestedThreads(
  conversations: Conversation[],
  byId: Map<string, Conversation>,
  isOpen: (c: Conversation) => boolean,
  unfolded: string[],
): Map<string, ChatThreads> {
  const rootOf = (c: Conversation): string | null => {
    const seen = new Set<string>()
    let cur = c
    while (cur.parent_id && byId.has(cur.parent_id)) {
      // A loop in the data lists nothing rather than spinning forever.
      if (seen.has(cur.id)) return null
      seen.add(cur.id)
      cur = byId.get(cur.parent_id)!
    }
    return cur.id === c.id ? null : cur.id
  }
  const out = new Map<string, ChatThreads>()
  for (const c of conversations) {
    if (!c?.parent_id) continue
    const root = rootOf(c)
    if (!root) continue
    const entry = out.get(root) ?? { shown: [], total: 0 }
    // A routine's conversation is not a thread to go through: it is listed
    // only with something for you, never for being there.
    const listed = !c.archived_at && !routineKindOf(c)
    if (listed) entry.total++
    const news = !c.archived_at && (c.unread_count > 0 || !!c.pending_question)
    if (isOpen(c) || news || (listed && unfolded.includes(root))) entry.shown.push(c)
    out.set(root, entry)
  }
  return out
}
