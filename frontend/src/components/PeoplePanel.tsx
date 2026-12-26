import { useEffect, useState } from 'react'
import { Check, Copy, Link2, User } from 'lucide-react'
import { api, type AccountsList } from '../api'
import { relative, upcomingLabel } from '../lib/runs'

/** Settings › People: who has an account here, and the links that let someone in. Admins only. */
export default function PeoplePanel({ ownId }: { ownId: string }) {
  const [people, setPeople] = useState<AccountsList | null>(null)
  const [note, setNote] = useState('')
  const [creating, setCreating] = useState(false)
  const [error, setError] = useState('')
  /** The link just created: shown once, the list only has its note. */
  const [fresh, setFresh] = useState<{ id: string; url: string } | null>(null)
  const [copied, setCopied] = useState(false)
  const [confirming, setConfirming] = useState<string | null>(null)

  async function load() {
    try {
      setPeople(await api.getAccounts())
    } catch (err: any) {
      setError(err.message)
    }
  }

  useEffect(() => {
    load()
  }, [])

  async function create() {
    if (creating) return
    setCreating(true)
    setError('')
    try {
      const { id, url } = await api.createInvite(note.trim() || undefined)
      setFresh({ id, url })
      setCopied(false)
      setNote('')
      load()
    } catch (err: any) {
      setError(err.message)
    } finally {
      setCreating(false)
    }
  }

  async function revoke(id: string) {
    setError('')
    try {
      await api.deleteInvite(id)
      if (fresh?.id === id) setFresh(null)
    } catch (err: any) {
      setError(err.message)
    }
    setConfirming(null)
    load()
  }

  async function remove(id: string, email: string) {
    if (!confirm(`Remove access for ${email}? They can no longer sign in; their data stays on the server.`)) return
    setError('')
    try {
      await api.deleteAccount(id)
    } catch (err: any) {
      setError(err.message)
    }
    load()
  }

  function copyLink(url: string) {
    navigator.clipboard.writeText(url)
    setCopied(true)
    setTimeout(() => setCopied(false), 2000)
  }

  return (
    <div className='flex flex-col gap-3'>
      {/* The one time the link is visible. */}
      {fresh && (
        <div className='bg-surface border border-accent/50 rounded-2xl px-4 py-3 flex flex-col gap-2'>
          <div className='text-sm text-text-primary'>
            Invite link created — copy it now, it is shown once. Valid 7 days, for one person.
          </div>
          <div className='flex gap-2 items-center'>
            <code className='flex-1 bg-bg border border-border rounded-lg px-3 py-1.5 text-xs font-mono break-all text-text-primary'>
              {fresh.url}
            </code>
            <button
              onClick={() => copyLink(fresh.url)}
              className='shrink-0 inline-flex items-center gap-1.5 rounded-lg border border-border bg-bg px-2.5 py-1.5 text-xs text-text-primary hover:border-accent transition-colors'
            >
              {copied ? <Check size={13} /> : <Copy size={13} />}
              {copied ? 'Copied' : 'Copy'}
            </button>
          </div>
          <button
            onClick={() => setFresh(null)}
            className='self-start text-xs text-text-muted hover:text-text-primary transition-colors'
          >
            Done
          </button>
        </div>
      )}

      <div className='rounded-2xl border border-border bg-surface divide-y divide-border'>
        {people?.accounts.map((a) => (
          <div key={a.id} className='px-4 py-3 flex items-center gap-3'>
            <User size={14} className='shrink-0 text-text-muted' />
            <div className='flex-1 min-w-0'>
              <div className='text-sm text-text-primary truncate'>{a.email}</div>
              {a.createdAt != null && <div className='text-xs text-text-muted truncate'>joined {relative(a.createdAt)}</div>}
            </div>
            {a.id === ownId ? (
              <span className='shrink-0 text-xs text-text-muted'>You</span>
            ) : (
              <button
                onClick={() => remove(a.id, a.email)}
                aria-label={`Remove access for ${a.email}`}
                className='shrink-0 text-xs text-text-muted hover:text-danger transition-colors'
              >
                Remove access
              </button>
            )}
          </div>
        ))}
        {people?.invites.map((i) => (
          <div key={i.id} className='px-4 py-3 flex items-center gap-3'>
            <Link2 size={14} className='shrink-0 text-text-muted' />
            <div className='flex-1 min-w-0'>
              <div className='text-sm text-text-primary truncate'>{i.note || 'Invitation'}</div>
              <div className='text-xs text-text-muted truncate'>invited · expires {upcomingLabel(i.expiresAt)}</div>
            </div>
            {confirming === i.id ? (
              <div className='flex gap-2 items-center shrink-0'>
                <button onClick={() => revoke(i.id)} className='text-xs text-danger hover:opacity-80 transition-opacity'>
                  Revoke
                </button>
                <button onClick={() => setConfirming(null)} className='text-xs text-text-muted hover:text-text-primary transition-colors'>
                  Cancel
                </button>
              </div>
            ) : (
              <button
                onClick={() => setConfirming(i.id)}
                className='shrink-0 text-xs text-text-muted hover:text-danger transition-colors'
              >
                Revoke
              </button>
            )}
          </div>
        ))}
        {people?.invites.length === 0 && (
          <div className='px-4 py-3 text-sm text-text-muted'>No pending invitation.</div>
        )}
        <div className='px-4 py-2.5 flex gap-2 items-center'>
          <input
            placeholder='Who is it for? (optional)'
            value={note}
            onChange={(e) => setNote(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') create()
            }}
            className='flex-1 min-w-0 bg-transparent text-sm text-text-primary placeholder:text-text-muted focus:outline-none'
          />
          <button
            onClick={create}
            disabled={creating}
            className='shrink-0 inline-flex items-center rounded-lg border border-border bg-bg px-2.5 py-1 text-xs text-text-primary hover:border-accent transition-colors disabled:opacity-50'
          >
            {creating ? 'Creating…' : 'Create invite link'}
          </button>
        </div>
      </div>
      {error && <div className='text-danger text-xs'>{error}</div>}
      {people && (
        <div className='text-xs text-text-muted'>{people.accounts.length} of {people.max} accounts</div>
      )}
    </div>
  )
}
