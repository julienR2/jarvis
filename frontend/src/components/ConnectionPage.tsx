import { useEffect, useState } from 'react'
import Select from './Select'
import { Check, Loader2, ChevronDown, KeyRound, Trash2, ExternalLink, Eye, EyeOff } from 'lucide-react'
import { api } from '../api'
import type { ConnectionMode, ConnectionStatus, ProviderStatus } from '../api'
import { loadModelCatalogue, useModelCatalogue, modelName } from './ModelSelector'
import GatewayModelPicker from './GatewayModelPicker'

interface Access {
  mode: ConnectionMode
  title: string
  subtitle: string
  placeholder: string
  /** Where to get the value, in one line. */
  hint: React.ReactNode
  link: { label: string; url: string }
  check: string
}

const REAL_TEST = 'Jarvis runs a real test message before saving, so a bad key is caught here rather than failing every conversation later.'

/** What a person can connect, in the order it is offered. */
const ACCESSES: Access[] = [
  {
    mode: 'anthropic',
    title: 'Claude subscription',
    subtitle: 'Uses the Claude plan you already pay for',
    placeholder: 'sk-ant-oat01-…',
    hint: <>Run <code className='bg-bg px-1 rounded text-text-primary'>claude setup-token</code> in a terminal, sign in, and paste the token it prints.</>,
    link: { label: 'Install Claude Code', url: 'https://docs.anthropic.com/en/docs/claude-code/overview' },
    check: REAL_TEST,
  },
  {
    mode: 'anthropicKey',
    title: 'Claude API key',
    subtitle: 'Claude models, billed per use',
    placeholder: 'sk-ant-api03-…',
    hint: 'Use a Claude API key (starts with sk-ant-api).',
    link: { label: 'Claude API keys', url: 'https://platform.claude.com/settings/keys' },
    check: 'Jarvis checks the key with Anthropic before saving, so a bad key is caught here rather than failing every conversation later.',
  },
  {
    mode: 'gateway',
    title: 'OpenRouter',
    subtitle: 'Other providers’ models, through one key',
    placeholder: 'sk-or-…',
    hint: 'Use an OpenRouter key (starts with sk-or-).',
    link: { label: 'OpenRouter keys', url: 'https://openrouter.ai/keys' },
    check: REAL_TEST,
  },
]

/** What is connected, as the server last said, and a way to ask again. */
export function useConnection() {
  const [status, setStatus] = useState<ConnectionStatus | null>(null)
  const [error, setError] = useState('')

  async function reload() {
    try {
      setStatus(await api.getConnection())
      setError('')
    } catch (err: any) {
      setError(err.message || 'Could not load what is connected.')
    }
  }

  useEffect(() => { reload() }, [])

  return { status, error, reload, connected: ACCESSES.some(({ mode }) => status?.[mode].configured) }
}

/**
 * One card per access, to connect, replace or remove it: in Settings, and in
 * the first-run flow. `settings` adds what only matters there: the starting
 * model of each, and forms already open.
 */
export function AccessCards({ connection: { status, error, reload }, settings = false }: {
  connection: ReturnType<typeof useConnection>
  settings?: boolean
}) {
  if (!status) {
    return error ? (
      <p className='text-danger text-sm'>
        {error} <button type='button' onClick={reload} className='underline'>Try again</button>
      </p>
    ) : (
      <div className='flex justify-center py-6 text-text-muted'>
        <Loader2 size={18} className='animate-spin' />
      </div>
    )
  }

  const { anthropic, anthropicKey, gateway, defaultProvider } = status
  // Only a real choice when both are set up; with one it is simply where
  // everything goes, and a control that can't be changed is noise.
  const canChooseDefault = (anthropic.configured || anthropicKey.configured) && gateway.configured

  return (
    <div className='flex flex-col gap-3'>
      {ACCESSES.map((access) => (
        <AccessCard key={access.mode} access={access} status={status[access.mode]} settings={settings} onChanged={reload}>
          {settings && status[access.mode].inUse && (
            <ProviderDefaults
              mode={access.mode}
              isDefault={defaultProvider === (access.mode === 'gateway' ? 'gateway' : 'anthropic')}
              canChooseDefault={canChooseDefault}
              defaultModel={status[access.mode].defaultModel}
              onChanged={reload}
            />
          )}
        </AccessCard>
      ))}
    </div>
  )
}

/**
 * Where Jarvis sends its thinking.
 *
 * Independent accesses rather than a mode: with several configured, the model
 * picker offers Claude's models and the gateway's together, and whichever model
 * a conversation is on decides where its turn goes. So each is its own card,
 * and a configured one collapses to a summary — it is settled, and settled
 * things shouldn't occupy a screen.
 */
