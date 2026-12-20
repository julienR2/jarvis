import { Fragment, useState, useEffect, useMemo, useRef, useCallback, useContext } from 'react'
import { BASE_PATH } from '../base'
import { createPortal } from 'react-dom'
import { useParams, useNavigate, useSearchParams } from 'react-router-dom'
import ReactMarkdown from 'react-markdown'
import rehypeRaw from 'rehype-raw'
import remarkGfm from 'remark-gfm'
import { Loader2, ArrowDown, EyeOff, FileText, Hash, Clock, Link2, Archive, MessageCircle, MessageSquare, Minimize2, PanelRight, PanelRightClose, Maximize2, LayoutGrid } from 'lucide-react'
import {
  api,
  APPS_ORIGIN,
  IN_LAUNCHER,
  pendingQuestionOf,
  reviewOf,
  type Message,
  type Attachment,
  type Conversation,
  type ReplyTo,
  type Run,
} from '../api'
import { useChatStore } from '../stores/chatStore'
import { useChatEvents } from '../hooks/useChatEvents'
import MessageBubble, { Markdown, liveStatus, markdownComponents } from './MessageBubble'
import ChatInput, { type VoiceExtras } from './ChatInput'
import { DEFAULT_EFFORT, modelName, useModelCatalogue } from './ModelSelector'
import AppPreview from './AppPreview'
import { legacyStorageFor } from '../lib/appStorageHandover'
import { ARCHIVED_KEY, PaneBody, TabActions, TabStrip, docItem, type StripDrag, type StripEntry, type StripItem } from './SidePanel'
import { arrange, areaOf, EMPTY_PLACEMENT, moveTab, readPlacement, savePlacement, withoutTab, type Area, type Placement } from '../lib/tabAreas'
import ArchivedThreads from './ArchivedThreads'
import { useChatTabs, useTabsStore } from '../stores/tabsStore'
import { PanelOpenerContext, usePanelOpener } from '../lib/panelOpener'
import ResizeHandle from './ResizeHandle'
import { useIsDesktop } from '../hooks/useIsDesktop'
import { useLauncherSheet } from '../hooks/useLauncherSheet'
import { SidebarToggle } from './ContentLayout'
import RunsPill from './RunsPill'
import RunBlock from './RunBlock'
import { RoutineChip } from './RoutineCard'
import ThreadPanel from './ThreadPanel'
import { useShallow } from 'zustand/react/shallow'
import { createRoutine, routineOf, ROUTINE_CHANGED_EVENT, type Routine } from '../lib/routines'
import { archiveDeadline, isActiveThread, isForeignRun, readThreadTabs, routineKindOf, saveThreadTabs, ThreadOpenerContext } from '../lib/threads'
import SelectionReply from './SelectionReply'
import { chatTranscript, groupMessagesByDay, isFinishedReply, isQuietMessage } from '../lib/transcript'
import { answerFromComposer } from './AnswerCard'
import ReviewCard from './ReviewCard'
import { useOutbox, type Outgoing } from '../lib/outbox'
import { drafts, settleUploads, spoken } from '../lib/drafts'
import { readPaneView, savePaneView, type PaneView } from '../lib/paneView'

/** Shared so the jump button can find the divider without threading a ref
 *  through the day-grouping list. */
const UNREAD_ANCHOR_ID = 'unread-anchor'

/** The app pane's share of the split, and what double-click returns to (w-2/5). */
const APP_DEFAULT_PCT = 40
const APP_MIN_PCT = 20
const APP_MAX_PCT = 75
const APP_PCT_KEY = 'app-pane-pct'
/** The title bar's layout button: the side panel's toggle, or Show chat. */
const TITLE_BUTTON = 'inline-flex items-center gap-1.5 rounded-lg px-1.5 py-1 text-[12px] text-text-muted transition-colors hover:bg-surface2 hover:text-text-primary'
const TAB_ACTION = 'p-1.5 rounded-lg text-text-muted hover:text-text-primary hover:bg-surface2 transition-colors'

function readAppPct(): number {
  try {
    const raw = Number(localStorage.getItem(APP_PCT_KEY))
    return raw >= APP_MIN_PCT && raw <= APP_MAX_PCT ? raw : APP_DEFAULT_PCT
  } catch {
    return APP_DEFAULT_PCT
  }
}

import ConversationMenu from './ConversationMenu'
import SectionPicker from './SectionPicker'
import type { Recording } from '../lib/dictation'

const EMPTY_MESSAGES: readonly Message[] = []

interface ShareIntent {
  title?: string
  text?: string
  url?: string
  files?: File[]
}

interface Props {
  /** Overrides the route param — a thread drawn in another chat's panel. */
  conversationId?: string
  /**
   * Drawn inside another chat's thread panel: no title bar (the panel has its
   * own), no side pane, no threads of its own, and the address bar isn't its.
   */
  embedded?: boolean
  initialMessage?: string | null
  onInitialMessageConsumed?: () => void
  initialFiles?: File[] | null
  onInitialFilesConsumed?: () => void
  shareIntent?: ShareIntent | null
  onShareIntentConsumed?: () => void
}

