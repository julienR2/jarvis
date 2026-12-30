import { useEffect, useState } from 'react'
import { api, type ConnectorInfo, type PendingQuestion } from '../api'
import { Settled } from './HostsRequest'

type Field = NonNullable<ConnectorInfo['secretRequest']>['fields'][number]

/** What becomes of the value, which the addresses Jarvis may have written decide. */
function destination({ readable, hosts }: Field): string {
  const to = hosts.join(', ')
  if (readable) return `Jarvis will be able to read this one${to && `. It is meant for ${to}`}.`
  return to ? `Jarvis won't see it. Sent only to ${to}.` : "Jarvis won't see it. Sent nowhere until you say where."
}

/**
 * Secrets of a connector Jarvis waits for (request_secrets), typed here. They go
 * straight to the connector; Jarvis's turn is only told to go on.
 */
export default function SecretsAnswer({ question, onDecide }: {
  question: PendingQuestion
  onDecide: (behavior: 'allow' | 'deny', message?: string) => Promise<void>
}) {
  const id = question.input.connector
  const [connector, setConnector] = useState<ConnectorInfo | null>()
  const [values, setValues] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)
  const load = () => api.getConnectors().then(
    (all) => setConnector(all.find((c) => c.id === id) ?? null),
    (err: Error) => window.__jarvisToast?.error(err.message),
  )
  useEffect(() => { load() }, [id, question.request_id])

  if (connector === undefined) return null
  const request = connector?.secretRequest
  if (!connector || !request) {
    return <Settled onContinue={() => onDecide('deny', 'Already settled, or the connector changed: read it again.')} />
  }

  async function save() {
    setBusy(true)
    try {
      await api.fillSecrets(connector!.id, request!.id, values)
      setValues({})
      await onDecide('allow')
    } catch (err) {
      window.__jarvisToast?.error((err as Error).message)
    } finally {
      setBusy(false)
      load() // still here: the request may have changed
    }
  }

  return (
    <form data-testid='secrets-request' autoComplete='off' onSubmit={(e) => { e.preventDefault(); save() }}>
      <p className='text-[13px] leading-snug text-text-primary'>
        For {connector.name}. What you type here is saved in the connector, not in the chat.
      </p>
      {request.reason && (
        <p className='mt-1 text-xs text-text-muted break-words'>Jarvis says: “{request.reason}”</p>
      )}
      {request.fields.map((f) => (
        <label key={f.key} className='mt-2 block text-[13px] font-medium text-text-primary'>
          {f.label}
          <input
            type='password'
            autoComplete='new-password'
            value={values[f.key] ?? ''}
            onChange={(e) => setValues({ ...values, [f.key]: e.target.value })}
            className='mt-1 block w-full rounded-lg border border-border bg-bg px-2.5 py-1.5 text-[13px] font-normal text-text-primary outline-none focus:border-accent'
          />
          <span className='mt-1 block break-words text-xs font-normal text-text-muted'>{destination(f)}</span>
        </label>
      ))}
      <div className='mt-2 flex items-center gap-1.5'>
        <button
          type='submit'
          disabled={busy || !request.fields.every((f) => values[f.key]?.trim())}
          className='rounded-lg bg-accent px-3 py-1.5 text-[13px] font-medium text-white transition-colors hover:bg-accent-hover disabled:opacity-40'
        >
          Save
        </button>
        <button
          type='button'
          disabled={busy}
          onClick={() => onDecide('deny')}
          className='rounded-lg border border-border px-3 py-1.5 text-[13px] text-text-secondary transition-colors hover:text-text-primary disabled:opacity-40'
        >
          Not now
        </button>
      </div>
    </form>
  )
}