export function ProviderConnections() {
  const connection = useConnection()
  return (
    <div className='flex flex-col gap-3'>
      <p className='text-sm text-text-muted'>
        Where Jarvis sends its thinking. Set up one or more — with both Claude
        and OpenRouter, new conversations start on whichever you mark as default,
        and you can still change model per conversation. Changes apply to your next message — no
        restart, no redeploy.
      </p>
      <AccessCards connection={connection} settings />
    </div>
  )
}

function AccessCard({ access, status, settings, onChanged, children }: {
  access: Access
  status: ProviderStatus
  settings: boolean
  onChanged: () => Promise<void>
  children?: React.ReactNode
}) {
  const { mode, title, subtitle, placeholder, hint, link, check } = access
  // Configured providers start collapsed: the common case is checking that it
  // is still set, not changing it.
  const [open, setOpen] = useState(settings && !status.configured)
  const [credential, setCredential] = useState('')
  const [reveal, setReveal] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [saved, setSaved] = useState('')

  async function save(e: React.FormEvent) {
    e.preventDefault()
    setSaving(true)
    setError('')
    setSaved('')
    try {
      const res = await api.setConnection({ mode, credential })
      setCredential('')
      setSaved(
        res.busy?.length
          ? `Verified and saved. ${res.busy.length} conversation(s) mid-reply will switch once their turn ends.`
          : 'Verified and saved.',
      )
      await onChanged()
      // The provider decides which models exist, so the picker is stale now.
      await loadModelCatalogue(() => api.getModels())
      setOpen(false)
    } catch (err: any) {
      setError(err.message)
    } finally {
      setSaving(false)
    }
  }

  async function forget() {
    if (!confirm(`Remove the ${title} credentials?`)) return
    setSaving(true)
    setSaved('')
    try {
      await api.clearConnection(mode)
      await onChanged()
      await loadModelCatalogue(() => api.getModels())
      setOpen(true)
    } catch (err: any) {
      setError(err.message)
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className='rounded-2xl border border-border bg-surface overflow-hidden' data-testid={`access-${mode}`}>
      <button
        type='button'
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        className='w-full flex items-center gap-3 px-4 py-3 text-left hover:bg-surface2 transition-colors'
      >
        <span className={`shrink-0 ${status.configured ? 'text-green-600 dark:text-green-500' : 'text-text-muted'}`}>
          {status.configured ? <Check size={16} /> : <KeyRound size={16} />}
        </span>
        <span className='flex-1 min-w-0'>
          <span className='block text-sm font-medium text-text-primary'>{title}</span>
          <span className='block text-xs text-text-muted truncate'>
            {status.configured ? <>Connected · <span className='font-mono'>{status.credentialHint}</span></> : subtitle}
          </span>
        </span>
        <ChevronDown
          size={15}
          className={`shrink-0 text-text-muted transition-transform ${open ? 'rotate-180' : ''}`}
        />
      </button>

      {/* Outside the form, which closes once saved. */}
      {saved && <p className='px-4 pb-3 text-green-600 dark:text-green-500 text-sm'>{saved}</p>}

      {status.configured && !status.inUse && (
        <p className='px-4 py-2.5 border-t border-border text-xs text-text-muted'>
          Not used while your Claude subscription is connected.
        </p>
      )}

      {children}

      {open && (
        <form onSubmit={save} className='px-4 pb-4 pt-3 flex flex-col gap-3 border-t border-border'>
          <p className='text-xs text-text-muted'>
            {hint}{' '}
            <a
              href={link.url}
              target='_blank'
              rel='noreferrer'
              className='text-accent hover:underline inline-flex items-center gap-0.5'
            >
              {link.label} <ExternalLink size={11} />
            </a>
          </p>

          <div className='relative'>
            <input
              type={reveal ? 'text' : 'password'}
              value={credential}
              onChange={(e) => setCredential(e.target.value)}
              placeholder={placeholder}
              aria-label={title}
              autoComplete='off'
              className='w-full bg-bg border border-border rounded-xl px-3 py-2 pr-10 text-sm font-mono text-text-primary outline-none focus:border-accent'
            />
            <button
              type='button'
              onClick={() => setReveal(!reveal)}
              className='absolute right-2 top-1/2 -translate-y-1/2 text-text-muted hover:text-text-primary p-1'
              aria-label={reveal ? 'Hide' : 'Show'}
            >
              {reveal ? <EyeOff size={14} /> : <Eye size={14} />}
            </button>
          </div>

          {error && <p className='text-danger text-sm break-words' role='alert'>{error}</p>}

          <button
            type='submit'
            disabled={saving || !credential.trim()}
            className='bg-accent text-white rounded-xl py-2.5 text-sm font-medium hover:bg-accent-hover disabled:opacity-50 transition-colors'
          >
            {saving ? 'Verifying…' : 'Verify and save'}
          </button>

          {settings && <p className='text-xs text-text-muted'>{check}</p>}

          {status.configured && (
            <button
              type='button'
              onClick={forget}
              disabled={saving}
              className='self-start text-xs text-danger hover:underline inline-flex items-center gap-1'
            >
              <Trash2 size={12} /> Remove these credentials
            </button>
          )}
        </form>
      )}
    </div>
  )
}

function Chip({
  active, onClick, children,
}: {
  active: boolean
  onClick: () => void
  children: React.ReactNode
}) {
  return (
    <button
      onClick={onClick}
      className={`px-3 py-1 rounded-lg text-xs border transition-colors ${
        active ? 'border-accent text-accent bg-accent/10' : 'border-border text-text-muted hover:text-text-primary'
      }`}
    >
      {children}
    </button>
  )
}


/**
 * Where new conversations start: which provider, and on which model.
 *
 * Deliberately outside the card's disclosure. A credential is set once and
 * checked rarely, which is why a configured card collapses — but the default
 * is the thing you come back to change, and burying it behind the same toggle
 * as the token would hide the setting behind the one you don't need.
 *
 * Both write through to the server immediately: there is no Save here, because
 * a preference with a save button invites the half-applied state where the
 * radio says one thing and new conversations do another.
 */
function ProviderDefaults({
  mode, isDefault, canChooseDefault, defaultModel, onChanged,
}: {
  mode: ConnectionMode
  isDefault: boolean
  canChooseDefault: boolean
  defaultModel: string
  onChanged: () => Promise<void>
}) {
  const { anthropic, gateway } = useModelCatalogue()
  const [picking, setPicking] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  // Only models that can actually run the agent. An image model as the default
  // would turn every new conversation into an image generator.
  const choices = (mode === 'gateway' ? gateway : anthropic).filter(
    (m) => (m.kind ?? 'text') === 'text',
  )

  async function save(patch: Parameters<typeof api.setConnectionDefaults>[0]) {
    setSaving(true)
    setError('')
    try {
      await api.setConnectionDefaults(patch)
      await onChanged()
      // The instance default moved, so the picker's idea of it is stale.
      await loadModelCatalogue(() => api.getModels())
    } catch (err: any) {
      setError(err.message)
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className='px-4 py-2.5 border-t border-border flex flex-wrap items-center gap-x-4 gap-y-2'>
      {canChooseDefault ? (
        <label className='flex items-center gap-2 text-xs cursor-pointer select-none'>
          <input
            type='radio'
            name='default-provider'
            checked={isDefault}
            disabled={saving}
            onChange={() => save({ provider: mode === 'gateway' ? 'gateway' : 'anthropic' })}
            className='accent-accent'
          />
          <span className={isDefault ? 'text-text-primary font-medium' : 'text-text-muted'}>
            Default for new chats
          </span>
        </label>
      ) : (
        <span className='text-xs text-text-muted'>Default for new chats</span>
      )}

      <div className='flex items-center gap-2 text-xs ml-auto min-w-0'>
        <span className='text-text-muted shrink-0'>Starts on</span>
        {mode === 'gateway' ? (
          <button
            onClick={() => setPicking(true)}
            disabled={saving}
            className='max-w-[220px] truncate rounded-lg border border-border bg-bg px-2 py-1 text-text-primary hover:border-accent disabled:opacity-60 transition-colors'
          >
            {modelName(defaultModel)}
          </button>
        ) : (
          <Select
            aria-label='Default model'
            value={defaultModel}
            disabled={saving}
            onChange={(id: string) => save({ anthropicModel: id })}
            className='max-w-[220px]'
            // The stored default may not be in the list (a model that has since
            // been retired) — keep it selectable rather than silently showing a
            // different one as current.
            options={[
              ...(choices.some((m) => m.id === defaultModel) ? [] : [{ value: defaultModel, label: modelName(defaultModel) }]),
              ...choices.map((m) => ({ value: m.id, label: m.version ? `${m.name} (${m.version})` : m.name })),
            ]}
          />
        )}
        {saving && <Loader2 size={13} className='animate-spin text-text-muted' />}
      </div>

      {error && <p className='w-full text-danger text-xs'>{error}</p>}

      {picking && (
        <GatewayModelPicker
          models={choices}
          selected={defaultModel}
          onSelect={(id) => {
            setPicking(false)
            save({ gatewayModel: id })
          }}
          onClose={() => setPicking(false)}
        />
      )}
    </div>
  )
}
