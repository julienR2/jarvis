import { useState, useRef, forwardRef, useImperativeHandle } from 'react'
import { MoreHorizontal, ChevronDown, Archive, Bell, BellOff, CircleDot, Sparkles, Pencil, FolderInput, RefreshCw, ExternalLink, Copy, KeyRound, Brain, Hash, Clock } from 'lucide-react'
import Popover from './Popover'
import DossierDialog from './DossierDialog'
import { useChatStore } from '../stores/chatStore'

export type NotifyMode = 'subscribe' | 'unsubscribe' | 'auto' | 'silent'

// Auto first — the default, and the only one where Jarvis decides — then the
// fixed ones from loudest to quietest. Whatever the mode, a failed run and a
// question waiting on the person get through (backend notify.ts).
export const NOTIFY_OPTIONS: { value: NotifyMode; label: string; icon: typeof Bell; hint: string }[] = [
  { value: 'auto', label: 'Auto', icon: Sparkles, hint: 'Jarvis decides: a badge, a push, or nothing' },
  { value: 'subscribe', label: 'Always', icon: Bell, hint: 'A badge and a push for every answer' },
  { value: 'unsubscribe', label: 'Badge', icon: CircleDot, hint: 'A badge for every answer, never a push' },
  { value: 'silent', label: 'Silent', icon: BellOff, hint: 'Only failures and runs waiting on you reach you' },
]

interface Props {
  /** Put it away, with what is under it — the Archive keeps it a week. */
  onArchive: () => void
  onRename?: () => void
  notify?: NotifyMode
  onNotifyChange?: (mode: NotifyMode) => void
  conversationId?: string
  /** Opens the parent's section picker — the menu itself stays dumb, like onRename. */
  onMove?: () => void
  /** Starts a side chat of this chat, beside it. */
  onNewThread?: () => void
  /** The chat's routines, when it has some: their page, filtered to it. */
  routines?: { count: number; onOpen: () => void }
  /** Its archived threads, when it has some: a tab of the side pane. */
  archivedThreads?: { count: number; onOpen: () => void }
  onRefreshApp?: () => void
  appUrl?: string
  onRotateAppToken?: () => Promise<void>
  /** Extra classes for the trigger button */
  triggerClassName?: string
  /** Sidebar mode: only show ⋯ trigger and Edit/Delete in dropdown */
  compact?: boolean
  /** Beside a title: a chevron that says the title has a menu, opening under it. */
  chevron?: boolean
}

const ITEM = 'w-full flex items-center gap-2.5 px-2 py-1.5 text-sm text-text-secondary hover:bg-surface2 transition-colors rounded-lg whitespace-nowrap'

export interface ConversationMenuHandle {
  open(): void
}

