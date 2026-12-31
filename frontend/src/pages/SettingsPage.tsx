import { useState } from 'react'
import { Navigate, useNavigate, useSearchParams } from 'react-router-dom'
import { Bell, BellOff, Check, Copy, LogOut, RefreshCw, Send, Sparkles } from 'lucide-react'
import ContentLayout from '../components/ContentLayout'
import ApiKeysPanel from '../components/ApiKeysPage'
import PeoplePanel from '../components/PeoplePanel'
import { ShareSheetSettings } from '../components/ShareTargets'
import { useTheme, type Preference } from '../hooks/useTheme'
import { setChatDetail, useChatDetail, type ChatDetail } from '../lib/chatDetail'
import { useNotifications } from '../hooks/useNotifications'
import { reloadApp } from '../lib/reload'
import { BASE_PATH } from '../base'
import { useAccountMe } from '../lib/account'
import { clearAccountState } from '../lib/accountState'
import { api } from '../api'

/**
 * Settings › General: how the app looks and behaves, API keys, the account.
 *
 * Settings is a menu now (the sidebar's gear), not a page of tabs: General,
 * Routines, Capabilities (models, connectors, skills), Browser, Archive. The old
 * tab addresses still land where their content went.
 */
const LEGACY_TABS: Record<string, string> = {
  connectors: '/settings/customize?tab=connectors',
  models: '/settings/customize?tab=models',
}

export default function SettingsPage() {
  const [params] = useSearchParams()
  const me = useAccountMe()
  const legacy = LEGACY_TABS[params.get('tab') ?? '']
  if (legacy) return <Navigate to={legacy} replace />

  return (
    <ContentLayout title='General'>
      <div className='flex flex-col gap-8'>
        <section>
          <SectionTitle>Appearance &amp; behaviour</SectionTitle>
          <Card>
            <ThemeRow />
            <ChatDetailRow />
            <NotificationsRow />
          </Card>
        </section>

        <section>
          <SectionTitle>Share sheet</SectionTitle>
          <ShareSheetSettings />
        </section>

        <section>
          <SectionTitle>API keys</SectionTitle>
          <ApiKeysPanel />
        </section>

        <section>
          <SectionTitle>Account</SectionTitle>
          <AccountCard />
        </section>

        <section>
          <SectionTitle>Password</SectionTitle>
          <PasswordForm />
        </section>

        {me?.admin && (
          <section>
            <SectionTitle>People</SectionTitle>
            <PeoplePanel ownId={me.id} />
          </section>
        )}
      </div>
    </ContentLayout>
  )
}

function AccountCard() {
  const navigate = useNavigate()
  const url = `${window.location.origin}${BASE_PATH}/`
  const [copied, setCopied] = useState(false)

  function copy() {
    navigator.clipboard.writeText(url)
    setCopied(true)
    setTimeout(() => setCopied(false), 2000)
  }

  function logout() {
    clearAccountState()
    // A full load, not a client-side navigation: the stores in memory still
    // hold this account's chats and drafts, and would write them back.
    window.location.href = `${BASE_PATH}/login`
  }

  return (
    <Card>
      <Row label='Address' hint={url}>
        <SmallButton onClick={copy} icon={copied ? <Check size={13} /> : <Copy size={13} />}>
          {copied ? 'Copied' : 'Copy'}
        </SmallButton>
      </Row>
      <Row label='Reload the app' hint='Drops cached assets — use it after Jarvis updated itself.'>
        <SmallButton onClick={reloadApp} icon={<RefreshCw size={13} />}>Reload</SmallButton>
      </Row>
      <Row label='Setup wizard'>
        <SmallButton onClick={() => navigate('/onboarding')} icon={<Sparkles size={13} />}>Open</SmallButton>
      </Row>
      <Row label='Signed in on this device'>
        <SmallButton onClick={logout} icon={<LogOut size={13} />}>Log out</SmallButton>
      </Row>
    </Card>
  )
}

function PasswordForm() {
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const [confirm, setConfirm] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [changed, setChanged] = useState(false)

  async function change(e: React.FormEvent) {
    e.preventDefault()
    setError('')
    setChanged(false)
    if (next !== confirm) {
      setError('Passwords do not match')
      return
    }
    setSaving(true)
    try {
      await api.changePassword(current, next)
      setCurrent('')
      setNext('')
      setConfirm('')
      setChanged(true)
    } catch (err: any) {
      setError(err.message)
    } finally {
      setSaving(false)
    }
  }

  const input = 'flex-1 min-w-0 bg-transparent text-sm text-text-primary placeholder:text-text-muted focus:outline-none'
  return (
    <form onSubmit={change} className='flex flex-col gap-3'>
      <Card>
        <div className='px-4 py-3 flex'>
          <input type='password' autoComplete='current-password' placeholder='Current password' value={current} onChange={(e) => setCurrent(e.target.value)} className={input} />
        </div>
        <div className='px-4 py-3 flex'>
          <input type='password' autoComplete='new-password' placeholder='New password (min 8 characters)' value={next} onChange={(e) => setNext(e.target.value)} className={input} />
        </div>
        <div className='px-4 py-2.5 flex gap-2 items-center'>
          <input type='password' autoComplete='new-password' placeholder='Confirm new password' value={confirm} onChange={(e) => setConfirm(e.target.value)} className={input} />
          <SmallButton disabled={!current || !next || !confirm || saving}>{saving ? 'Changing…' : 'Change'}</SmallButton>
        </div>
      </Card>
      {error && <div className='text-danger text-xs'>{error}</div>}
      {changed && <div className='text-success text-xs'>Password changed.</div>}
    </form>
  )
}