export default function ChatView({
  conversationId: conversationIdProp,
  initialMessage,
  onInitialMessageConsumed,
  initialFiles,
  onInitialFilesConsumed,
  shareIntent,
  onShareIntentConsumed,
  embedded,
}: Props) {
  const { id: routeId } = useParams<{ id: string }>()
  const conversationId = conversationIdProp ?? routeId
  const navigate = useNavigate()

  const conv = useChatStore((s) =>
    conversationId ? s.conversations[conversationId] : undefined,
  )
  const messages = useChatStore(
    (s) =>
      (conversationId ? s.messages[conversationId] : undefined) ??
      (EMPTY_MESSAGES as Message[]),
  )
  const isProcessing = useChatStore((s) =>
    conversationId ? !!s.processing[conversationId] : false,
  )
  // NB: the live streaming buffer is deliberately *not* subscribed here. It
  // changes many times a second, and ChatView renders the whole message list —
  // every delta would re-run ReactMarkdown for every bubble in the conversation.
  // LiveTurn subscribes for itself.
  const loaded = useChatStore((s) =>
    conversationId ? !!s.convsLoaded[conversationId] : false,
  )
  const hasMore = useChatStore((s) =>
    conversationId ? !!s.hasMore[conversationId] : false,
  )
  const unreadAnchor = useChatStore((s) =>
    conversationId ? s.unreadAnchor[conversationId] ?? null : null,
  )
  const recentRuns = useChatStore((s) =>
    conversationId ? s.recentRuns[conversationId] : undefined,
  )
  // Lets the transcript markers name their run without scanning the list once
  // per marker. Rebuilt only when the runs change, not on every message.
  const runsById = useMemo(
    () => new Map((recentRuns ?? []).map((r) => [r.id, r])),
    [recentRuns],
  )

  const title = conv?.title ?? ''
  const hasApp = !!conv?.app_path && !embedded
  // The turn is parked on this until it is answered — the card at the bottom.
  const pending = useMemo(() => pendingQuestionOf(conv), [conv?.pending_question])
  // While anything is open the composer answers it, never queues behind it: for
  // a question what is typed or dictated is the free-form option, files
  // included; for an approval it is a reply instead of a yes.
  const composerAnswers = !!pending

  // The app link, the only share: a token scoped to this app alone,
  // rotatable, and carrying none of the account rights the session JWT does.
  // Kept with the id it belongs to: across a chat switch the previous token
  // used to go out with the new chat's slug, the backend refused the pair and
  // the pane showed "Not found" until the right one arrived. A token for
  // another conversation now counts as no token at all.
  const [appShare, setAppShare] = useState<{ id: string; token: string } | null>(null)
  useEffect(() => {
    if (!hasApp || !conversationId) return
    let cancelled = false
    api.getAppToken(conversationId)
      .then(({ token }) => { if (!cancelled) setAppShare({ id: conversationId, token }) })
      .catch(() => { /* link stays hidden until the token resolves */ })
    return () => { cancelled = true }
  }, [hasApp, conversationId])
  const appShareToken = appShare && appShare.id === conversationId ? appShare.token : ''
  const appShareUrl =
    hasApp && appShareToken
      ? `${APPS_ORIGIN || BASE_PATH}/api/apps/${conv!.app_path!.replace(/^apps\//, '')}/index.html?token=${appShareToken}`
      : undefined
  const notify: Conversation['notify'] = conv?.notify ?? 'auto'
  // `null` on the row means "the instance default", which depends on the
  // configured providers and which one is marked default — so it has to come
  // from the catalogue, not the compiled-in fallback. Using the constant here
  // showed Opus 5 on a gateway-default instance while the turn ran on the
  // gateway's model: the picker disagreed with what actually answered.
  const catalogueDefault = useModelCatalogue().default
  // The picker belongs to the input: a pick applies to the next message only,
  // and is saved by sending it. Until then it is local, keyed to this chat so
  // switching conversations never carries it along.
  const [picked, setPicked] = useState<{ id: string; model: string; effort: Conversation['effort'] } | null>(null)
  const pick = picked && picked.id === conversationId ? picked : null
  const model = pick?.model ?? conv?.model ?? catalogueDefault
  const effort = pick?.effort ?? conv?.effort ?? DEFAULT_EFFORT
  // Warm the agent's session before the message, so its cold start (the CLI,
  // its MCP servers, the transcript resume) overlaps reading and typing
  // rather than following the send. On open only for a chat with history —
  // opening the app lands on an empty one, and most of those never get a
  // message — and on typing at most every few minutes. The engine ignores a
  // warm for a live session and skips it at its cap, so this is cheap to over-call.
  const lastWarm = useRef<{ id: string; at: number } | null>(null)
  const warm = useCallback(() => {
    if (!conversationId || conv?.is_private) return
    const last = lastWarm.current
    if (last && last.id === conversationId && Date.now() - last.at < 5 * 60_000) return
    lastWarm.current = { id: conversationId, at: Date.now() }
    api.warmConversation(conversationId, model, effort).catch(() => {})
  }, [conversationId, conv?.is_private, model, effort])
  const hasHistory = loaded && messages.length > 0
  useEffect(() => {
    if (hasHistory) warm()
  }, [hasHistory, warm])
  // An answer names its model only when it differs from the answer before, so
  // a chat on one model reads as it always did and a switch is visible where
  // it happened. Rows from before models were recorded carry none and are
  // skipped rather than read as a change.
  const modelLabels = useMemo(() => {
    const labels = new Map<string, string>()
    let previous: string | null = null
    for (const m of messages) {
      if (m.role !== 'assistant' || m.type || !m.model) continue
      if (previous !== null && m.model !== previous) labels.set(m.id, modelName(m.model))
      previous = m.model
    }
    return labels
  }, [messages])
  const sectionId = conv?.section_id ?? null
  const contextTokens = conv?.context_tokens ?? null
  const contextWindow = conv?.context_window ?? null
  // The first message of a chat just started from Today, still on its way.
  const outgoing = useOutbox((s) => (conversationId ? s[conversationId] : undefined))
  const showSkeleton = !loaded && messages.length === 0 && !outgoing
  const lastMessageId = messages[messages.length - 1]?.id

  // Tabs (documents, links): not in a thread shown inside another chat, which
  // has no side pane of its own.
  const withTabs = !embedded
  const { appRefreshKey, bumpApp } = useChatEvents(conversationId, { tabs: withTabs })
  const tabs = useChatTabs(withTabs ? conversationId : undefined)
  const [searchParams, setSearchParams] = useSearchParams()
  // Threads of this chat: side chats opened from it, and the conversations of
  // routines running under it — one list.
  // In a thread (threads go one level deep), its siblings: the side chats
  // started from it hang under the chat, beside it, and open here as tabs.
  const ownParent = useChatStore((s) => (conversationId ? s.conversations[conversationId]?.parent_id ?? null : null))
  const threads = useChatStore(useShallow((s) =>
    embedded ? [] : s.order.map((id) => s.conversations[id]).filter((c): c is Conversation =>
      !!c && (ownParent ? c.parent_id === ownParent && c.id !== conversationId : c.parent_id === conversationId)),
  ))
  const opener = useContext(ThreadOpenerContext)
  // In a thread beside its chat, what it links to opens in that same side pane.
  const parentPanelOpener = usePanelOpener()

  // Threads open beside the chat, as tabs of the side pane — kept per device
  // like the pane view. The one shown is in the address (`?thread=<id>`: it
  // survives a reload, and Back closes it); a new one, not until its first
  // message creates it.
  // `sourceId`: where it is started from — this conversation, or a thread
  // shown beside it (a passage of the thread, then).
  // `area`: the main area when started from its "+", the side panel otherwise.
  const [newThread, setNewThread] = useState<{ convId: string; quote: ReplyTo | null; sourceId?: string; text?: string; area?: Area } | null>(null)
  // A side chat the chat's app opened (`jarvis.openThread`), waiting on its
  // first message: the app is answered with its id once sent, null if it is
  // closed or replaced unsent.
  const appThreadRef = useRef<{ thread: object; resolve: (id: string | null) => void } | null>(null)
  useEffect(() => {
    const waiter = appThreadRef.current
    if (waiter && waiter.thread !== newThread) {
      appThreadRef.current = null
      waiter.resolve(null)
    }
  }, [newThread])
  // `?thread=new` (the sidebar's "New thread"): a new side chat, beside the chat.
  const threadParam = embedded ? null : searchParams.get('thread')
  const openThreadId = threadParam === 'new' ? null : threadParam
  useEffect(() => {
    if (threadParam !== 'new' || !conversationId) return
    setNewThread({ convId: conversationId, quote: null })
    setSearchParams((p) => { p.delete('thread'); return p }, { replace: true })
  }, [threadParam, conversationId])
  const pendingNew = !!newThread && newThread.convId === conversationId
  const [savedThreadTabs, setSavedThreadTabs] = useState(() => ({ id: conversationId, ids: conversationId && !embedded ? readThreadTabs(conversationId) : [] }))
  if (savedThreadTabs.id !== conversationId) setSavedThreadTabs({ id: conversationId, ids: conversationId && !embedded ? readThreadTabs(conversationId) : [] })
  const openTabIds = savedThreadTabs.id === conversationId ? savedThreadTabs.ids : []
  const setOpenTabIds = (ids: string[]) => {
    setSavedThreadTabs({ id: conversationId, ids })
    if (conversationId) saveThreadTabs(conversationId, ids)
  }
  const knownThreads = new Map(threads.map((t) => [t.id, t]))
  const threadTabs: { key: string; title: string; unread: number; routine?: 'cron' | 'webhook' | null }[] = [
    ...[...new Set([...openTabIds, ...(openThreadId ? [openThreadId] : [])])]
      .filter((id) => knownThreads.has(id) || id === openThreadId)
      .map((id) => {
        const t = knownThreads.get(id)
        return { key: `thread:${id}`, title: t?.title ?? 'Side chat', unread: t?.unread_count ?? 0, routine: routineKindOf(t) }
      }),
    ...(pendingNew ? [{ key: 'thread:new', title: 'New thread', unread: 0 }] : []),
  ]
  // Its archived threads, when opened from the ⋯ menu: a tab of the side
  // pane, for this visit.
  const [archivedFor, setArchivedFor] = useState<string | null>(null)
  const archivedShown = !embedded && !!conversationId && archivedFor === conversationId
  const archivedThreads = threads.filter((t) => !isActiveThread(t)).sort((a, b) => b.updated_at - a.updated_at)

  const isDesktop = useIsDesktop()
  // What this chat opens on: what it was last left showing on this device
  // (unset, the default) — unless something was just shared into its
  // composer, which then needs to be seen. That is for this visit only, so it
  // isn't saved as the choice.
  const openingView = (): PaneView | undefined => {
    const saved = conversationId ? readPaneView(conversationId) : undefined
    const shared = !!(initialMessage || initialFiles?.length)
    return shared && saved !== 'chat' ? (isDesktop ? 'both' : 'chat') : saved
  }
  const [pane, setPane] = useState(() => ({ id: conversationId, view: openingView() }))
  // Switched in the same render as the chat, not an effect later: a render
  // with the previous chat's panes would mount this one's composer hidden.
  if (pane.id !== conversationId) setPane({ id: conversationId, view: openingView() })
  const paneView = pane.id === conversationId ? pane.view : openingView()
  // `?view=app|chat`: open on that pane, this visit only — the Jarvis
  // Launcher's "Open app" and "Open its chat" (docs/launcher.md). Dropped from
  // the address once taken; nothing in Jarvis links here.
  const viewParam = embedded ? null : searchParams.get('view')
  // `?view=sheet`: the launcher's sheet — the chat page in a native frame
  // (hooks/useLauncherSheet). Read by the threads inside it too, so not gated
  // on `embedded`. It stays in the address; `&tab=app|chat` opens it on that
  // pane, once, like `?view=app|chat`.
  const sheetView = useLauncherSheet()
  const paneParam = viewParam === 'app' || viewParam === 'chat' ? viewParam
    : sheetView && !embedded ? searchParams.get('tab') : null
  useEffect(() => {
    if (paneParam !== 'app' && paneParam !== 'chat') return
    setPane({ id: conversationId, view: paneParam })
    setSearchParams((p) => { p.delete(sheetView ? 'tab' : 'view'); return p }, { replace: true })
  }, [paneParam, conversationId])
  // `?view=launcher`: the launcher's app view (docs/launcher.md, step 2) — the
  // app full screen, the chat and its threads in a sheet that the chat button
  // in its corner opens. Only inside the launcher, on a phone; it stays in the
  // address, and the sheet is `&sheet=1` on top of it, so the phone's back
  // closes the sheet, then the app.
  const appView = IN_LAUNCHER && !embedded && !isDesktop && hasApp && viewParam === 'launcher'
  const sheetOpen = appView && searchParams.get('sheet') === '1'

  // Two areas: the main one — the chat's own tab, then whatever was moved
  // there — and the side panel — the app and a dossier's memory, then
  // documents, links and threads. Where each movable tab sits is kept per
  // device (lib/tabAreas); a tab with no place yet opens in the side panel.
  const [placementState, setPlacementState] = useState(() => ({ id: conversationId, p: conversationId && !embedded ? readPlacement(conversationId) : EMPTY_PLACEMENT }))
  if (placementState.id !== conversationId) setPlacementState({ id: conversationId, p: conversationId && !embedded ? readPlacement(conversationId) : EMPTY_PLACEMENT })
  const placement = placementState.id === conversationId ? placementState.p : EMPTY_PLACEMENT
  const setPlacement = (p: Placement) => {
    setPlacementState({ id: conversationId, p })
    if (conversationId) savePlacement(conversationId, p)
  }
  const newArea: Area = newThread?.area ?? 'side'
  const arranged = arrange([
    ...tabs.filter((t) => !t.dossier).map((t) => t.id),
    ...threadTabs.map((t) => t.key).filter((k) => k !== 'thread:new'),
    ...(archivedShown ? [ARCHIVED_KEY] : []),
  ], placement)
  if (pendingNew) arranged[newArea].push('thread:new')
  const mainKeys = arranged.main
  const sideKeys = [...(hasApp ? ['app'] : []), ...tabs.filter((t) => t.dossier).map((t) => t.id), ...arranged.side]
  const areaOfKey = (key: string): Area => (key === 'chat' ? 'main' : key === 'thread:new' ? newArea : areaOf(key, placement))
  // The tab each area shows: the one last picked there while it is still
  // there; otherwise the chat, and in the side panel the app, else the last
  // document opened, else the last tab.
  const [picks, setPicks] = useState<{ id: string | undefined; main?: string; side?: string }>({ id: conversationId })
  const tabPick: { main?: string; side?: string } = picks.id === conversationId ? picks : {}
  const setPick = (area: Area, key: string) =>
    setPicks((p) => ({ ...(p.id === conversationId ? p : { id: conversationId }), [area]: key }))
  const mainActive = tabPick.main && mainKeys.includes(tabPick.main) ? tabPick.main : 'chat'
  const sideActive = tabPick.side && sideKeys.includes(tabPick.side) ? tabPick.side
    : hasApp ? 'app'
    : [...tabs].reverse().find((t) => !t.topic && !t.dossier && sideKeys.includes(t.id))?.id
      ?? [...tabs].reverse().find((t) => sideKeys.includes(t.id))?.id
      ?? sideKeys[sideKeys.length - 1] ?? ''
  // Stored as a percentage, not pixels: the split should hold its proportions
  // when the window is resized, which a pixel width does not.
  const [appPct, setAppPct] = useState(readAppPct)
  const splitRef = useRef<HTMLDivElement>(null)
  const appDragFrom = useRef(appPct)

  useEffect(() => {
    try {
      localStorage.setItem(APP_PCT_KEY, String(appPct))
    } catch {
      /* private window, or site data blocked — the split just won't persist */
    }
  }, [appPct])
  const [renaming, setRenaming] = useState(false)
  const [renameValue, setRenameValue] = useState('')
  const [moving, setMoving] = useState(false)
  const topSentinelRef = useRef<HTMLDivElement>(null)
  const scrollContainerRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const paneRef = useRef<HTMLDivElement>(null)
  // The passage the next message replies to, picked from a selection.
  const [quote, setQuote] = useState<ReplyTo | null>(null)
  useEffect(() => { setQuote(null) }, [conversationId])
  // Bumped when the chat's app stages a message (`jarvis.prefill`): focus.
  const [composeFocus, setComposeFocus] = useState(0)
  const hideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [floatingLabel, setFloatingLabel] = useState<string | null>(null)
  const [showFloating, setShowFloating] = useState(false)
  // Scrolled up, reading history. Shows the way back down (the round arrow
  // bottom-right) and freezes the count of answers that land meanwhile.
  const [awayFromBottom, setAwayFromBottom] = useState(false)
  // Finished answers accounted for the last time the reader was at the bottom;
  // whatever arrived since is the badge on the arrow.
  const seenRef = useRef(0)
  // The conversation whose unread divider has been scrolled to on open.
  const positionedRef = useRef<string | null>(null)

  // Consume initial message once passed to input
  const initialConsumedRef = useRef(false)
  useEffect(() => {
    initialConsumedRef.current = false
  }, [conversationId])
  useEffect(() => {
    if (initialMessage && !initialConsumedRef.current) {
      initialConsumedRef.current = true
      // Defer consumption so ChatInput picks it up first
      setTimeout(() => onInitialMessageConsumed?.(), 0)
    }
  }, [initialMessage])

  // The list flows top-down like a page, so text streaming in below the reader
  // moves nothing on screen: holding still costs no code. Following the stream
  // is the one thing done on purpose, and only while pinned — at the very
  // bottom, where a chat opens and where scrolling all the way down puts you
  // back. (It used to be flex-col-reverse, anchored to the bottom, with every
  // streamed chunk offset by hand when scrolled up; the offsets fought the
  // browser's own anchoring and the text still crept.)
  const pinnedRef = useRef(true)
  const lastScrollTopRef = useRef(0)
  // The first item not yet scrolled past, and where it sat. What changes above
  // it — an older page landing, an image loading up there — would push the
  // reading down; putting it back is what browsers call scroll anchoring, done
  // here because Safari has none (`overflow-anchor` is off on the list so the
  // others don't do it twice).
  const anchorRef = useRef<{ el: Element; top: number } | null>(null)

  function recordAnchor() {
    const container = scrollContainerRef.current
    const content = contentRef.current
    if (!container || !content) return
    const top = container.getBoundingClientRect().top
    anchorRef.current = null
    for (const el of content.children) {
      // The older-page loader stays first whatever lands under it: anchored
      // to it, a page arriving would push the reading down by its height.
      if (el === topSentinelRef.current) continue
      const r = el.getBoundingClientRect()
      if (r.bottom > top) {
        anchorRef.current = { el, top: r.top }
        return
      }
    }
  }

  function pinToBottom() {
    const container = scrollContainerRef.current
    pinnedRef.current = true
    if (container) container.scrollTop = container.scrollHeight
  }

  // Start each conversation at the bottom. With unread answers the divider
  // effect below then moves up to them.
  useEffect(() => {
    pinToBottom()
    positionedRef.current = null
    seenRef.current = 0
    setAwayFromBottom(false)
  }, [conversationId])

  // `?run=` — opened from a report or the routines page: bring that run into
  // view, paging back through older messages until it is loaded.
  // A thread's run (its address opened the chat, the thread beside it) is
  // brought into view in the thread's tab, not looked for in the chat.
  const focusRun = (embedded ? searchParams.get('thread') === conversationId : !searchParams.get('thread')) ? searchParams.get('run') : null

  function openThread(id: string | null) {
    // Leaving a thread read: what landed while it was open was seen there.
    if (openThreadId && openThreadId !== id) {
      useChatStore.getState().markRead(openThreadId)
    }
    setNewThread(null)
    if (id && !openTabIds.includes(id)) setOpenTabIds([...openTabIds, id])
    setSearchParams((p) => {
      if (id) p.set('thread', id)
      else p.delete('thread')
      return p
    }, { replace: !id })
  }
  // A thread opened by its address (the sidebar, a notification, a link) is
  // a tab like any other: it stays when another tab is picked.
  useEffect(() => {
    if (openThreadId && !openTabIds.includes(openThreadId)) setOpenTabIds([...openTabIds, openThreadId])
  }, [openThreadId, conversationId])
  // A thread archived anywhere (its tab, the sidebar) closes its tab. Only
  // the change counts: one opened from the archived list stays open.
  const archivedIds = threads.filter((t) => !isActiveThread(t)).map((t) => t.id).join(',')
  const seenArchived = useRef<{ id: string | undefined; ids: string[] } | null>(null)
  useEffect(() => {
    const ids = archivedIds ? archivedIds.split(',') : []
    const before = seenArchived.current
    seenArchived.current = { id: conversationId, ids }
    if (!before || before.id !== conversationId) return
    const newly = ids.filter((id) => !before.ids.includes(id))
    if (!newly.length) return
    setOpenTabIds(openTabIds.filter((id) => !newly.includes(id)))
    if (openThreadId && newly.includes(openThreadId)) openThread(null)
  }, [archivedIds, conversationId])
  // For the app's bridge, a stable callback reaching the latest openThread.
  const openThreadRef = useRef(openThread)
  openThreadRef.current = openThread
  function closeThreadTab(key: string) {
    if (key === 'thread:new') return setNewThread(null)
    const id = key.slice('thread:'.length)
    setOpenTabIds(openTabIds.filter((t) => t !== id))
    if (id === openThreadId) openThread(null)
  }
  // Done: out of the chat's active list (and its tab). Any new message in it
  // brings it back.
  function archiveThread(id: string, archived: boolean) {
    useChatStore.getState().setArchived(id, archived)
    if (archived) closeThreadTab(`thread:${id}`)
  }
  // The side panel is always there on desktop — empty, it says what it is
  // for. A phone has room for one area at a time: "both" (the desktop
  // default) shows the side one.
  const sideExists = !embedded && (isDesktop || sideKeys.length > 0)
  const ownsPanel = hasApp || arranged.side.some((k) => k.startsWith('thread:') || k === ARCHIVED_KEY || tabs.some((t) => t.id === k && !t.topic && !t.dossier))
  const view: PaneView = paneView ?? (isDesktop ? (ownsPanel ? 'both' : 'chat') : hasApp ? 'app' : 'chat')
  // `appShown`: the side panel is on screen; `chatShown`: the main area is.
  const appShown = sideExists && view !== 'chat'
  const chatShown = !sideExists || (isDesktop ? view !== 'app' : !appShown)

  // Desktop: the main area, both side by side, or the side panel alone.
  // Mobile: the one area shown.
  function setView(next: PaneView) {
    // Putting the panel away puts its thread away too, or the address would hold it open.
    if (openThreadId && next === 'chat' && areaOfKey(`thread:${openThreadId}`) === 'side') openThread(null)
    setPane({ id: conversationId, view: next })
    if (conversationId) savePaneView(conversationId, next)
  }
  // The app asking for the chat (jarvis.prefill): beside it on desktop, instead of it on a phone.
  function togglePane(pane: 'chat' | 'app') {
    if (appView) return pane === 'chat' ? focus('chat') : closeSheet()
    if (pane === 'chat') setPick('main', 'chat')
    setView(!isDesktop ? pane : 'both')
  }
  // For the app's `jarvis.prefill`, which brings the chat into view.
  // In the app view it always asks: opening the sheet on the chat is a no-op when it shows.
  const chatShownRef = useRef(!appView && chatShown && mainActive === 'chat')
  chatShownRef.current = !appView && chatShown && mainActive === 'chat'
  const togglePaneRef = useRef(togglePane)
  togglePaneRef.current = togglePane

  // The app view's sheet: the chat, then every tab but the app. Opening it is
  // an entry in the history; putting it away goes back to before it, past the
  // threads opened in it, so back never reopens it.
  const sheetFrom = useRef<number | null>(null)
  const [sheetPick, setSheetPick] = useState<{ id: string | undefined; key: string }>({ id: conversationId, key: 'chat' })
  const [sheetWanted, setSheetWanted] = useState(false)
  const sheetRest = [...mainKeys, ...sideKeys.filter((k) => k !== 'app')]
  const sheetActive = sheetPick.id === conversationId && sheetRest.includes(sheetPick.key) ? sheetPick.key : 'chat'
  const historyIdx = () => (window.history.state as { idx?: unknown } | null)?.idx
  function openSheet() {
    // The address as it is now, not as this render saw it: a thread opened by
    // the same tap is already in it.
    const p = new URLSearchParams(window.location.search)
    if (!appView || p.get('sheet') === '1') return
    const idx = historyIdx()
    sheetFrom.current = typeof idx === 'number' ? idx : null
    p.set('sheet', '1')
    navigate({ search: `?${p}` })
  }
  function closeSheet() {
    if (!sheetOpen) return
    const from = sheetFrom.current
    const now = historyIdx()
    sheetFrom.current = null
    if (from !== null && typeof now === 'number' && now > from) window.history.go(from - now)
    else setSearchParams((p) => { p.delete('sheet'); return p }, { replace: true })
  }
  useEffect(() => {
    if (!sheetWanted) return
    setSheetWanted(false)
    openSheet()
  }, [sheetWanted])

  // An area brought into view for this visit, without making it the chat's saved choice.
  const show = (area: Area) => {
    if (isDesktop) {
      if (area === 'side' ? !appShown : !chatShown) setPane({ id: conversationId, view: 'both' })
    } else if (area === 'side' ? !appShown : !chatShown) {
      setPane({ id: conversationId, view: area === 'main' ? 'chat' : 'app' })
    }
  }
  // A tab picked: its area shows it. A thread goes in the address (`?thread=`:
  // it survives a reload, and Back leaves it); another tab of the area the
  // address's thread is in takes it out.
  const focus = (key: string, area: Area = areaOfKey(key)) => {
    setPick(area, key)
    if (key.startsWith('thread:') && key !== 'thread:new') openThread(key.slice('thread:'.length))
    else if (openThreadId && areaOfKey(`thread:${openThreadId}`) === area) openThread(null)
    // A new thread not yet written in goes when another tab of its area is picked.
    else if (pendingNew && key !== 'thread:new' && newArea === area) setNewThread(null)
    show(area)
    if (appView) {
      if (key === 'app') closeSheet()
      else {
        setSheetPick({ id: conversationId, key })
        openSheet()
      }
    }
  }
  // Picked in a strip. On a phone that is also the area the chat opens on next time.
  const pickTab = (key: string, area: Area = areaOfKey(key)) => {
    focus(key, area)
    if (!isDesktop && conversationId) savePaneView(conversationId, area === 'main' ? 'chat' : 'app')
  }
  const focusRef = useRef(focus)
  focusRef.current = focus
  // A thread opened by its address (the sidebar, a notification, a link, its
  // mark under a message) or a new one started anywhere: shown in its area.
  // During render rather than in an effect, so it never flashes the tab before.
  const threadKey = openThreadId ? `thread:${openThreadId}` : null
  const freshNew = pendingNew ? newThread : null
  const [seen, setSeen] = useState<{ id: string | undefined; thread: string | null; fresh: object | null }>({ id: undefined, thread: null, fresh: null })
  if (!embedded && (seen.id !== conversationId || seen.thread !== threadKey || seen.fresh !== freshNew)) {
    const sameChat = seen.id === conversationId
    setSeen({ id: conversationId, thread: threadKey, fresh: freshNew })
    const key = freshNew && (!sameChat || freshNew !== seen.fresh) ? 'thread:new' : threadKey && (!sameChat || threadKey !== seen.thread) ? threadKey : null
    if (key) {
      setPick(areaOfKey(key), key)
      show(areaOfKey(key))
      if (appView) {
        setSheetPick({ id: conversationId, key })
        setSheetWanted(true)
      }
    }
  }

  // A new thread, waiting on its first message: in the side panel, or the
  // main area when started from its "+".
  const startEmptyThread = (area: Area = 'side') => conversationId && setNewThread({ convId: conversationId, quote: null, area })
  const openArchived = () => {
    if (!conversationId) return
    setArchivedFor(conversationId)
    focus(ARCHIVED_KEY)
  }

  // A tab dragged from one strip to the other, or along its own.
  const [dragging, setDragging] = useState<string | null>(null)
  const dropTab = (key: string, area: Area, index?: number) => {
    setDragging(null)
    if (key === 'thread:new') setNewThread((n) => (n ? { ...n, area } : n))
    else setPlacement(withoutTab(moveTab(arranged, key, area, index), 'thread:new'))
    focus(key, area)
    // The side panel's last tab taken out of it: nothing left to show there.
    if (area === 'main' && isDesktop && sideKeys.length === 1 && sideKeys[0] === key) setPane({ id: conversationId, view: 'chat' })
  }
  const stripDrag = (area: Area): StripDrag | undefined => isDesktop ? {
    area,
    dragging,
    onStart: setDragging,
    onEnd: () => setDragging(null),
    onDrop: (key, index) => dropTab(key, area, index),
  } : undefined
  // Anywhere over an area takes a tab, to the end of its strip.
  const areaDrop = (area: Area) => isDesktop && dragging ? {
    onDragOver: (e: React.DragEvent) => { e.preventDefault(); e.dataTransfer.dropEffect = 'move' },
    onDrop: (e: React.DragEvent) => { e.preventDefault(); dropTab(dragging, area) },
  } : {}

  // Jarvis opened a tab: bring it forward. On desktop the pane opens beside
  // the chat; on the phone the view is left alone — the link in the answer
  // opens it. Only a fresh ask counts: one left over from before this chat
  // was opened is history.
  const focusAsk = useTabsStore((s) => (conversationId ? s.focus[conversationId] : undefined))
  useEffect(() => {
    if (!focusAsk || Date.now() - focusAsk.nonce > 15_000) return
    const area = areaOfKey(focusAsk.tabId)
    if (isDesktop || area === 'main') focus(focusAsk.tabId)
    else setPick(area, focusAsk.tabId)
  }, [focusAsk?.nonce])

  // On a phone a file opened from the chat takes the screen in its place, so
  // it gets a history entry of its own: Back puts it away and shows the chat
  // again. Without one, Back left the chat — and, in the installed app opened
  // on this chat, closed the app.
  const fileEntry = useRef(false)
  useEffect(() => {
    if (isDesktop) return
    const onPop = () => {
      if (!fileEntry.current || (window.history.state as { jarvisFile?: boolean } | null)?.jarvisFile) return
      fileEntry.current = false
      setPane({ id: conversationId, view: 'chat' })
    }
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [isDesktop, conversationId])
  useEffect(() => () => { fileEntry.current = false }, [conversationId])
  // The chat shown again some other way (its toggle): the entry has nothing
  // left to put away, so it goes too, or Back would seem to do nothing once.
  useEffect(() => {
    if (!fileEntry.current || !chatShown) return
    fileEntry.current = false
    if ((window.history.state as { jarvisFile?: boolean } | null)?.jarvisFile) window.history.back()
  }, [chatShown])

  // A file link clicked in the chat opens as the temporary tab, shown at once.
  const openFile = useCallback((path: string) => {
    if (!conversationId) return
    api.openTab(conversationId, { kind: 'doc', target: path })
      .then(({ tab, tabs }) => {
        useTabsStore.getState().setTabs(conversationId, tabs)
        if (!isDesktop && !fileEntry.current && chatShownRef.current) {
          window.history.pushState({ ...(window.history.state ?? {}), jarvisFile: true }, '')
          fileEntry.current = true
        }
        focusRef.current(tab.id)
      })
      .catch((e: Error) => window.__jarvisToast?.info(`Couldn't open it beside the chat: ${e.message}`))
  }, [conversationId, isDesktop])

  // `window.jarvis` in the chat's app (app-jarvis-bridge.ts): the app asks,
  // this answers with the owner's session, which never enters the frame.
  const handleAppCall = useCallback(async (method: string, args: Record<string, unknown>): Promise<unknown> => {
    if (!conversationId) throw new Error('No chat')
    switch (method) {
      case 'send': {
        const text = String(args.text ?? '').trim()
        if (!text) throw new Error('Empty message')
        await api.sendMessage(conversationId, text, undefined, model, effort)
        useChatStore.getState().rememberModel(conversationId, model, effort)
        return true
      }
      case 'ask': {
        const { answer } = await api.askFromApp(conversationId, String(args.prompt ?? ''))
        return answer
      }
      case 'run': {
        const { answer } = await api.runFromApp(conversationId, String(args.name ?? ''), args.payload ?? {}, args.sync === true)
        return answer ?? true
      }
      case 'openDoc':
        openFile(String(args.path ?? ''))
        return true
      // A message for the person to finish and send themselves: what the app
      // shows goes above the composer as a quote (sent along as context), any
      // text under what is already typed, and the chat comes into view with
      // the cursor in it. Nothing is sent.
      case 'prefill': {
        const quoted = typeof args.quote === 'string' ? args.quote.trim() : ''
        const text = typeof args.text === 'string' ? args.text : ''
        if (!quoted && !text.trim()) throw new Error('Nothing to prefill: give a quote or text')
        if (quoted) setQuote({ text: quoted })
        if (text.trim()) {
          const current = drafts.get(conversationId).text
          drafts.setText(conversationId, current.trim() ? `${current.trimEnd()}\n${text}` : text)
        }
        if (!chatShownRef.current) togglePaneRef.current('chat')
        setComposeFocus((n) => n + 1)
        return true
      }
      // A side chat of this chat, from the app: shown beside it (on a phone,
      // instead of the app) with the app's context quoted above its input and
      // any text in it. Nothing is created until the person sends — the app
      // is answered with the side chat's id then, or null if they close it.
      // `send: true` starts it at once with `text` and answers with its id.
      case 'openThread': {
        const quoted = typeof args.quote === 'string' ? args.quote.trim() : ''
        const text = typeof args.text === 'string' ? args.text : ''
        if (args.send === true) {
          if (!text.trim()) throw new Error('openThread with send needs a text')
          const thread = await api.createThread(conversationId, { content: text, ...(quoted ? { reply_to: { text: quoted } } : {}), model, effort })
          await useChatStore.getState().loadConversations()
          openThreadRef.current(thread.id)
          return thread.id
        }
        const next = { convId: conversationId, quote: quoted ? { text: quoted } : null, text: text || undefined }
        return new Promise<string | null>((resolve) => {
          appThreadRef.current?.resolve(null)
          appThreadRef.current = { thread: next, resolve }
          setNewThread(next)
        })
      }
      // A conversation, opened in Jarvis: a side chat of this chat beside it,
      // anything else in its place.
      case 'openConversation': {
        const id = String(args.id ?? '')
        const target = useChatStore.getState().conversations[id]
        if (!target) throw new Error(`No conversation ${id}`)
        if (target.parent_id === conversationId) openThreadRef.current(id)
        else navigate(`/c/${id}`)
        return true
      }
      case 'context':
        return { conversationId, title: conv?.title ?? '', topicId: conv?.section_id ?? null }
      // An app on its own origin, opened here for the first time on this
      // device, takes what it kept in this origin's storage (lib/appStorageHandover).
      case 'legacyStorage':
        return legacyStorageFor(conv?.app_path?.replace(/^apps\//, '') ?? '')
      case 'setBadge': {
        const count = args.count == null ? null : Number(args.count)
        await api.setAppBadge(conversationId, count)
        return true
      }
      // A recording the app made, into words: the same route as the
      // composer's voice input, so the same engine.
      case 'transcribe': {
        if (!(args.audio instanceof Blob)) throw new Error('transcribe takes a Blob or File')
        const { transcript } = await api.transcribeBlob(args.audio)
        return transcript
      }
      default:
        throw new Error(`Unknown jarvis method: ${method}`)
    }
  }, [conversationId, model, effort, openFile, conv?.title, conv?.section_id, conv?.app_path, navigate])

  // The threads started from each message, for the marks under them.
  const threadsByMessage = useMemo(() => {
    const map = new Map<string, Conversation[]>()
    for (const t of threads) {
      if (!t.parent_message_id) continue
      const list = map.get(t.parent_message_id) ?? []
      list.push(t)
      map.set(t.parent_message_id, list)
    }
    return map
  }, [threads])
  const threadMarks = (ids: string[]) => {
    const threads = ids.flatMap((id) => threadsByMessage.get(id) ?? [])
    if (embedded || threads.length === 0) return null
    return <ThreadMarks threads={threads} openId={openThreadId} onOpen={openThread} />
  }
  const focusedRef = useRef<string | null>(null)
  // The run you landed on is lit for a moment, then keeps only its margin mark.
  const [runLit, setRunLit] = useState(false)
  useEffect(() => {
    if (!focusRun || !conversationId || !loaded || focusedRef.current === `${conversationId}:${focusRun}`) return
    const el = contentRef.current?.querySelector(`[data-run-id="${CSS.escape(focusRun)}"]`)
    if (el) {
      focusedRef.current = `${conversationId}:${focusRun}`
      pinnedRef.current = false
      requestAnimationFrame(() => {
        el.scrollIntoView({ block: 'start' })
        recordAnchor()
        setAwayFromBottom(true)
        setRunLit(true)
        setTimeout(() => setRunLit(false), 1800)
      })
    } else if (hasMore) {
      useChatStore.getState().loadOlderMessages(conversationId)
    }
  }, [focusRun, conversationId, loaded, messages, hasMore])

  // A routine's thread: the routine's card is its first "message" (the form,
  // in a new one), with a chip in the title bar for when the top is far up.
  // Jarvis can change it too, which shows up through ROUTINE_CHANGED_EVENT.
  // Or a thread a routine's run opened to report: the same chip, naming it.
  const threadOf = conv?.thread_of ?? conv?.routine_of ?? null
  const reportOf = !conv?.thread_of && !!conv?.routine_of
  const [routine, setRoutine] = useState<Routine | null>(null)
  const routineHome = !!routineKindOf(conv)
  const transcript = useMemo(
    () => chatTranscript(groupMessagesByDay(messages, unreadAnchor), runsById, routineHome),
    [messages, unreadAnchor, runsById, routineHome],
  )
  const reloadRoutine = useCallback(() => {
    if (!threadOf) return setRoutine(null)
    routineOf(threadOf).then(setRoutine).catch(() => setRoutine(null))
  }, [threadOf])
  useEffect(() => {
    setRoutine(null)
    reloadRoutine()
  }, [reloadRoutine, conversationId])
  useEffect(() => {
    const onChanged = (e: Event) => {
      if ((e as CustomEvent<string>).detail === conversationId) reloadRoutine()
    }
    window.addEventListener(ROUTINE_CHANGED_EVENT, onChanged)
    return () => window.removeEventListener(ROUTINE_CHANGED_EVENT, onChanged)
  }, [conversationId, reloadRoutine])
  const routineOpen = searchParams.get('routine') === 'open'
  const routineParam = searchParams.get('routine')
  const routineAsked = routineParam === 'cron' || routineParam === 'webhook' ? routineParam : null

  // The unread divider lasts exactly one visit: it stays put while the
  // conversation is open — scrolling past it doesn't erase where you had got
  // to — and is dropped on the way out. Coming back re-computes it from
  // whatever arrived since.
  useEffect(() => {
    if (!conversationId) return
    return () => useChatStore.getState().clearUnreadAnchor(conversationId)
  }, [conversationId])

  // The list grew or shrank, or the pane did (composer, keyboard): pinned, stay
  // at the bottom; reading, keep the anchor where it was. Runs after layout and
  // before paint, so neither shows as a jump.
  useEffect(() => {
    const container = scrollContainerRef.current
    const content = contentRef.current
    if (!container || !content) return
    const observer = new ResizeObserver(() => {
      // Typing in a draft taller than the view grows it line by line; the
      // caret, not the bottom, is where the person is.
      if (pinnedRef.current && !document.activeElement?.closest('[data-testid="review-card"]')) {
        container.scrollTop = container.scrollHeight
        return
      }
      const anchor = anchorRef.current
      if (anchor?.el.isConnected) {
        const shift = anchor.el.getBoundingClientRect().top - anchor.top
        if (shift !== 0) container.scrollTop += shift
      }
      recordAnchor()
      // Growth below fires no scroll event: the arrow is kept honest from here.
      setAwayFromBottom(container.scrollHeight - container.clientHeight - container.scrollTop > 150)
    })
    observer.observe(content)
    observer.observe(container)
    return () => observer.disconnect()
  }, [conversationId])

  // A message of the user's own is always brought into view: they just sent it
  // (typed, or dictated a few seconds earlier). Left to the pin it could land
  // below the fold whenever they had scrolled up, which is how a voice message
  // or an image attachment came across as never having been sent at all.
  const lastOwnRef = useRef<string | undefined>(undefined)
  useEffect(() => {
    const last = messages[messages.length - 1]
    if (last?.role !== 'user' || last.id === lastOwnRef.current) return
    lastOwnRef.current = last.id
    pinToBottom()
  }, [messages])

  // Finished answers, the unit the unread count and the arrow badge share
  // (the server counts the same rows for the sidebar badge).
  const finishedCount = useMemo(
    () => messages.filter((m) => isFinishedReply(m, runsById)).length,
    [messages, runsById],
  )
  // How many replies arrived since you last looked — counted from the divider,
  // so it matches exactly what sits below it.
  const unreadCount = useMemo(() => {
    if (!unreadAnchor) return 0
    const i = messages.findIndex((m) => m.id === unreadAnchor)
    if (i < 0) return 0
    return messages
      .slice(i)
      .filter((m) => isFinishedReply(m, runsById)).length
  }, [messages, unreadAnchor, runsById])

  // At the bottom everything is seen; the badge starts counting from here.
  useEffect(() => {
    if (!awayFromBottom) seenRef.current = finishedCount
  }, [awayFromBottom, finishedCount])

  // Unread answers: open the chat at the divider, first unread at the top of
  // the viewport, the way a messenger does — no pill to go and find it. Once
  // per visit; the reader takes it from there. Seeing the divider does NOT
  // dismiss it: it marks where reading left off. Dismissing is the click, or
  // leaving the conversation. The answers under it are what the arrow's badge
  // starts at.
  useEffect(() => {
    // A run asked for by the address takes precedence over the divider.
    if (!conversationId || !unreadAnchor || focusRun || positionedRef.current === conversationId) return
    const el = document.getElementById(UNREAD_ANCHOR_ID)
    if (!el) return
    positionedRef.current = conversationId
    el.scrollIntoView({ block: 'start' })
    pinnedRef.current = false
    recordAnchor()
    seenRef.current = finishedCount - unreadCount
    setAwayFromBottom(true)
  }, [conversationId, unreadAnchor, messages.length, focusRun])

  const newBelow = awayFromBottom ? Math.max(0, finishedCount - seenRef.current) : 0

  // A jump, not a glide: a smooth scroll aims at where the bottom was when it
  // started and lands short of it if the answer grew meanwhile.
  function scrollToBottom() {
    pinToBottom()
  }

  // Opened by mistake, or to come back to: unread again from this answer, and
  // on Today until the chat is opened again — staying here doesn't read it.
  // Stable, so the bubbles stay memoized.
  const markUnread = useCallback(async (messageId: string) => {
    if (!conversationId) return
    try {
      await useChatStore.getState().markUnreadFrom(conversationId, messageId)
    } catch {
      window.__jarvisToast?.error("Couldn't mark it unread — try again.")
    }
  }, [conversationId])
  const canMarkUnread = !embedded
  // A side chat from a passage: a selection's #, or the whole message's.
  // Beside its chat, a thread asks the chat: the new one is the chat's, a tab
  // of the same side pane.
  // Stable across renders: every message gets it, and a new function each
  // time made each one (memoized) render again — its markdown parsed anew on
  // every keystroke, tab switch or event in the chat.
  const openerRef = useRef(opener)
  openerRef.current = opener
  const startThreadStable = useCallback((quote: ReplyTo) => {
    if (!conversationId) return
    if (embedded) openerRef.current?.openNew(conversationId, quote)
    else setNewThread({ convId: conversationId, quote })
  }, [conversationId, embedded])
  const startThread = !conversationId || (embedded && !opener) ? undefined : startThreadStable

  function dismissUnread() {
    if (!conversationId) return
    useChatStore.getState().dismissUnreadAnchor(conversationId)
  }

  // Load the previous page as the top of the list approaches the viewport.
  // Re-created on every length change so that a page which lands entirely
  // inside the prefetch margin immediately triggers the next one.
  useEffect(() => {
    const sentinel = topSentinelRef.current
    const root = scrollContainerRef.current
    if (!conversationId || !hasMore || !sentinel || !root) return

    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) {
          useChatStore.getState().loadOlderMessages(conversationId)
        }
      },
      { root, rootMargin: '600px 0px 0px 0px' },
    )
    observer.observe(sentinel)
    return () => observer.disconnect()
  }, [conversationId, hasMore, messages.length])

  useEffect(() => () => { if (hideTimerRef.current) clearTimeout(hideTimerRef.current) }, [])

  function sendMessage(text: string, attachments: Attachment[] = [], answers?: Record<string, string>) {
    if (!conversationId) return

    if (composerAnswers && pending) {
      void answerFromComposer(conversationId, pending, text.trim(), attachments, answers)
      return
    }
    if (!text.trim() && attachments.length === 0) return

    api
      .sendMessage(conversationId, text, attachments.length > 0 ? attachments : undefined, model, effort, quote)
      .catch((err) => {
        console.error('Failed to send message:', err)
      })
    useChatStore.getState().rememberModel(conversationId, model, effort)
    setQuote(null)
  }

  async function sendAudio(recording: Recording, { text, files }: VoiceExtras) {
    if (!conversationId) return
    const attachments = await settleUploads(files)
    if (attachments.length < files.length) window.__jarvisToast?.error("A file couldn't be uploaded — sent without it.")
    if (composerAnswers && pending) {
      // Dictated answer: transcribe here, then answer with the words.
      const { transcript } = await api.transcribeAudio(recording)
      const words = spoken(text, transcript)
      if (words || attachments.length) await answerFromComposer(conversationId, pending, words, attachments)
      return
    }
    const replyTo = quote
    setQuote(null)
    // The bubble lands as the transcription ends, without waiting on the stream.
    const { message } = await api.sendAudio(conversationId, recording, { model, effort, text, attachments, replyTo })
    useChatStore.getState().upsertMessage(conversationId, message)
    useChatStore.getState().rememberModel(conversationId, model, effort)
  }

  function handleNotifyChange(mode: Conversation['notify']) {
    if (!conversationId) return
    useChatStore.getState().patchConversation(conversationId, { notify: mode })
  }

  function handleModelChange(newModel: string) {
    if (!conversationId) return
    setPicked({ id: conversationId, model: newModel, effort })
  }

  function handleEffortChange(newEffort: Conversation['effort']) {
    if (!conversationId) return
    setPicked({ id: conversationId, model, effort: newEffort })
  }

  function handleMove(newSectionId: string | null) {
    if (!conversationId) return
    useChatStore
      .getState()
      .patchConversation(conversationId, { section_id: newSectionId })
  }

  function startRename() {
    setRenameValue(conv?.title ?? '')
    setRenaming(true)
  }

  async function submitRename() {
    const trimmed = renameValue.trim()
    if (trimmed && trimmed !== conv?.title && conversationId) {
      await useChatStore
        .getState()
        .patchConversation(conversationId, { title: trimmed })
    }
    setRenaming(false)
  }

  async function handleArchive() {
    if (!conversationId) return
    const parent = conv?.parent_id
    await useChatStore.getState().setArchived(conversationId, true)
    navigate(parent ? `/c/${parent}` : '/', { replace: true })
  }

  function cancelMessage() {
    if (!conversationId) return
    api.cancelMessage(conversationId).catch((err) => {
      console.error('Failed to cancel:', err)
    })
  }

  function handleScroll() {
    const container = scrollContainerRef.current
    if (!container) return

    // Pinned at the very bottom; unpinned only by going up. Measured from
    // here alone, the pin's own jump would undo itself: by the time its scroll
    // event fires the typewriter has often added a line, and the list reads as
    // "not quite at the bottom". The arrow appears once the latest messages are
    // genuinely out of view, not on the first pixel.
    const fromBottom = container.scrollHeight - container.clientHeight - container.scrollTop
    if (fromBottom <= 8) pinnedRef.current = true
    else if (container.scrollTop < lastScrollTopRef.current) pinnedRef.current = false
    lastScrollTopRef.current = container.scrollTop
    if (!pinnedRef.current) recordAnchor()
    setAwayFromBottom(fromBottom > 150)

    const containerTop = container.getBoundingClientRect().top
    const separators = container.querySelectorAll<HTMLElement>('[data-date-label]')

    let current: string | null = null
    for (const sep of separators) {
      if (sep.getBoundingClientRect().top <= containerTop + 8) {
        current = sep.dataset.dateLabel || null
      }
    }

    if (current) {
      setFloatingLabel(current)
      setShowFloating(true)
    }

    if (hideTimerRef.current) clearTimeout(hideTimerRef.current)
    hideTimerRef.current = setTimeout(() => setShowFloating(false), 1200)
  }

  // The layout, as in Claude: beside the chat, the side panel has its own
  // buttons (expand, close) at the end of its strip; put away, a button at
  // the end of the main strip brings it back; alone, "Show chat" does. A
  // phone has one strip, and its tabs are the way between the two.
  const layoutButton = isDesktop && chatShown && !appShown ? (
    <button type='button' onClick={() => setView('both')} aria-label='Open the side panel' title='Open the side panel' className={TITLE_BUTTON}>
      <PanelRight size={15} />
    </button>
  ) : null

  // In a thread, its place in the bar goes to closing it: threads go one
  // level deep, so a thread has no threads of its own to list — and the
  // gesture a thread needs is "done with this", back to its chat.
  const isThread = !!conv?.parent_id
  const archiveButton = !embedded && conversationId && isThread ? (
    <button
      type='button'
      onClick={handleArchive}
      title='Archive this thread (it can be brought back from the Archive)'
      aria-label='Archive this thread'
      className='inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[12px] text-text-muted transition-colors hover:bg-surface2 hover:text-text-primary'
    >
      <Archive size={13} />
      <span className='hidden sm:inline'>Archive</span>
    </button>
  ) : null
  // A chat's threads are under it in the sidebar; its ⋯ menu starts one,
  // and reaches its routines and the threads put away.
  const ownThreads = !isThread && !embedded && !!conversationId
  const routineCount = conv?.routine_count ?? 0
  const titleActions = conversationId || layoutButton ? (
    <span className='flex items-center gap-2'>
      {conversationId && (
        <>
          {routine && conv && <RoutineChip routine={routine} thread={conv} onChanged={reloadRoutine} defaultOpen={routineOpen} report={reportOf} />}{archiveButton}<RunsPill conversationId={conversationId} />
          <ContextGauge tokens={contextTokens} windowTokens={contextWindow} />
          <ConversationMenu
            onArchive={handleArchive}
            onRename={startRename}
            notify={notify}
            onNotifyChange={handleNotifyChange}
            conversationId={conversationId}
            onMove={() => setMoving(true)}
            onNewThread={ownThreads ? () => startEmptyThread() : undefined}
            routines={ownThreads && routineCount ? { count: routineCount, onOpen: () => navigate(`/routines?conversation_id=${conversationId}`) } : undefined}
            archivedThreads={ownThreads && archivedThreads.length ? { count: archivedThreads.length, onOpen: openArchived } : undefined}
            onRefreshApp={hasApp ? bumpApp : undefined}
            appUrl={hasApp ? appShareUrl : undefined}
            onRotateAppToken={hasApp && conversationId ? async () => { const { token } = await api.rotateAppToken(conversationId); setAppShare({ id: conversationId, token }) } : undefined}
          />
        </>
      )}
      {layoutButton}
    </span>
  ) : undefined
  // A thread that answered while you were here: one tap away, above the composer.
  const threadNews = (isThread ? [] : threads)
    .filter((t) => t.unread_count > 0 && t.id !== openThreadId && isActiveThread(t))
    .sort((a, b) => b.updated_at - a.updated_at)


  const renderThread = (key: string) => conversationId && (
    <ThreadPanel
      key={key}
      parentId={(key === 'thread:new' && newThread?.sourceId) || conversationId}
      state={key === 'thread:new' ? { kind: 'new', quote: newThread?.quote ?? null, text: newThread?.text } : { kind: 'open', id: key.slice('thread:'.length) }}
      onOpened={(id) => {
        const waiter = appThreadRef.current
        appThreadRef.current = null
        waiter?.resolve(id)
        // It keeps the place its new tab had.
        if (newThread?.area === 'main') {
          const rest = withoutTab(placement, `thread:${id}`)
          setPlacement({ ...rest, main: [...rest.main, `thread:${id}`] })
        }
        openThread(id)
      }}
    />
  )

  // What a thread beside this chat uses to open more side chats here.
  const ownOpener = useMemo(() => (embedded || !conversationId ? opener : {
    openNew: (sourceId: string, quote: ReplyTo | null) => setNewThread({ convId: conversationId, quote, sourceId }),
    open: (id: string) => openThread(id),
  }), [embedded, conversationId, opener, openThread])

  // The strips: each tab, as its strip draws it.
  const threadByKey = new Map(threadTabs.map((t) => [t.key, t]))
  const itemOf = (key: string): StripItem | null => {
    if (key === 'chat') return { key, title: title || 'New chat', hint: title || undefined, icon: null, primary: true }
    if (key === 'app') return { key, title: 'App', icon: <LayoutGrid size={13} /> }
    if (key === ARCHIVED_KEY) return { key, title: 'Archived threads', icon: <Archive size={13} />, onClose: () => setArchivedFor(null), movable: true }
    const t = threadByKey.get(key)
    if (t) {
      return {
        key,
        title: t.title,
        icon: t.routine === 'cron' ? <Clock size={13} /> : t.routine === 'webhook' ? <Link2 size={13} /> : <Hash size={13} className='text-accent' />,
        hint: key === 'thread:new' ? 'New thread' : `${t.routine ? 'Routine' : 'Thread'} — ${t.title}`,
        badge: t.unread > 0 ? t.unread : undefined,
        onClose: () => closeThreadTab(key),
        movable: true,
      }
    }
    const tab = tabs.find((x) => x.id === key)
    return tab && conversationId ? docItem(conversationId, tab) : null
  }
  const items = (keys: string[]) => keys.map(itemOf).filter((i): i is StripItem => !!i)
  const tabActions = (active: string) => conversationId && active !== 'chat' ? (
    <TabActions
      conversationId={conversationId}
      active={active}
      tabs={tabs}
      app={hasApp ? { onRefresh: bumpApp, url: appShareUrl } : undefined}
      topicId={conv?.section_id ?? null}
      onArchiveThread={(id) => archiveThread(id, true)}
    />
  ) : null
  const showChatButton = (
    <button type='button' onClick={() => setView('both')} aria-label='Show chat' title='Show the chat beside it' className={TITLE_BUTTON}>
      <Minimize2 size={14} />
      <span>Show chat</span>
    </button>
  )
  const separator = <span className='mx-1 h-4 w-px bg-border' />
  // Desktop: one strip per area. A phone: one strip, a rule between the two.
  const mainStrip = !embedded && isDesktop && conversationId ? (
    <TabStrip
      label='Chat tabs'
      testId='main-strip'
      items={items(['chat', ...mainKeys])}
      active={mainActive}
      onSelect={(key) => pickTab(key, 'main')}
      onNew={ownThreads ? () => startEmptyThread('main') : undefined}
      drag={stripDrag('main')}
      actions={<>{tabActions(mainActive)}{titleActions}</>}
    />
  ) : null
  const sideStrip = isDesktop && conversationId ? (
    <TabStrip
      label='Side panel tabs'
      testId='side-strip'
      items={items(sideKeys)}
      active={sideActive}
      onSelect={(key) => pickTab(key, 'side')}
      onNew={ownThreads ? () => startEmptyThread('side') : undefined}
      drag={stripDrag('side')}
      actions={chatShown ? (
        <>
          {tabActions(sideActive)}
          {separator}
          <button type='button' onClick={() => setView('app')} title='Expand — the side panel alone' aria-label='Expand the side panel' className={TAB_ACTION}>
            <Maximize2 size={14} />
          </button>
          <button type='button' onClick={() => setView('chat')} title='Close the side panel' aria-label='Close the side panel' className={TAB_ACTION}>
            <PanelRightClose size={14} />
          </button>
        </>
      ) : <>{tabActions(sideActive)}{titleActions}{showChatButton}</>}
    />
  ) : null
  // The sheet tells the launcher what it shows, read when it needs it: where
  // its bar sends (the thread whose tab is shown, else the chat) and its strip
  // line (the chat, the thread, the last reply, a dot when unread).
  const sheetShown = chatShown ? mainActive : sideActive
  const sheetThread = sheetShown.startsWith('thread:') && sheetShown !== 'thread:new' ? sheetShown.slice('thread:'.length) : null
  const sheetTarget = sheetThread ?? conversationId
  const sheetLast = useChatStore((s) => {
    if (!sheetView || embedded || !sheetTarget) return ''
    const list = s.messages[sheetTarget] ?? []
    for (let i = list.length - 1; i >= 0; i--) {
      if (list[i].role === 'assistant' && !list[i].type && list[i].content.trim()) return list[i].content
    }
    return ''
  })
  const sheetUnread = (conv?.unread_count ?? 0) > 0 || threadNews.length > 0
  useEffect(() => {
    if (!sheetView || embedded || !conversationId) return
    const w = window as { jarvisSheet?: unknown }
    w.jarvisSheet = {
      chat: conversationId,
      title: conv?.title ?? '',
      tab: sheetShown,
      thread: sheetThread,
      threadTitle: sheetThread ? threadTabs.find((t) => t.key === sheetShown)?.title ?? '' : null,
      newThread: sheetShown === 'thread:new',
      target: sheetTarget,
      last: sheetLast.replace(/\s+/g, ' ').slice(0, 200),
      unread: sheetUnread,
    }
    return () => { delete w.jarvisSheet }
  })
  const phoneStrip = !embedded && !isDesktop && conversationId ? (
    <TabStrip
      label='Chat tabs'
      testId='phone-strip'
      leading={sheetView ? undefined : <SidebarToggle />}
      items={[...items(['chat', ...mainKeys]), ...(sideKeys.length ? ['divider' as const] : []), ...items(sideKeys)] as StripEntry[]}
      active={chatShown ? mainActive : sideActive}
      onSelect={(key) => pickTab(key)}
      onNew={ownThreads ? () => startEmptyThread('side') : undefined}
      actions={<>{tabActions(chatShown ? mainActive : sideActive)}{titleActions}</>}
    />
  ) : null
  // Dragging the sheet down by its top: it follows the finger, and let go
  // past a quarter of its height (or flicked) it goes.
  const sheetRef = useRef<HTMLDivElement>(null)
  const sheetTouch = useRef<{ x: number; y: number; at: number; dy: number; down: boolean | null } | null>(null)
  const sheetDrag = {
    onTouchStart: (e: React.TouchEvent) => {
      const t = e.touches[0]
      sheetTouch.current = { x: t.clientX, y: t.clientY, at: Date.now(), dy: 0, down: null }
    },
    onTouchMove: (e: React.TouchEvent) => {
      const d = sheetTouch.current
      const el = sheetRef.current
      if (!d || !el) return
      const t = e.touches[0]
      const dx = t.clientX - d.x
      d.dy = t.clientY - d.y
      // Decided on the first few pixels: sideways is the strip's own scroll.
      if (d.down === null && Math.hypot(dx, d.dy) > 8) d.down = d.dy > 0 && Math.abs(d.dy) > Math.abs(dx)
      if (!d.down) return
      el.style.transition = 'none'
      el.style.transform = `translateY(${Math.max(0, d.dy)}px)`
    },
    onTouchEnd: () => {
      const d = sheetTouch.current
      const el = sheetRef.current
      sheetTouch.current = null
      if (!d?.down || !el) return
      el.style.transition = ''
      el.style.transform = ''
      const flicked = d.dy > 40 && d.dy / Math.max(1, Date.now() - d.at) > 0.5
      if (d.dy > el.clientHeight / 4 || flicked) closeSheet()
    },
    onTouchCancel: () => {
      sheetTouch.current = null
      if (sheetRef.current) sheetRef.current.style.transition = sheetRef.current.style.transform = ''
    },
  }
  // The app view's sheet: its strip has no sidebar toggle — the full Jarvis
  // is the launcher's, from its bar and its drawer.
  const sheetStrip = appView && conversationId ? (
    <TabStrip
      label='Chat tabs'
      testId='sheet-strip'
      items={items(['chat', ...sheetRest])}
      active={sheetActive}
      onSelect={(key) => focus(key)}
      onNew={ownThreads ? () => startEmptyThread('side') : undefined}
      actions={<>{tabActions(sheetActive)}{titleActions}</>}
    />
  ) : null
  const archivedNode = archivedShown ? <ArchivedThreads threads={archivedThreads} onOpen={openThread} onRestore={(id) => archiveThread(id, false)} /> : null

  return (
    <ThreadOpenerContext.Provider value={ownOpener}>
    <PanelOpenerContext.Provider value={withTabs && conversationId ? openFile : embedded ? parentPanelOpener : null}>
    {renaming && createPortal(
      <div
        className='fixed inset-0 z-[300] flex items-center justify-center bg-black/40'
        onClick={() => setRenaming(false)}
      >
        <div
          className='bg-surface border border-border rounded-xl p-4 w-72 shadow-lg'
          onClick={(e) => e.stopPropagation()}
        >
          <h3 className='text-sm font-medium text-text-primary mb-3'>Edit name</h3>
          <input
            autoFocus
            value={renameValue}
            onChange={(e) => setRenameValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') submitRename()
              if (e.key === 'Escape') setRenaming(false)
            }}
            className='w-full px-3 py-2 rounded-lg bg-bg border border-border text-sm text-text-primary focus:outline-none focus:border-accent'
          />
          <div className='flex justify-end gap-2 mt-3'>
            <button
              onClick={() => setRenaming(false)}
              className='px-3 py-1.5 text-sm text-text-secondary hover:text-text-primary transition-colors'
            >
              Cancel
            </button>
            <button
              onClick={submitRename}
              className='px-3 py-1.5 text-sm bg-accent text-white rounded-lg hover:bg-accent-hover transition-colors'
            >
              Save
            </button>
          </div>
        </div>
      </div>,
      document.body,
    )}
    {moving && (
      <SectionPicker
        currentId={sectionId}
        onPick={handleMove}
        onClose={() => setMoving(false)}
      />
    )}
    <div className='flex flex-col h-full'>
      {/* A phone: one strip above whichever area is shown, so switching tabs
          never moves the page under the finger. */}
      {!appView && phoneStrip}

      {/* Areas */}
      {/* The app view clips its sheet put away below: overflow, it would let
          the page scroll to it when something in it takes the focus. */}
      <div ref={splitRef} className={`relative flex flex-1 min-h-0 ${appView ? 'overflow-clip' : ''}`}>
        {appView && (
          <>
            {!sheetOpen && (
              <button
                type='button'
                onClick={() => focus(sheetActive)}
                aria-label='Open the chat'
                title='The chat and its threads'
                data-testid='app-view-jarvis'
                className='absolute bottom-4 right-4 z-30 flex h-10 w-10 items-center justify-center rounded-full border border-border bg-surface/90 text-text-secondary shadow-md backdrop-blur-sm active:scale-95 transition-transform'
              >
                <MessageCircle size={18} />
                {threadNews.length > 0 && <span className='absolute -right-0.5 -top-0.5 h-3 w-3 rounded-full border-2 border-bg bg-red-500' />}
              </button>
            )}
            <div
              aria-hidden
              onClick={closeSheet}
              className={`absolute inset-0 z-30 bg-black/40 transition-opacity duration-200 ${sheetOpen ? 'opacity-100' : 'pointer-events-none opacity-0'}`}
            />
          </>
        )}
        {/* The main area — takes whatever the side panel leaves on desktop;
            in the app view, the sheet */}
        <div
          ref={sheetRef}
          data-testid={appView ? 'app-view-sheet' : undefined}
          className={appView
            ? `absolute inset-x-0 bottom-0 z-40 flex h-[80%] flex-col overflow-hidden rounded-t-2xl border-t border-border bg-bg shadow-2xl transition-[transform,visibility] duration-200 ${sheetOpen ? 'visible translate-y-0' : 'invisible translate-y-full'}`
            : `flex flex-col h-full min-w-0 ${
            !chatShown ? 'hidden'
              : appShown ? 'flex flex-1 border-r border-border'
              : 'flex w-full'
          }`}
          {...areaDrop('main')}
        >
          {mainStrip}
          {appView && (
            // Dragged down, the sheet follows the finger and goes past a quarter of its height.
            <div className='shrink-0 touch-none' {...sheetDrag}>
              <div className='flex justify-center pt-2 pb-1'>
                <span className='h-1 w-10 rounded-full bg-border' />
              </div>
              {sheetStrip}
            </div>
          )}
          <PaneBody
            conversationId={conversationId ?? ''}
            keys={appView ? sheetRest : mainKeys}
            active={appView ? sheetActive : mainActive}
            tabs={tabs}
            renderThread={renderThread}
            archived={archivedNode}
            chat={<>
          {/* Messages */}
          <div ref={paneRef} className='relative flex-1 min-h-0'>
            <SelectionReply
              paneRef={paneRef}
              onQuote={setQuote}
              onThread={startThread}
            />
            {/* Back to the latest messages, with what landed while reading up
                there. Bottom-right like every messenger; quiet until needed. */}
            {awayFromBottom && (
              <button
                onClick={scrollToBottom}
                title='Back to the latest messages'
                data-testid='jump-to-bottom'
                className='absolute bottom-4 right-4 z-20 flex h-9 w-9 items-center justify-center rounded-full border border-border bg-bg-alt text-text-muted shadow-md transition-colors hover:text-text-primary'
              >
                <ArrowDown size={16} />
                {newBelow > 0 && (
                  <span
                    data-testid='jump-to-bottom-count'
                    className='absolute -right-1.5 -top-1.5 flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-accent px-1 text-[10px] font-semibold text-white'
                  >
                    {newBelow}
                  </span>
                )}
              </button>
            )}

            {/* Floating date pill */}
            <div
              className={`absolute left-1/2 -translate-x-1/2 z-10 pointer-events-none transition-all duration-300 top-3 ${showFloating && floatingLabel ? 'opacity-100' : 'opacity-0'}`}
            >
              <span className='px-3 py-1 rounded-full bg-bg-alt text-[11px] text-text-muted font-medium border border-border shadow-sm'>
                {floatingLabel}
              </span>
            </div>

            <div ref={scrollContainerRef} data-testid='chat-scroll' className={`h-full overflow-y-auto overflow-x-clip [overflow-anchor:none] flex flex-col pb-6 ${messages.length === 0 ? 'pt-4' : 'pt-0'}`} onScroll={handleScroll}>
              <div ref={contentRef} className='mt-auto max-w-3xl mx-auto px-4 md:px-6 min-w-0 w-full'>
                {showSkeleton ? (
                  <MessageSkeleton />
                ) : (
                  <>
                    {conv?.from_id && !hasMore && (
                      <StartedFrom id={conv.from_id} onOpen={embedded ? opener?.open : openThread} />
                    )}
                    {hasMore && (
                      <div ref={topSentinelRef} className='flex justify-center py-4'>
                        <Loader2 size={16} className='animate-spin text-text-muted' />
                      </div>
                    )}
                    {/* A run with nothing to report is not in the transcript:
                        it is read from the routine's log, behind its chip. */}
                    {transcript.length === 0 && routineHome && loaded && !isProcessing && !outgoing && (
                      <div className='py-10 text-center text-[13px] text-text-muted' data-testid='routine-empty'>
                        Nothing to report so far. What each run did is under the routine, in the bar above.
                      </div>
                    )}
                    {transcript.map((item) =>
                      item.type === 'separator' ? (
                        <DateSeparator key={item.key} label={item.label} />
                      ) : item.type === 'unread' ? (
                        <UnreadSeparator key={item.key} onDismiss={dismissUnread} />
                      ) : item.type === 'runBlock' ? (
                        <div
                          key={item.key}
                          data-run-id={item.runId}
                          // The run asked for: a mark in the margin, as a reader
                          // would pencil one, under a tint that fades.
                          className={item.runId === focusRun
                            ? `relative -mx-4 rounded-r-xl px-4 transition-colors duration-[1500ms] before:absolute before:inset-y-2 before:left-0 before:w-[3px] before:rounded-full before:bg-accent/70 ${runLit ? 'bg-accent/[0.07]' : 'bg-transparent'}`
                            : undefined}
                        >
                          <RunBlock
                            runId={item.runId}
                            run={runsById.get(item.runId)}
                            quiet={item.msgs.every((m) => isQuietMessage(m, runsById))}
                            onThread={startThread}
                            modelLabels={modelLabels}
                            msgs={item.msgs}
                            live={isProcessing && item.msgs.some((m) => m.id === lastMessageId)}
                            lastMessageId={lastMessageId}
                            foreign={isForeignRun(conv, runsById.get(item.runId)?.source_id)}
                            onMarkUnread={canMarkUnread ? markUnread : undefined}
                          />
                          {threadMarks(item.msgs.map((m) => m.id))}
                        </div>
                      ) : (
                        <Fragment key={item.msg.id}>
                          <MessageBubble
                            msg={item.msg}
                            // The newest message while a turn runs is the one
                            // being written, and it shows the step it is on.
                            live={isProcessing && item.msg.id === lastMessageId}
                            modelLabel={modelLabels.get(item.msg.id)}
                            onMarkUnread={canMarkUnread ? markUnread : undefined}
                            onThread={startThread}
                          />
                          {threadMarks([item.msg.id])}
                        </Fragment>
                      ),
                    )}
                    {outgoing?.kind === 'message' && <OutgoingBubble outgoing={outgoing} />}
                    <LiveTurn conversationId={conversationId} />
                    {/* A text Jarvis wants approved before it goes out: in the
                        conversation, where it was asked, not on the composer. */}
                    {pending && reviewOf(pending) && conversationId && (
                      <ReviewCard key={pending.request_id} conversationId={conversationId} question={pending} variant='chat' />
                    )}
                    {/* Parked is not thinking: the loader rests while he waits on you.
                        The question itself sits on the composer, below. */}
                    <JarvisIndicator isThinking={isProcessing && !pending} live={isProcessing ? messages[messages.length - 1] : undefined} />
                  </>
                )}
              </div>
            </div>
          </div>

          {/* Put away: it says so, and how long it has left. Writing brings it back too. */}
          {conv?.archived_at && (
            <div className='flex justify-center px-4 pb-1' data-testid='archived-banner'>
              <span className='inline-flex items-center gap-2 rounded-full border border-border bg-surface px-3 py-1 text-[12px] text-text-secondary'>
                <Archive size={12} className='shrink-0 text-text-muted' />
                Archived — deleted for good {archiveDeadline(conv.archived_at)}
                <button
                  type='button'
                  onClick={() => useChatStore.getState().setArchived(conv.id, false)}
                  className='font-medium text-accent hover:underline'
                >
                  Bring back
                </button>
              </span>
            </div>
          )}

          {threadNews.length > 0 && (
            <div className='flex justify-center px-4 pb-1'>
              <button
                type='button'
                onClick={() => openThread(threadNews[0].id)}
                data-testid='thread-news'
                className='inline-flex max-w-full items-center gap-1.5 rounded-full border border-accent/30 bg-surface px-3 py-1 text-[12px] text-text-secondary shadow-sm transition-colors hover:border-accent/60 hover:text-text-primary'
              >
                {routineKindOf(threadNews[0]) === 'cron' ? <Clock size={12} className='shrink-0 text-text-muted' /> : routineKindOf(threadNews[0]) === 'webhook' ? <Link2 size={12} className='shrink-0 text-text-muted' /> : <Hash size={12} className='shrink-0 text-accent' />}
                <span className='truncate'><span className='font-medium text-text-primary'>{threadNews[0].title}</span> replied</span>
                <span className='shrink-0 inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-accent px-1 text-[10.5px] font-medium tabular-nums text-white' title={`${threadNews[0].unread_count} new`}>{threadNews[0].unread_count}</span>
                {threadNews.length > 1 && <span className='shrink-0 text-text-muted'>+{threadNews.length - 1} more</span>}
              </button>
            </div>
          )}

          {/* Input — none in the launcher's sheet: its native bar is the composer */}
          {!sheetView && <ChatInput
            // One per chat: what is recording or half-picked in one never
            // carries into the next. The draft itself lives in lib/drafts.
            key={conversationId}
            onSend={sendMessage}
            onSendAudio={sendAudio}
            transcribing={outgoing?.kind === 'voice'}
            onCancel={cancelMessage}
            isProcessing={isProcessing}
            conversationId={conversationId}
            onTyping={warm}
            autoFocus={!showSkeleton && messages.length === 0}
            question={pending ?? undefined}
            reviewInChat
            placeholder={embedded ? 'Write in the side chat…' : undefined}
            initialText={initialMessage || undefined}
            initialFiles={initialFiles || undefined}
            onInitialFilesConsumed={onInitialFilesConsumed}
            quote={quote}
            onClearQuote={() => setQuote(null)}
            focusKey={composeFocus || undefined}
            model={model}
            effort={effort}
            onModelChange={handleModelChange}
            onEffortChange={handleEffortChange}
            localOnly={!!conv?.is_private}
            // An empty chat can still become a routine: this one, fed on a
            // schedule or by a webhook.
            onCreateRoutine={conv && !routine && messages.length === 0 && loaded
              ? async (r) => {
                  await createRoutine(r, { chatId: conv.parent_id ?? conv.id, model, effort })
                }
              : undefined}
            routineKind={routineAsked}
          />}
            </>}
          />
        </div>

        {/* Side panel: the app, documents, links and threads, as tabs */}
        {isDesktop && appShown && chatShown && (
          <ResizeHandle
            label='Resize the side panel'
            onStart={() => {
              appDragFrom.current = appPct
            }}
            onMove={(dx) => {
              const total = splitRef.current?.clientWidth ?? 0
              if (!total) return
              // Dragging right gives the chat more room, so the app's share falls.
              const next = appDragFrom.current - (dx / total) * 100
              setAppPct(Math.min(APP_MAX_PCT, Math.max(APP_MIN_PCT, next)))
            }}
            onReset={() => setAppPct(APP_DEFAULT_PCT)}
          />
        )}

        {sideExists && (
          // Hidden rather than unmounted, so the app keeps its state while away.
          <div
            className={appView ? 'flex flex-1 flex-col h-full min-w-0' : `${appShown ? 'flex' : 'hidden'} flex-col h-full min-w-0 ${chatShown ? 'shrink-0' : 'flex-1'}`}
            // Only beside the chat: alone, it takes the full width, so a share
            // of a split it isn't part of would just break it.
            style={chatShown && !appView ? { width: `${appPct}%` } : undefined}
            {...areaDrop('side')}
          >
            {sideStrip}
            <PaneBody
              conversationId={conversationId!}
              // The app view: the app alone behind the sheet, which has the rest.
              keys={appView ? ['app'] : sideKeys}
              active={appView ? 'app' : sideActive}
              tabs={tabs}
              renderThread={renderThread}
              archived={archivedNode}
              empty={
                <div data-testid='side-empty' className='flex flex-1 flex-col items-center justify-center gap-2 px-8 text-center text-[13px] text-text-muted'>
                  <PanelRight size={20} className='mb-1' />
                  <p className='text-text-secondary'>Threads and documents can sit here, beside the chat.</p>
                  <p className='text-[12px]'>Drag a tab here, or start a thread with +.</p>
                </div>
              }
              app={hasApp ? (
                <AppPreview
                  appSlug={conv!.app_path!.replace(/^apps\//, '')}
                  appToken={appShareToken}
                  refreshKey={appRefreshKey}
                  onRefresh={bumpApp}
                  shareIntent={shareIntent}
                  onShareIntentConsumed={onShareIntentConsumed}
                  toolbar={false}
                  conversationId={conversationId}
                  onCall={withTabs ? handleAppCall : undefined}
                />
              ) : undefined}
            />
          </div>
        )}

        {/* The side panel put away: dragging a tab shows where to drop it to open it. */}
        {isDesktop && dragging && !appShown && (
          <div
            data-testid='side-drop'
            onDragOver={(e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'move' }}
            onDrop={(e) => { e.preventDefault(); e.stopPropagation(); dropTab(dragging, 'side') }}
            className='absolute inset-y-0 right-0 z-30 flex w-56 items-center justify-center border-l-2 border-dashed border-accent/60 bg-accent/10 px-6 text-center text-[13px] font-medium text-accent backdrop-blur-[1px]'
          >
            Drop to open beside the chat
          </div>
        )}

      </div>
    </div>
    </PanelOpenerContext.Provider>
    </ThreadOpenerContext.Provider>
  )
}

/**
 * Reveal `target` progressively, so text appears word-by-word regardless of how
 * chunkily it arrived.
 *
 * This has to be client-side. The CLI batches its own partial messages before we
 * ever see them (a 241-char answer measured as 8 deltas, some 100+ chars), so
 * network events alone render as a few big jumps no matter how fast we forward
 * them. Decoupling the reveal from arrival is what makes it read as typing.
 *
 * Catches up proportionally — a fixed chars-per-tick rate would fall further and
 * further behind on a long answer and still be typing after the turn ended.
 */
function useTypewriter(target: string): string {
  const [shown, setShown] = useState(0)

  // Read through a ref inside the tick so the interval doesn't have to be torn
  // down and rebuilt on every delta (or, worse, on every tick).
  const targetRef = useRef(target)
  targetRef.current = target

  // The buffer only ever shrinks when it is cleared for a new turn (or a partial
  // is retracted), so the reveal restarts with it — adjusted during render, not
  // in an effect, which would leave a frame showing the new turn's opening text
  // in one jump. Merely clamping was worse still: `shown` stayed at the previous
  // turn's length, so every turn after the first appeared instantly.
  if (shown > target.length) setShown(target.length)

  const revealed = Math.min(shown, target.length)
  const caughtUp = revealed >= target.length

  useEffect(() => {
    if (caughtUp) return
    const id = setInterval(() => {
      setShown((n) => {
        const len = targetRef.current.length
        const at = Math.min(n, len)
        if (at >= len) return at
        // ~25% of the backlog per tick, min 2 chars: converges fast on a burst,
        // still visibly incremental on a trickle.
        return at + Math.max(2, Math.ceil((len - at) * 0.25))
      })
    }, 33)
    return () => clearInterval(id)
  }, [caughtUp])

  return target.slice(0, revealed)
}

/**
 * The answer text of the turn in progress.
 *
 * Not persisted: when the block closes, the real message row arrives and the
 * store clears this. It renders through `markdownComponents` — the same renderer
 * MessageBubble uses — so that swap doesn't re-layout.
 */
function LiveTurn({ conversationId }: { conversationId?: string }) {
  const streaming = useChatStore((s) =>
    conversationId ? s.streaming[conversationId] ?? '' : '',
  )
  const shown = useTypewriter(streaming)
  if (!shown) return null

  return (
    <div className='flex items-start mb-5'>
      <div className='max-w-full min-w-0'>
        <div className='markdown text-base leading-relaxed'>
          <ReactMarkdown
            remarkPlugins={[remarkGfm]}
            rehypePlugins={[rehypeRaw]}
            components={markdownComponents}
          >
            {shown}
          </ReactMarkdown>
        </div>
      </div>
    </div>
  )
}

/**
 * The first message of a chat started from Today, drawn like the bubble it
 * becomes while its files finish uploading — each one spinning until it is up.
 * The saved message replaces it (lib/outbox).
 */
function OutgoingBubble({ outgoing }: { outgoing: Extract<Outgoing, { kind: 'message' }> }) {
  return (
    <div data-testid='outgoing-message' className='flex justify-end mb-5 animate-fade-in'>
      <div className='max-w-[75%] break-words bg-accent-subtle text-text-primary rounded-2xl rounded-br-md px-4 py-3 text-base leading-relaxed'>
        {outgoing.files.length > 0 && (
          <div className={`flex flex-wrap gap-2 ${outgoing.text.trim() ? 'mb-2' : ''}`}>
            {outgoing.files.map((f, i) => (
              <div key={i} className='relative'>
                {f.preview ? (
                  <img src={f.preview} alt={f.name} className='max-w-[240px] max-h-[200px] rounded-lg object-cover border border-border' />
                ) : (
                  <div className='flex items-center gap-2 px-3 py-2 rounded-lg border border-border bg-bg'>
                    <FileText size={16} className='text-text-muted shrink-0' />
                    <span className='text-xs text-text-primary truncate max-w-[180px]'>{f.name}</span>
                  </div>
                )}
                {f.uploading && (
                  <div data-testid='outgoing-uploading' className='absolute inset-0 flex items-center justify-center rounded-lg bg-black/40'>
                    <Loader2 size={18} className='animate-spin text-white' />
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
        {outgoing.text.trim() && <p className='whitespace-pre-wrap'>{outgoing.text.trim()}</p>}
      </div>
    </div>
  )
}

/**
 * The Jarvis loader at the foot of the list. While a turn runs it is the
 * spinner: what he is on sits next to it. No time until the turn ends.
 */
function JarvisIndicator({ isThinking, live }: { isThinking: boolean; live?: Message }) {
  const [staticFrame, setStaticFrame] = useState<string | null>(null)
  const status = useMemo(() => (isThinking && live ? liveStatus(live) : null), [isThinking, live])

  useEffect(() => {
    const img = new Image()
    img.onload = () => {
      const canvas = document.createElement('canvas')
      canvas.width = img.naturalWidth
      canvas.height = img.naturalHeight
      canvas.getContext('2d')?.drawImage(img, 0, 0)
      setStaticFrame(canvas.toDataURL())
    }
    img.src = `${BASE_PATH}/images/jarvis_loading.gif`
  }, [])

  return (
    <div data-testid='jarvis-indicator' className='mb-3'>
      <div className='flex items-center gap-2'>
        <img
          key={isThinking ? 'thinking' : 'idle'}
          src={isThinking ? `${BASE_PATH}/images/jarvis_loading.gif` : (staticFrame || `${BASE_PATH}/images/jarvis_loading.gif`)}
          alt='Jarvis'
          className='w-10 h-10 shrink-0 mix-blend-multiply dark:mix-blend-screen'
        />
        {status && (
          <div data-testid='live-status' className='min-w-0 flex-1 text-[13px] leading-relaxed text-text-muted'>
            {status.note ? (
              <Markdown text={status.note} />
            ) : (
              <span className='line-clamp-1'>{status.tool ?? 'Working…'}</span>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

function DateSeparator({ label }: { label: string }) {
  return (
    <div data-date-label={label} className='flex items-center gap-3 my-4'>
      <div className='flex-1 h-px bg-border' />
      <span className='text-[11px] text-text-muted/60 font-medium shrink-0'>{label}</span>
      <div className='flex-1 h-px bg-border' />
    </div>
  )
}

// Where reading left off. Same shape as the date separator — a label between
// two rules — so the two stack without fighting, but in accent rather than
// grey so it reads as a state and not as another date.
//
// Dimmed accent, not solid: this marker now persists for the whole visit, and
// at full strength it read as an error the entire time it was on screen. The
// subtle fill carries the same colour at a weight you can sit next to.
//
// Quiet, grey, a bookmark rather than an alert: the chat opens with it at the
// top of the viewport, so it needs no colour to be found. Clicking it is the
// way to put it away without leaving the conversation, so the whole row is the
// button and the rules darken with it on hover.
function UnreadSeparator({ onDismiss }: { onDismiss: () => void }) {
  return (
    // scroll-mt keeps the label clear of the header and the date pill.
    <button
      id={UNREAD_ANCHOR_ID}
      type='button'
      onClick={onDismiss}
      title='Click to dismiss'
      className='group flex w-full items-center gap-3 my-5 scroll-mt-16'
    >
      <div className='flex-1 h-px bg-border transition-colors group-hover:bg-text-muted/40' />
      <span className='shrink-0 rounded-full bg-surface2 px-2.5 py-1 text-[11px] font-medium uppercase tracking-wide text-text-muted transition-colors group-hover:text-text-primary'>
        Unread messages
      </span>
      <div className='flex-1 h-px bg-border transition-colors group-hover:bg-text-muted/40' />
    </button>
  )
}

// Donut showing how full the conversation's context is. Hidden below 50% —
// under that there is nothing to decide, and a permanent gauge would just be
// noise in the title bar.
const CONTEXT_GAUGE_THRESHOLD = 50

// `windowTokens`, not `window` — a prop by that name would shadow the global
// inside this component.
function ContextGauge({ tokens, windowTokens }: { tokens?: number | null; windowTokens?: number | null }) {
  if (!tokens || !windowTokens) return null
  const pct = Math.min(100, Math.round((tokens / windowTokens) * 100))
  if (pct < CONTEXT_GAUGE_THRESHOLD) return null

  const radius = 6
  const circumference = 2 * Math.PI * radius
  const color =
    pct >= 90 ? 'text-red-500' : pct >= 75 ? 'text-amber-500' : 'text-text-muted'

  return (
    <span
      className={`shrink-0 flex items-center ${color}`}
      title={`Context ${pct}% used — ${Math.round(tokens / 1000)}k / ${Math.round(windowTokens / 1000)}k tokens`}
    >
      <svg width='16' height='16' viewBox='0 0 16 16' className='-rotate-90'>
        <circle cx='8' cy='8' r={radius} fill='none' stroke='currentColor' strokeWidth='2' opacity='0.25' />
        <circle
          cx='8'
          cy='8'
          r={radius}
          fill='none'
          stroke='currentColor'
          strokeWidth='2'
          strokeLinecap='round'
          strokeDasharray={circumference}
          strokeDashoffset={circumference * (1 - pct / 100)}
        />
      </svg>
    </span>
  )
}

function MessageSkeleton() {
  return (
    <div className='space-y-6 animate-fade-in'>
      {/* User message skeleton */}
      <div className='flex justify-end'>
        <div className='skeleton h-10 w-48 rounded-2xl' />
      </div>
      {/* Assistant message skeleton */}
      <div className='flex justify-start'>
        <div className='space-y-2 max-w-[70%]'>
          <div className='skeleton h-4 w-80' />
          <div className='skeleton h-4 w-64' />
          <div className='skeleton h-4 w-72' />
        </div>
      </div>
      {/* Another pair */}
      <div className='flex justify-end'>
        <div className='skeleton h-10 w-36 rounded-2xl' />
      </div>
      <div className='flex justify-start'>
        <div className='space-y-2 max-w-[70%]'>
          <div className='skeleton h-4 w-72' />
          <div className='skeleton h-4 w-56' />
        </div>
      </div>
    </div>
  )
}

/**
 * Under a message a thread was started from: the way into it, as Slack's
 * "3 replies" — its name, and whether something new landed there.
 */
function ThreadMarks({ threads, openId, onOpen }: { threads: Conversation[]; openId: string | null; onOpen: (id: string) => void }) {
  return (
    <div className='-mt-3 mb-5 flex flex-col items-start gap-1' data-testid='thread-marks'>
      {threads.map((t) => {
        const unread = t.unread_count > 0 && t.id !== openId
        return (
          <button
            key={t.id}
            type='button'
            onClick={() => onOpen(t.id)}
            className={`group inline-flex max-w-full items-center gap-1.5 rounded-lg border px-2 py-1 text-[12px] transition-colors ${t.id === openId ? 'border-accent/40 bg-accent/5 text-text-primary' : 'border-border text-text-secondary hover:border-accent/40 hover:bg-surface2'}`}
          >
            <Hash size={12} className='shrink-0 text-accent' />
            <span className='truncate'>{t.title}</span>
            {unread ? (
              <span className='shrink-0 rounded-full bg-accent px-1.5 text-[10.5px] font-medium text-white'>{t.unread_count} new</span>
            ) : (
              <span className='shrink-0 text-text-muted'>· {new Date(t.updated_at * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
            )}
          </button>
        )
      })}
    </div>
  )
}

/** A side chat started from another thread of its chat: the way back to it. */
function StartedFrom({ id, onOpen }: { id: string; onOpen?: (id: string) => void }) {
  const title = useChatStore((s) => s.conversations[id]?.title)
  if (!title) return null
  return (
    <div className='mb-4 flex justify-center' data-testid='started-from'>
      <button
        type='button'
        disabled={!onOpen}
        onClick={() => onOpen?.(id)}
        className='inline-flex max-w-full items-center gap-1 rounded-full bg-surface2 px-2.5 py-0.5 text-[11px] text-text-muted transition-colors hover:text-text-primary'
      >
        <Hash size={10} className='shrink-0' />
        <span className='truncate'>Started from {title}</span>
      </button>
    </div>
  )
}
