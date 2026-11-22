import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { api } from '../api'
import { useChatStore } from '../stores/chatStore'

interface Props {
  conversationId: string
  onClose: () => void
  /** Called once the chat is a dossier (just made one, or saved). */
  onSaved?: () => void
}

/**
 * Make a chat a dossier, or change its purpose — or turn it back into a
 * plain chat. The purpose is what the dossier is for, in a few lines: every
 * session in it, its threads and routines included, starts from it.
 */
export default function DossierDialog({ conversationId, onClose, onSaved }: Props) {
  const isDossier = useChatStore((s) => !!s.conversations[conversationId]?.is_dossier)
  const [purpose, setPurpose] = useState('')
  const [loaded, setLoaded] = useState(!isDossier)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!isDossier) return
    api.getDossier(conversationId)
      .then(({ dossier }) => setPurpose(dossier.purpose))
      .catch(() => {})
      .finally(() => setLoaded(true))
    // Read once, when the dialog opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversationId])

  // The backend announces the change (conversation_changed); reloading here
  // as well shows it at once in this tab.
  const done = () => {
    useChatStore.getState().loadConversations()
    onClose()
  }

  async function save() {
    setBusy(true)
    try {
      await api.setDossier(conversationId, purpose)
      onSaved?.()
      done()
    } catch (e) {
      window.__jarvisToast?.error((e as Error).message)
      setBusy(false)
    }
  }

  async function turnOff() {
    if (!confirm('Turn the dossier off?\n\nThe chat stays, and the memory file is kept on disk — but no session will be given it anymore.')) return
    setBusy(true)
    try {
      await api.removeDossier(conversationId)
      done()
    } catch (e) {
      window.__jarvisToast?.error((e as Error).message)
      setBusy(false)
    }
  }

  return createPortal(
    <div className='fixed inset-0 z-[300] flex items-center justify-center bg-black/40' onClick={onClose}>
      <div
        role='dialog'
        aria-label={isDossier ? 'Dossier' : 'Make it a dossier'}
        className='bg-surface border border-border rounded-xl p-4 w-[28rem] max-w-[calc(100vw-16px)] shadow-lg'
        onClick={(e) => e.stopPropagation()}
      >
        <h3 className='text-sm font-medium text-text-primary'>{isDossier ? 'Dossier' : 'Make it a dossier'}</h3>
        <p className='text-xs text-text-muted mt-1 mb-3'>
          A dossier keeps a memory of its own — what is open, what was decided, the facts that matter — which Jarvis
          keeps current as you go. Its side chats and routines share it. You can read and edit it in its Memory tab.
        </p>
        <label className='text-[11px] text-text-muted font-medium' htmlFor='dossier-purpose'>Purpose</label>
        <textarea
          id='dossier-purpose'
          autoFocus
          disabled={!loaded}
          value={purpose}
          onChange={(e) => setPurpose(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') onClose()
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) save()
          }}
          placeholder='What this dossier is for, and how to work in it.'
          rows={4}
          className='w-full mt-1 px-3 py-2 rounded-lg bg-bg border border-border text-sm text-text-primary focus:outline-none focus:border-accent resize-y'
        />
        <div className='flex items-center gap-2 mt-3'>
          {isDossier && (
            <button
              onClick={turnOff}
              disabled={busy}
              className='px-3 py-1.5 text-sm text-text-muted hover:text-red-500 transition-colors disabled:opacity-40'
            >
              Turn off
            </button>
          )}
          <div className='flex-1' />
          <button onClick={onClose} className='px-3 py-1.5 text-sm text-text-secondary hover:text-text-primary transition-colors'>
            Cancel
          </button>
          <button
            onClick={save}
            disabled={busy || !loaded}
            className='px-3 py-1.5 text-sm bg-accent text-white rounded-lg hover:bg-accent-hover transition-colors disabled:opacity-40'
          >
            {isDossier ? 'Save' : 'Make it a dossier'}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  )
}