const THEMES: { id: Preference; label: string }[] = [
  { id: 'system', label: 'System' },
  { id: 'light', label: 'Light' },
  { id: 'dark', label: 'Dark' },
]

function ThemeRow() {
  const { preference, setPreference } = useTheme()
  return (
    <Row label='Theme'>
      <div className='flex rounded-lg border border-border bg-bg p-0.5' role='radiogroup' aria-label='Theme'>
        {THEMES.map((t) => (
          <button
            key={t.id}
            role='radio'
            aria-checked={preference === t.id}
            onClick={() => setPreference(t.id)}
            className={`px-2.5 py-1 text-xs rounded-md transition-colors ${
              preference === t.id ? 'bg-surface text-text-primary shadow-sm font-medium' : 'text-text-muted hover:text-text-primary'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>
    </Row>
  )
}

const DETAILS: { id: ChatDetail; label: string }[] = [
  { id: 'simple', label: 'Simple' },
  { id: 'detailed', label: 'Detailed' },
]

/** Simple leaves out Jarvis's "let me check…" lines between steps; Detailed keeps every paragraph. */
function ChatDetailRow() {
  const detail = useChatDetail()
  return (
    <Row label='Chat detail' hint='Simple leaves out the "let me check…" lines between steps'>
      <div className='flex rounded-lg border border-border bg-bg p-0.5' role='radiogroup' aria-label='Chat detail'>
        {DETAILS.map((d) => (
          <button
            key={d.id}
            role='radio'
            aria-checked={detail === d.id}
            onClick={() => setChatDetail(d.id)}
            className={`px-2.5 py-1 text-xs rounded-md transition-colors ${
              detail === d.id ? 'bg-surface text-text-primary shadow-sm font-medium' : 'text-text-muted hover:text-text-primary'
            }`}
          >
            {d.label}
          </button>
        ))}
      </div>
    </Row>
  )
}

/**
 * Push permission is the browser's to grant, so the row can only ask once and
 * then report — "On", "Blocked" (reset it in the site settings), or the button.
 */
function NotificationsRow() {
  const { permission, requestPermission } = useNotifications()
  const supported = 'Notification' in window
  const [testing, setTesting] = useState(false)
  // One push to every registered device: the way to know this one hears
  // Jarvis, and the backend drops the subscriptions that no longer work.
  async function sendTest() {
    setTesting(true)
    try {
      const { delivered } = await api.testPush()
      if (delivered) window.__jarvisToast?.success(`Sent to ${delivered} device${delivered > 1 ? 's' : ''}.`)
      else window.__jarvisToast?.info('No device is subscribed yet — enable notifications on one first.')
    } catch {
      window.__jarvisToast?.error('Could not send the test notification.')
    } finally {
      setTesting(false)
    }
  }
  return (
    <Row
      label='Notifications'
      hint={
        !supported
          ? 'Not available in this browser.'
          : permission === 'denied'
            ? 'Blocked by the browser — allow them in the site settings to turn them back on.'
            : 'A push when a routine finishes or needs you, if the chat asks for it.'
      }
    >
      {!supported ? null : permission === 'granted' ? (
        <span className='inline-flex items-center gap-3'>
          <span className='inline-flex items-center gap-1.5 text-xs text-success'>
            <Bell size={13} /> On
          </span>
          <SmallButton onClick={sendTest} disabled={testing} icon={<Send size={13} />}>Send a test</SmallButton>
        </span>
      ) : permission === 'denied' ? (
        <span className='inline-flex items-center gap-1.5 text-xs text-text-muted'>
          <BellOff size={13} /> Blocked
        </span>
      ) : (
        <SmallButton onClick={requestPermission} icon={<Bell size={13} />}>Enable</SmallButton>
      )}
    </Row>
  )
}

// ── Bits ─────────────────────────────────────────────────────────────────────

export function SectionTitle({ children }: { children: React.ReactNode }) {
  return <h2 className='text-xs font-medium text-text-muted uppercase tracking-wide mb-2'>{children}</h2>
}

export function Card({ children }: { children: React.ReactNode }) {
  return <div className='rounded-2xl border border-border bg-surface divide-y divide-border'>{children}</div>
}

function Row({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className='flex items-center justify-between gap-4 px-4 py-3'>
      <div className='min-w-0'>
        <div className='text-sm text-text-primary'>{label}</div>
        {hint && <div className='text-xs text-text-muted truncate'>{hint}</div>}
      </div>
      <div className='shrink-0'>{children}</div>
    </div>
  )
}

function SmallButton({ onClick, icon, children, disabled }: { onClick?: () => void; icon?: React.ReactNode; children: React.ReactNode; disabled?: boolean }) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      className='inline-flex items-center gap-1.5 rounded-lg border border-border bg-bg px-2.5 py-1 text-xs text-text-primary hover:border-accent transition-colors disabled:opacity-50'
    >
      {icon}
      {children}
    </button>
  )
}
