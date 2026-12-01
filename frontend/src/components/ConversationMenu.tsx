import { useState, useRef, forwardRef, useImperativeHandle } from 'react'
import { MoreHorizontal, Archive, Bell, BellOff, CircleDot, Sparkles, Pencil, FolderInput, RefreshCw, ExternalLink, Copy, KeyRound, Share2, Smartphone, Brain } from 'lucide-react'
import Popover from './Popover'
import ShareDialog from './ShareDialog'
import DossierDialog from './DossierDialog'
import { useChatStore } from '../stores/chatStore'

type NotifyMode = 'subscribe' | 'unsubscribe' | 'auto' | 'silent'

// Auto first — the default, and the only one where Jarvis decides — then the
// fixed ones from loudest to quietest. Whatever the mode, a failed run and a
// question waiting on the person get through (backend notify.ts).
const NOTIFY_OPTIONS: { value: NotifyMode; label: string; icon: typeof Bell; hint: string }[] = [
  { value: 'auto', label: 'Auto', icon: Sparkles, hint: 'Jarvis decides: a badge, a push, or nothing' },
  { value: 'subscribe', label: 'Always', icon: Bell, hint: 'A badge and a push for every answer' },
  { value: 'unsubscribe', label: 'Badge', icon: CircleDot, hint: 'A badge for every answer, never a push' },
  { value: 'silent', label: 'Silent', icon: BellOff, hint: 'Only failures and runs waiting on you reach you' },
]

/** `https://host/path?q` → the same page, opened in Chrome as a browser tab. */
function chromeIntent(url: URL): string {
  return `intent://${url.host}${url.pathname}${url.search}#Intent;scheme=${url.protocol.replace(':', '')};package=com.android.chrome;S.browser_fallback_url=${encodeURIComponent(url.href)};end`
}

interface Props {
  /** Put it away, with what is under it — the Archive keeps it a week. */
  onArchive: () => void
  onRename?: () => void
  notify?: NotifyMode
  onNotifyChange?: (mode: NotifyMode) => void
  conversationId?: string
  /** Opens the parent's section picker — the menu itself stays dumb, like onRename. */
  onMove?: () => void
  onRefreshApp?: () => void
  appUrl?: string
  onRotateAppToken?: () => Promise<void>
  /** Extra classes for the trigger button */
  triggerClassName?: string
  /** Sidebar mode: only show ⋯ trigger and Edit/Delete in dropdown */
  compact?: boolean
}

export interface ConversationMenuHandle {
  open(): void
}

const ConversationMenu = forwardRef<ConversationMenuHandle, Props>(
  function ConversationMenu({
    onArchive, onRename,
    notify = 'auto', onNotifyChange,
    conversationId,
    onMove,
    onRefreshApp, appUrl, onRotateAppToken,
    triggerClassName = '',
    compact = false,
  }, ref) {
    const [open, setOpen] = useState(false)
    const [sharing, setSharing] = useState(false)
    const btnRef = useRef<HTMLButtonElement>(null)
    const isShortcut = useChatStore((s) => !!(conversationId && s.conversations[conversationId]?.shortcut_at))
    // A dossier is a top-level chat's; a private one can't be (its memory is a file the agent reads).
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
          className={`flex items-center gap-1.5 rounded-lg text-text-muted hover:text-text-primary hover:bg-surface2 transition-colors shrink-0 ${compact ? 'px-1.5 py-0.5' : 'px-2 py-1'} ${open ? 'bg-surface2 text-text-primary' : ''}`}
          title='Conversation options'
        >
          <MoreHorizontal size={14} />
        </button>

        <Popover anchor={btnRef} open={open} onClose={() => setOpen(false)} className={`${compact ? 'min-w-[150px]' : 'w-72 max-w-[calc(100vw-16px)]'} bg-surface border border-border rounded-xl shadow-md/5 p-1`}>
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
                    {/Android/i.test(navigator.userAgent) && (
                      // Installing needs Chrome itself: no install is offered
                      // from inside the installed Jarvis, and its scope (the
                      // whole site) would keep a plain link in here. An intent
                      // URL hands the share link to Chrome as a browser tab,
                      // where the app's Install button shows (app-manifest.ts).
                      <a
                        href={chromeIntent(new URL(appUrl, window.location.origin))}
                        onClick={() => setOpen(false)}
                        className='w-full flex items-center gap-2.5 px-2 py-1.5 text-sm text-text-secondary hover:bg-surface2 transition-colors rounded-lg'
                      >
                        <Smartphone size={14} />
                        Install on this phone
                      </a>
                    )}
                    <button
                      onClick={async () => {
                        await navigator.clipboard.writeText(
                          new URL(appUrl, window.location.origin).toString(),
                        )
                        setOpen(false)
                        window.__jarvisToast?.success('Share link copied.')
                      }}
                      className='w-full flex items-center gap-2.5 px-2 py-1.5 text-sm text-text-secondary hover:bg-surface2 transition-colors rounded-lg'
                    >
                      <Copy size={14} />
                      Copy share link
                    </button>
                    <button
                      onClick={async () => {
                        // Anyone still holding the old link loses access, so
                        // make that consequence explicit before doing it.
                        if (!confirm(
                          'Generate a new share link?\n\nThe current link will stop working for anyone you gave it to.',
                        )) return
                        setOpen(false)
                        try {
                          await onRotateAppToken?.()
                          window.__jarvisToast?.success('New share link generated. The old one no longer works.')
                        } catch {
                          window.__jarvisToast?.error("Couldn't generate a new link.")
                        }
                      }}
                      className='w-full flex items-center gap-2.5 px-2 py-1.5 text-sm text-text-secondary hover:bg-surface2 transition-colors rounded-lg'
                    >
                      <KeyRound size={14} />
                      New share link
                    </button>
                  </>
                )}
                <div className='h-px bg-border my-1' />
              </>
            )}

            {/* Sharing belongs to the chat's own title bar, not the sidebar's
                short menu (the id is passed there for the delete dialog). */}
            {conversationId && !compact && (
              <button
                onClick={() => { setOpen(false); setSharing(true) }}
                className='w-full flex items-center gap-2.5 px-2 py-1.5 text-sm text-text-secondary hover:bg-surface2 transition-colors rounded-lg'
              >
                <Share2 size={14} />
                Share conversation
              </button>
            )}

            {conversationId && !compact && (
              <button
                onClick={async () => {
                  setOpen(false)
                  const ok = await useChatStore.getState().setShortcut(conversationId, !isShortcut)
                  if (ok && !isShortcut) {
                    // Chrome re-reads the manifest only now and then, so say when to look.
                    window.__jarvisToast?.success('Added. Long-press the Jarvis icon to find it — it can take up to a day to show up.')
                  }
                }}
                className='w-full flex items-center gap-2.5 px-2 py-1.5 text-sm text-text-secondary hover:bg-surface2 transition-colors rounded-lg whitespace-nowrap'
              >
                <Smartphone size={14} />
                {isShortcut ? 'Remove from shortcuts' : 'Add to shortcuts'}
              </button>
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

        {sharing && conversationId && (
          <ShareDialog
            conversationId={conversationId}
            onClose={() => setSharing(false)}
          />
        )}
      </div>
    )
  },
)

export default ConversationMenu