const ConversationMenu = forwardRef<ConversationMenuHandle, Props>(
  function ConversationMenu({
    onArchive, onRename,
    notify = 'auto', onNotifyChange,
    conversationId,
    onMove,
    onNewThread, routines, archivedThreads,
    onRefreshApp, appUrl, onRotateAppToken,
    triggerClassName = '',
    compact = false,
    chevron = false,
  }, ref) {
    const [open, setOpen] = useState(false)
    const btnRef = useRef<HTMLButtonElement>(null)
    // A dossier is a top-level chat's; an old private one can't be (its memory is a file the agent reads).
    const dossierState = useChatStore((s) => {
      const c = conversationId ? s.conversations[conversationId] : undefined
      if (!c || c.parent_id || c.is_private) return null
      return c.is_dossier ? 'on' : 'off'
    })
    const [dossierOpen, setDossierOpen] = useState(false)

    useImperativeHandle(ref, () => ({
      open() { setOpen(true) },
    }))

    return (
      <div className={`relative items-center ${triggerClassName || 'flex'} ${open ? '!flex' : ''}`}>
        <button
          ref={btnRef}
          onClick={() => setOpen(o => !o)}
          className={`flex items-center gap-1.5 rounded-lg text-text-muted hover:text-text-primary hover:bg-surface2 transition-colors shrink-0 ${compact ? 'px-1.5 py-0.5' : chevron ? 'p-1' : 'px-2 py-1'} ${open ? 'bg-surface2 text-text-primary' : ''}`}
          title='Conversation options'
        >
          {chevron ? <ChevronDown size={14} /> : <MoreHorizontal size={14} />}
        </button>

        <Popover anchor={btnRef} open={open} onClose={() => setOpen(false)} placement={chevron ? 'bottom-start' : 'bottom-end'} className={`${compact ? 'min-w-[150px]' : 'w-72 max-w-[calc(100vw-16px)]'} bg-surface border border-border rounded-xl shadow-md/5 p-1`}>
          {/* The panel is portalled, but React events still bubble to the row
              that rendered it — a click here must not also open the chat. */}
          <div onClick={(e) => e.stopPropagation()}>

            {!compact && (
              <>
                {/* Notify toggle. */}
                <div className='px-2 py-1.5'>
                  <span className='text-[11px] text-text-muted font-medium'>Notifications</span>
                  {!onNotifyChange ? null : (
                    <div className='flex gap-0.5 mt-1 bg-surface2 rounded-lg p-0.5'>
                      {NOTIFY_OPTIONS.map(({ value, label, icon: Icon }) => (
                        <button
                          key={value}
                          onClick={() => onNotifyChange?.(value)}
                          className={`flex-1 flex items-center justify-center gap-1 px-2 py-1 text-[11px] rounded-md transition-colors ${
                            notify === value
                              ? 'bg-bg text-text-primary shadow-sm'
                              : 'text-text-muted hover:text-text-primary'
                          }`}
                          title={`Notifications: ${label}`}
                        >
                          <Icon size={11} />
                          {label}
                        </button>
                      ))}
                    </div>
                  )}
                  {onNotifyChange && (
                    <div className='mt-1 text-[10.5px] text-text-muted'>
                      {NOTIFY_OPTIONS.find((o) => o.value === notify)?.hint}
                    </div>
                  )}
                </div>

                <div className='h-px bg-border my-1' />
              </>
            )}

            {/* The chat's threads: a new one; its routines and the ones put away. */}
            {(onNewThread || routines || archivedThreads) && (
              <>
                {onNewThread && (
                  <button
                    onClick={() => { setOpen(false); onNewThread() }}
                    className={ITEM}
                  >
                    <Hash size={14} />
                    New thread
                  </button>
                )}
                {!compact && routines && (
                  <button
                    onClick={() => { setOpen(false); routines.onOpen() }}
                    data-testid='menu-routines'
                    className={ITEM}
                  >
                    <Clock size={14} />
                    <span className='flex-1 text-left'>Routines</span>
                    <span className='text-[11px] text-text-muted tabular-nums'>{routines.count}</span>
                  </button>
                )}
                {!compact && archivedThreads && (
                  <button
                    onClick={() => { setOpen(false); archivedThreads.onOpen() }}
                    data-testid='menu-archived-threads'
                    className={ITEM}
                  >
                    <Archive size={14} />
                    <span className='flex-1 text-left'>Archived threads</span>
                    <span className='text-[11px] text-text-muted tabular-nums'>{archivedThreads.count}</span>
                  </button>
                )}
                {!compact && <div className='h-px bg-border my-1' />}
              </>
            )}

            {onRefreshApp && (
              <>
                <button
                  onClick={() => { setOpen(false); onRefreshApp() }}
                  className='w-full flex items-center gap-2.5 px-2 py-1.5 text-sm text-text-secondary hover:bg-surface2 transition-colors rounded-lg'
                >
                  <RefreshCw size={14} />
                  Refresh preview
                </button>
                {appUrl && (
                  <>
                    <a
                      href={appUrl}
                      target='_blank'
                      rel='noopener noreferrer'
                      onClick={() => setOpen(false)}
                      className='w-full flex items-center gap-2.5 px-2 py-1.5 text-sm text-text-secondary hover:bg-surface2 transition-colors rounded-lg'
                    >
                      <ExternalLink size={14} />
                      Open in new tab
                    </a>
                    <button
                      onClick={async () => {
                        await navigator.clipboard.writeText(
                          new URL(appUrl, window.location.origin).toString(),
                        )
                        setOpen(false)
                        window.__jarvisToast?.success('App link copied. It opens the app alone, without the chat.')
                      }}
                      className='w-full flex items-center gap-2.5 px-2 py-1.5 text-sm text-text-secondary hover:bg-surface2 transition-colors rounded-lg'
                    >
                      <Copy size={14} />
                      Copy app link
                    </button>
                    <button
                      onClick={async () => {
                        // Anyone still holding the old link loses access, so
                        // make that consequence explicit before doing it.
                        if (!confirm(
                          'Make a new app link?\n\nThe current link will stop working for anyone you gave it to.',
                        )) return
                        setOpen(false)
                        try {
                          await onRotateAppToken?.()
                          window.__jarvisToast?.success('New app link made. The old one no longer works.')
                        } catch {
                          window.__jarvisToast?.error("Couldn't generate a new link.")
                        }
                      }}
                      className='w-full flex items-center gap-2.5 px-2 py-1.5 text-sm text-text-secondary hover:bg-surface2 transition-colors rounded-lg'
                    >
                      <KeyRound size={14} className='shrink-0' />
                      {/* Long enough to wrap in the menu's width: keep it
                          left-aligned like the other items, not centered. */}
                      <span className='flex-1 text-left'>New link (the old one stops working)</span>
                    </button>
                    {/* The link's token can write the app's saved state too
                        (routes/apps.ts), for this app only: say so. */}
                    <p className='px-2 pt-0.5 pb-1 text-[11.5px] leading-snug text-text-muted max-w-[15rem] whitespace-normal' data-testid='app-link-note'>
                      Anyone with the link can use the app and change what it saves.
                    </p>
                  </>
                )}
                <div className='h-px bg-border my-1' />
              </>
            )}

            {conversationId && !compact && dossierState && (
              <button
                onClick={() => { setOpen(false); setDossierOpen(true) }}
                className='w-full flex items-center gap-2.5 px-2 py-1.5 text-sm text-text-secondary hover:bg-surface2 transition-colors rounded-lg whitespace-nowrap'
              >
                <Brain size={14} />
                {dossierState === 'on' ? 'Dossier…' : 'Make it a dossier'}
              </button>
            )}

            {onMove && (
              <button
                onClick={() => { setOpen(false); onMove() }}
                className='w-full flex items-center gap-2.5 px-2 py-1.5 text-sm text-text-secondary hover:bg-surface2 transition-colors rounded-lg whitespace-nowrap'
              >
                <FolderInput size={14} />
                Move to category
              </button>
            )}

            <button
              onClick={() => { setOpen(false); onRename?.() }}
              className='w-full flex items-center gap-2.5 px-2 py-1.5 text-sm text-text-secondary hover:bg-surface2 transition-colors rounded-lg'
            >
              <Pencil size={14} />
              Edit name
            </button>

            <button
              onClick={() => { setOpen(false); onArchive() }}
              className='w-full flex items-center gap-2.5 px-2 py-1.5 text-sm text-text-secondary hover:bg-surface2 transition-colors rounded-lg'
            >
              <Archive size={14} />
              Archive
            </button>
          </div>
        </Popover>

        {dossierOpen && conversationId && (
          <DossierDialog conversationId={conversationId} onClose={() => setDossierOpen(false)} />
        )}

      </div>
    )
  },
)

export default ConversationMenu
