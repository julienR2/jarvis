import { useEffect, useState } from 'react'
import { api, type ConnectorInfo, type PendingQuestion } from '../api'

type Answer = 'approve' | 'refuse'

/**
 * Hosts Jarvis proposes for a connector's secrets, to approve or refuse. Shown in
 * full, as the backend stores them, and sent back with the answer: it refuses one
 * that is about anything else. In Settings, and in the chat (HostsAnswer).
 */
export default function HostsRequest({ connector, onAnswered, onChanged }: {
  connector: ConnectorInfo
  onAnswered: (answer: Answer) => void
  /** The answer did not go through: load the connector again. */
  onChanged: () => void
}) {
  const [busy, setBusy] = useState(false)
  const proposal = connector.swap?.proposal
  if (!proposal) return null

  async function answer(value: Answer) {
    setBusy(true)
    try {
      await api.answerHosts(connector.id, proposal!.hosts, value)
      onAnswered(value)
    } catch (err) {
      window.__jarvisToast?.error((err as Error).message)
      onChanged()
    } finally {
      setBusy(false)
    }
  }

  return (
    <div data-testid='hosts-request'>
      <p className='text-[13px] leading-snug text-text-primary'>
        {connector.swap!.hosts.length ? 'Also send' : 'Send'} the key of {connector.name} {connector.swap!.hosts.length ? 'to' : 'only to'}{' '}
        {proposal.hosts.map((h, i) => (
          <span key={h}>{i > 0 && ', '}<code className='break-all font-mono font-medium'>{h}</code></span>
        ))}
        ?
      </p>
      {proposal.reason && (
        <p className='mt-1 text-xs text-text-muted break-words'>Jarvis says: “{proposal.reason}”</p>
      )}
      <div className='mt-2 flex items-center gap-1.5'>
        <button
          type='button'
          disabled={busy}
          onClick={() => answer('approve')}
          className='rounded-lg bg-accent px-3 py-1.5 text-[13px] font-medium text-white transition-colors hover:bg-accent-hover disabled:opacity-40'
        >
          Approve
        </button>
        <button
          type='button'
          disabled={busy}
          onClick={() => answer('refuse')}
          className='rounded-lg border border-border px-3 py-1.5 text-[13px] text-text-secondary transition-colors hover:text-text-primary disabled:opacity-40'
        >
          Refuse
        </button>
      </div>
    </div>
  )
}

/** The same where Jarvis waits for it (propose_hosts): answered, its turn goes on. */
export function HostsAnswer({ question, onDecide }: {
  question: PendingQuestion
  onDecide: (behavior: 'allow' | 'deny', message?: string) => void
}) {
  const id = question.input.connector
  const [connector, setConnector] = useState<ConnectorInfo | null>()
  const load = () => api.getConnectors().then(
    (all) => setConnector(all.find((c) => c.id === id) ?? null),
    (err: Error) => window.__jarvisToast?.error(err.message),
  )
  useEffect(() => { load() }, [id])

  if (connector === undefined) return null
  if (connector?.swap?.proposal) {
    return <HostsRequest connector={connector} onAnswered={(a) => onDecide(a === 'approve' ? 'allow' : 'deny')} onChanged={load} />
  }
  return <Settled onContinue={() => onDecide('deny', 'Already settled in Settings → Connectors.')} />
}

/** What Jarvis waits for no longer stands: let it go on. */
export function Settled({ onContinue }: { onContinue: () => void }) {
  return (
    <div className='flex flex-wrap items-center gap-2 text-[13px] text-text-primary'>
      This request was already answered, or the connector changed.
      <button
        type='button'
        onClick={onContinue}
        className='rounded-lg border border-border px-3 py-1.5 text-text-secondary transition-colors hover:text-text-primary'
      >
        Continue
      </button>
    </div>
  )
}
