import { useState, useRef, useSyncExternalStore } from 'react'
import { Link } from 'react-router-dom'
import { AlertTriangle, ChevronDown, Check, Brain } from 'lucide-react'
import GatewayModelPicker from './GatewayModelPicker'
import Popover from './Popover'
import { accessFor, kindsFor, type AccessKind } from '../lib/modelAccess'
import type { Effort } from '../api'

export interface ModelOption {
  id: string
  name: string
  /** The version a Claude class runs on right now (`5.5`); the id is the class. */
  version?: string
  desc: string
  /** Whether the model supports the effort parameter. Haiku before 5 does not. */
  effort?: boolean
  /** Output modalities (text, image, audio) — gateway catalogues only. */
  outputs?: string[]
  /** Input modalities accepted (text, file, image, video, audio). */
  inputs?: string[]
  /** What it produces: 'text' runs the agent, otherwise it generates media. */
  kind?: 'text' | 'image' | 'video' | 'audio'
}

/**
 * Fallback catalogue.
 *
 * The real list comes from GET /api/models, which reflects the active provider —
 * a gateway serves a different set entirely. This is what the picker shows
 * before that resolves, and if it fails.
 */
export const MODELS: ModelOption[] = [
  { id: 'fable', name: 'Fable', desc: 'Most capable, for long-running agents' },
  { id: 'opus', name: 'Opus', desc: 'Most capable — long-running agentic coding & knowledge work' },
  { id: 'sonnet', name: 'Sonnet', desc: 'Best mix of speed and intelligence' },
  { id: 'haiku', name: 'Haiku', desc: 'Fastest, for high-volume quick tasks' },
]

/**
 * The Claude class of a bare id: `opus`, and `claude-opus-4-6` too.
 *
 * A choice names a class and the backend runs its newest version
 * (backend/src/models.ts → LATEST). A row saved with a version in it — by the
 * agent, or from before — is the same choice, so the picker matches by class.
 */
export function modelClass(id?: string | null): string | null {
  const m = id ? /^(?:claude-)?(fable|opus|sonnet|haiku)(?:-.*)?$/i.exec(id) : null
  return m ? m[1].toLowerCase() : null
}

/** Whether two ids are the same choice in the picker. */
export function sameModel(a?: string | null, b?: string | null): boolean {
  if (!a || !b) return false
  const ca = modelClass(a)
  return ca ? ca === modelClass(b) : a === b
}

// Fetched from the server, then read synchronously by the pickers (which live
// in menus that can't easily be async).
//
// Reactive, because the catalogue changes during a session: switching provider
// swaps an Anthropic shortlist for a gateway's hundreds, and a picker still
// showing the old list would be wrong in a way the user can see.
/** Fallback default; the server's answer replaces it once loaded. */
export const DEFAULT_MODEL = 'opus'

let liveModels: ModelOption[] = MODELS
let liveAllowCustom = false
let liveAnthropic: ModelOption[] = MODELS
let liveGateway: ModelOption[] = []
let liveDefault: string = DEFAULT_MODEL
let snapshot: Catalogue = {
  models: MODELS,
  default: DEFAULT_MODEL,
  anthropic: MODELS,
  gateway: [],
  allowCustom: false,
  connected: null,
}
const listeners = new Set<() => void>()

export interface Catalogue {
  /** Everything selectable, for lookups by id. */
  models: ModelOption[]
  /**
   * What a conversation with no explicit model runs on.
   *
   * Server-decided, because it depends on which providers are configured: with
   * only a gateway it is the gateway's route to the same model, since a bare id
   * would be sent to Anthropic directly and fail.
   */
  default: string
  /** Anthropic's own models — empty when no OAuth token is configured. */
  anthropic: ModelOption[]
  /** The gateway's catalogue — empty when no gateway is configured. */
  gateway: ModelOption[]
  allowCustom: boolean
  /** The model accesses there are. Null until the server has said. */
  connected: AccessKind[] | null
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

export function getModels(): ModelOption[] { return liveModels }
/**
 * The instance's default model, as the server resolves it.
 *
 * Read this, never `DEFAULT_MODEL`, wherever "no model chosen" has to become a
 * concrete id. The constant is a pre-load fallback compiled in at build time;
 * the real default depends on which providers are configured and which one the
 * owner marked default, so a hardcoded `claude-opus-5` both misreports the
 * model a new chat will run on and, in the cron and webhook forms, pins it.
 */
export function getDefaultModel(): string { return liveDefault }
export function allowsCustomModel(): boolean { return liveAllowCustom }

/** Whether a model id is OpenRouter's to serve, by the rule the engine routes with. */
export function isGatewayModel(id?: string | null): boolean {
  return kindsFor(id).includes('openrouter')
}

/** Reactive read for components — re-renders when the catalogue changes. */
export function useModelCatalogue(): Catalogue {
  return useSyncExternalStore(subscribe, () => snapshot)
}

/**
 * Load the catalogue for the active provider.
 *
 * Called at app start and again whenever the connection changes. Failures
 * leave whatever is loaded in place — a stale list beats an empty picker.
 */
export async function loadModelCatalogue(
  fetcher: () => Promise<{
    models: ModelOption[]
    default?: string
    anthropic?: ModelOption[]
    gateway?: ModelOption[]
    allowCustom?: boolean
    connected: AccessKind[]
  }>,
): Promise<void> {
  try {
    const cat = await fetcher()
    if (cat.models?.length) liveModels = cat.models
    liveAnthropic = cat.anthropic ?? cat.models ?? MODELS
    liveGateway = cat.gateway ?? []
    liveAllowCustom = !!cat.allowCustom
    liveDefault = cat.default || DEFAULT_MODEL
    snapshot = {
      models: liveModels,
      default: liveDefault,
      anthropic: liveAnthropic,
      gateway: liveGateway,
      allowCustom: liveAllowCustom,
      connected: cat.connected,
    }
    listeners.forEach((fn) => fn())
  } catch {
    // keep whatever is loaded
  }
}


/**
 * The visible slice of a model list, with search.
 *
 * A gateway catalogue runs to hundreds of models, so the list is capped and
 * searchable rather than scrolled. The cap applies to search results too: if
 * what you typed isn't in the first few, the query is the thing to fix.
 *
 * Search appears only when there is enough to search — with four Anthropic
 * models a search box is noise.
 */
/**
 * What a model produces, for the picker chip.
 *
 * The catalogue holds two kinds: text models, which run the agent, and media
 * models, whose messages are prompts for a picture or a clip. That difference
 * changes what a conversation does, so it is what the chip says. Text models
 * get no chip — they are the unremarkable case, and a label on everything is a
 * label on nothing.
 */
export function modalityLabel(m: ModelOption): string | null {
  return m.kind && m.kind !== 'text' ? m.kind : null
}

/** Effort is a switch: off = the model's own default (no flag), on = --effort high. */
export const DEFAULT_EFFORT: Effort = 'default'

/**
 * The "Think hard" switch, shared by the chat's ⋯ menu and the routine form.
 * Off, the CLI gets no --effort flag and the model decides; on, it thinks at
 * high effort — slower, for the tasks that deserve it.
 */
export function EffortSwitch({
  effort,
  onChange,
  disabled,
  compact,
}: {
  effort: Effort
  onChange: (e: Effort) => void
  disabled?: boolean
  compact?: boolean
}) {
  const on = effort === 'high'
  return (
    <button
      type='button'
      role='switch'
      aria-checked={on}
      disabled={disabled}
      onClick={() => onChange(on ? 'default' : 'high')}
      title={disabled ? 'This model has no effort setting' : on ? 'Thinking at high effort — slower, more thorough' : 'The model decides how much to think'}
      className={`w-full flex items-center gap-2.5 px-2 py-1.5 text-sm text-text-secondary hover:bg-surface2 transition-colors rounded-lg disabled:opacity-40 ${compact ? 'text-[13px]' : ''}`}
    >
      <Brain size={14} className={on ? 'text-accent' : ''} />
      <span className='flex-1 text-left'>Think hard</span>
      <span className={`relative h-4 w-7 shrink-0 rounded-full transition-colors ${on ? 'bg-accent' : 'bg-border'}`}>
        <span className={`absolute top-0.5 h-3 w-3 rounded-full bg-white shadow transition-all ${on ? 'left-[14px]' : 'left-0.5'}`} />
      </span>
    </button>
  )
}

/** Haiku before 5 uses classic extended thinking, not the effort parameter. */
export function modelSupportsEffort(id: string): boolean {
  return getModels().find((m) => sameModel(m.id, id))?.effort !== false && !/haiku-[0-4]([.-]|$)/i.test(id)
}

/**
 * A readable name. A class reads as itself (`Opus`); an id with a version in
 * it — what a message records it was answered by — keeps the version.
 */
export function modelName(id: string): string {
  const known = getModels().find(m => m.id === id)
  if (known) return known.name
  // OpenRouter's, no longer listed: its own name, without the vendor.
  if (isGatewayModel(id)) return id.slice(id.indexOf('/') + 1)
  const raw = id.replace(/^claude-/, '').replace(/-\d{8}.*$/, '')
  const [family, ...vParts] = raw.split('-')
  return `${family.charAt(0).toUpperCase()}${family.slice(1)} ${vParts.join('.')}`.trimEnd()
}

interface Props {
  model: string
  effort: Effort
  onModelChange: (model: string) => void
  onEffortChange: (effort: Effort) => void
  disabled?: boolean
  /** 'up' prefers above the button (chat input), 'down' below (forms); flips when there's no room. */
  direction?: 'up' | 'down'
  /** A quiet trigger for the chat input; forms keep the filled one. */
  subtle?: boolean
}

export default function ModelSelector({ model, effort, onModelChange, onEffortChange, disabled, direction = 'up', subtle }: Props) {
  const [showMenu, setShowMenu] = useState(false)
  const btnRef = useRef<HTMLButtonElement>(null)

  const { models: catalogue, anthropic, gateway, connected } = useModelCatalogue()
  const [picking, setPicking] = useState(false)
  const grouped = anthropic.length > 0 && gateway.length > 0
  const onGateway = isGatewayModel(model)
  const selectedModel: ModelOption = catalogue.find(m => sameModel(m.id, model)) || { id: model, name: modelName(model), desc: '' }
  const supportsEffort = modelSupportsEffort(model)
  // Its access was removed: said here, never swapped for another model.
  const stranded = !!connected && !accessFor(model, connected)
  const toConnect = connected
    ? [!accessFor(null, connected) && 'Claude', !connected.includes('openrouter') && 'OpenRouter'].filter(Boolean).join(' or ')
    : ''

  return (
    <div className="relative min-w-0">
      <button
        ref={btnRef}
        onClick={() => setShowMenu(v => !v)}
        disabled={disabled}
        title="Model"
        aria-invalid={stranded}
        className={subtle
          ? `flex items-center gap-1 min-w-0 max-w-[220px] whitespace-nowrap px-2 py-1.5 rounded-xl text-xs text-text-muted hover:text-text-primary hover:bg-surface2 transition-colors disabled:opacity-30 ${showMenu ? 'bg-surface2 text-text-primary' : ''}`
          : 'flex items-center gap-1.5 min-w-0 max-w-[260px] whitespace-nowrap px-2.5 py-1.5 rounded-xl text-xs font-medium text-text-secondary bg-bg hover:bg-border/60 transition-colors disabled:opacity-30'}
      >
        {stranded && <AlertTriangle size={12} className='shrink-0 text-warning' />}
        {/* Name and version on one baseline: centred, the smaller version sat high. */}
        <span className='flex min-w-0 items-baseline gap-1' title={selectedModel.version ? `${selectedModel.name} ${selectedModel.version}` : selectedModel.name}>
          <span className={`truncate ${stranded ? 'text-warning' : subtle ? '' : 'text-text-primary font-semibold'}`}>{selectedModel.name}</span>
          {selectedModel.version && <span className='shrink-0 text-[10px] text-text-muted font-normal tabular-nums'>{selectedModel.version}</span>}
        </span>
        {supportsEffort && effort === 'high' && (
          <Brain size={11} className="shrink-0 text-accent" />
        )}
        <ChevronDown size={12} className="shrink-0 text-text-muted" />
      </button>

      <Popover
        anchor={btnRef}
        open={showMenu}
        onClose={() => setShowMenu(false)}
        placement={direction === 'up' ? 'top-start' : 'bottom-end'}
        gap={8}
        className="w-64 max-w-[calc(100vw-16px)] bg-surface border border-border rounded-xl shadow-md/5"
      >
          {/* Models list */}
          <div className="p-1">
            {stranded && (
              <p className='mb-1 rounded-lg bg-warning/10 px-2 py-1.5 text-xs text-text-primary' data-testid='model-stranded'>
                Nothing connected can run {selectedModel.name}.
                {(anthropic.length > 0 || gateway.length > 0) && ' Pick another model.'}
              </p>
            )}
            {grouped && <GroupTitle>Claude</GroupTitle>}
            {anthropic.map((m) => (
              <button
                key={m.id}
                onClick={() => { onModelChange(m.id); setShowMenu(false) }}
                className={`w-full flex items-center gap-2 px-2 py-1.5 rounded-lg transition-colors text-left ${
                  sameModel(model, m.id)
                    ? 'bg-selected'
                    : 'hover:bg-surface2'
                }`}
              >
                <div className="flex-1 min-w-0">
                  <div className={`flex items-baseline gap-1.5 text-sm ${sameModel(model, m.id) ? 'text-accent' : 'text-text-primary'}`}>
                    <span>{m.name}</span>
                    {m.version && <span className='text-[11px] text-text-muted tabular-nums'>{m.version}</span>}
                  </div>
                  <div className="text-[11px] text-text-muted truncate">{m.desc}</div>
                </div>
                {sameModel(model, m.id) && <Check size={13} className="text-accent shrink-0" />}
              </button>
            ))}
            {grouped && <GroupTitle>OpenRouter</GroupTitle>}
            {gateway.length > 0 && (
              // Same rule as chat: Anthropic's few are listed, a gateway's
              // hundreds open a searchable picker, and both appear when both
              // are configured.
              <button
                onClick={() => { setShowMenu(false); setPicking(true) }}
                className={`w-full flex items-center gap-2 text-left px-2 py-1.5 rounded-lg transition-colors ${
                  onGateway ? 'bg-selected' : 'hover:bg-surface2'
                }`}
              >
                <span className='flex-1 min-w-0'>
                  <span
                    className={`block text-sm truncate ${
                      onGateway ? 'text-accent' : 'text-text-primary'
                    }`}
                    title={onGateway ? selectedModel.name : undefined}
                  >
                    {onGateway ? selectedModel.name : 'Choose a model'}
                  </span>
                  <span className='block text-[11px] text-text-muted truncate'>
                    {gateway.length} models on OpenRouter
                  </span>
                </span>
                <ChevronDown size={13} className='shrink-0 -rotate-90 text-text-muted' />
              </button>
            )}
            {connected?.includes('openrouter') && gateway.length === 0 && (
              <p className='px-2 py-1.5 text-[11px] text-text-muted'>OpenRouter's models can't be listed right now.</p>
            )}
            {toConnect && (
              <p className='px-2 py-1.5 text-[11px] text-text-muted'>
                More models:{' '}
                <Link to='/settings/customize' onClick={() => setShowMenu(false)} className='text-accent hover:underline'>connect {toConnect} in Settings</Link>
              </p>
            )}
          </div>

          {/* Effort selector */}
          <div className="border-t border-border p-1">
            <EffortSwitch effort={effort} onChange={onEffortChange} disabled={!supportsEffort} />
          </div>
      </Popover>

      {picking && (
        <GatewayModelPicker
          // The gateway's catalogue only. Passing the combined list put
          // Anthropic's models inside the gateway picker, where choosing
          // "Opus 5" silently selected the subscription route instead.
          models={gateway}
          selected={model}
          onSelect={onModelChange}
          onClose={() => setPicking(false)}
        />
      )}
    </div>
  )
}

function GroupTitle({ children }: { children: string }) {
  return <p className='px-2 pb-0.5 pt-1.5 text-[11px] uppercase tracking-wide text-text-muted'>{children}</p>
}
