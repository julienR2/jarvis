// Single source of truth for the backend's default models.
//
// The DB stores `null` in a row's `model` column when no model was explicitly
// chosen — that null is the "use the global default" marker. resolveModel()
// turns it into a concrete id at invocation time.
//
// When a new model generation ships, LATEST is edited by hand from the host,
// usually along with a bump of the engine's Agent SDK. Nothing else in the
// backend should hardcode a model id.
import { accessFor, kindsFor, type AccessKind } from './model-access.js'
import { connectedKinds, readSecrets, str, writeSecrets } from './secrets.js'

/**
 * The newest Claude model of each class.
 *
 * A model choice names a class — `opus`, `sonnet` — never a version: nobody
 * picks Opus 4.6 on purpose, they pick Opus and mean the current one. So a
 * conversation, routine or default stores the class, and the version is only
 * decided here, when a turn starts. A new release is one line in this table and
 * every chat on that class moves with it. An id with a version in it (written
 * by the agent, or from before classes) resolves the same way.
 */
export const LATEST = {
  fable: 'claude-fable-5-2',
  opus: 'claude-opus-5-6',
  sonnet: 'claude-sonnet-5-6',
  haiku: 'claude-haiku-5-5',
} as const

export type ModelClass = keyof typeof LATEST

/** The class of a bare Anthropic id (`opus`, `claude-opus-4-6`), or null for anything else. */
export function modelClass(id?: string | null): ModelClass | null {
  if (!id) return null
  const m = /^(?:claude-)?(fable|opus|sonnet|haiku)(?:-.*)?$/i.exec(id)
  return m ? (m[1].toLowerCase() as ModelClass) : null
}

/**
 * The id a turn actually runs on: a Claude class becomes its newest model.
 * Gateway and unknown ids pass through untouched.
 */
export function concreteModel(id: string): string {
  const cls = modelClass(id)
  return cls ? LATEST[cls] : id
}

export const DEFAULT_MODEL: string = 'opus'

// The gateway's own default, for an instance whose new conversations should
// start on a gateway model. Not an Anthropic id behind `anthropic/`: someone
// running through OpenRouter usually wants that catalogue's own economics, and
// paying Anthropic prices through a middleman by default is a poor greeting.
export const GATEWAY_DEFAULT_MODEL = 'google/gemini-3.8-flash'

// Model used by subagents (Task tool fan-outs: searches, email triage, …).
// They do scoped, disposable work, so a cheaper tier than the main loop is
// fine. Applied via the CLAUDE_CODE_SUBAGENT_MODEL env var at spawn time;
// agents whose definition pins an explicit model still win over this default.
// A concrete id: the CLI reads it from an env var, past resolveModel().
export const SUBAGENT_MODEL = LATEST.sonnet

// Model for short housekeeping conversations — setting up or changing a
// routine: a few questions and an API call, where a quick answer matters more
// than depth. Concrete, because the gateway route prefixes it.
export const FAST_MODEL = LATEST.haiku

// The same models reached through a gateway. A namespaced id routes to the
// gateway (see the engine's providerEnv), so these are what the defaults have
// to become on an instance that has no Claude subscription — otherwise the
// default resolves to a bare id, is sent to Anthropic directly, and fails
// against an OAuth token that was never configured.
const GATEWAY_PREFIX = 'anthropic/'

/** What each kind starts on when the person hasn't chosen. */
function builtinDefault(kind: AccessKind): string {
  return kind === 'openrouter' ? GATEWAY_DEFAULT_MODEL : DEFAULT_MODEL
}

/**
 * Kinds that serve the same ids (the two Claude ones) share one starting model,
 * remembered under the first of them.
 */
function slot(kind: AccessKind): AccessKind {
  return kindsFor(builtinDefault(kind))[0]
}

/*
 * What new conversations start on is one id in secrets.json, `defaultModel`,
 * and its shape says which access that is. Absent, it is Claude's builtin one.
 *
 * Settings also shows, for each connected kind, the model it starts on, and
 * making a kind the default brings its model back. `startModels` remembers that
 * for the kinds that are not the default; the default's is `defaultModel`.
 */
function defaults(): { defaultModel?: string; startModels: Partial<Record<AccessKind, string>> } {
  const { defaultModel, startModels } = readSecrets()
  return { defaultModel: str(defaultModel), startModels: { ...(startModels as object) } }
}

function saveDefaults({ defaultModel, startModels }: ReturnType<typeof defaults>): void {
  // JSON leaves an undefined value out.
  writeSecrets({ ...readSecrets(), defaultModel, startModels: Object.keys(startModels).length ? startModels : undefined })
}

/** Set the model a kind starts new conversations on; null goes back to the builtin one. */
export function setStartModel(kind: AccessKind, model: string | null): void {
  const d = defaults()
  if (!kindsFor(d.defaultModel).includes(kind)) {
    if (model) d.startModels[slot(kind)] = model
    else delete d.startModels[slot(kind)]
  } else {
    d.defaultModel = model ?? builtinDefault(kind)
  }
  saveDefaults(d)
}

/** Start new conversations on the models this kind serves. */
export function makeDefault(kind: AccessKind): void {
  const d = defaults()
  const current = kindsFor(d.defaultModel)
  if (current.includes(kind)) return
  if (d.defaultModel) d.startModels[current[0]] = d.defaultModel
  d.defaultModel = d.startModels[slot(kind)] ?? builtinDefault(kind)
  delete d.startModels[slot(kind)]
  saveDefaults(d)
}

/**
 * Which access new conversations belong to.
 *
 * With one connected there is nothing to decide. With several it is the
 * person's call, and until they make it Claude wins: a subscription is already
 * paid for, so spending OpenRouter credit by default would be a surprise on the
 * bill rather than a preference. Which Claude access, model-access.ts says.
 */
export function defaultKind(): AccessKind {
  const connected = connectedKinds()
  return accessFor(defaults().defaultModel, connected) ?? accessFor(null, connected) ?? connected[0] ?? 'claude-subscription'
}

/** The model one kind starts new conversations on. */
export function startModel(kind: AccessKind): string {
  const { defaultModel, startModels } = defaults()
  const stored = kindsFor(defaultModel).includes(kind) ? defaultModel : startModels[slot(kind)]
  if (!stored) return builtinDefault(kind)
  // A Claude default saved with a version in it reads as its class, so the
  // picker shows it as the class the rest of the instance follows.
  return modelClass(stored) ?? stored
}

/** The default for this instance, given what is connected and the person's choice. */
export function defaultModel(): string {
  return startModel(defaultKind())
}

/**
 * The subagent model for a turn, matching the route that turn is taking.
 *
 * It follows the conversation's model, not the instance's configuration: with
 * both providers set up, a conversation on a gateway model would otherwise
 * spawn subagents on a bare Anthropic id, which the gateway has no reason to
 * recognise — the fan-out fails while the main loop looks fine.
 */
export function defaultSubagentModel(model?: string | null): string {
  if (model) return kindsFor(model).includes('openrouter') ? GATEWAY_PREFIX + SUBAGENT_MODEL : SUBAGENT_MODEL
  // No model on the row means the instance default, so follow the same choice
  // it would make — otherwise a gateway-by-default instance fans out onto bare
  // Anthropic ids the gateway has no reason to recognise.
  return defaultKind() === 'openrouter' ? GATEWAY_PREFIX + SUBAGENT_MODEL : SUBAGENT_MODEL
}

/** The fast model, on the provider the instance defaults to (see defaultSubagentModel). */
export function fastModel(): string {
  return defaultKind() === 'openrouter' ? GATEWAY_PREFIX + FAST_MODEL : FAST_MODEL
}

/** Said wherever a model no connected access serves is sent to, or chosen. */
export function cannotRun(model: string): string {
  return `Nothing connected can run ${model}. Pick another model, or connect one in Settings → Capabilities → Models.`
}

/**
 * Why a chosen model must not be saved, or null when it may be.
 *
 * `current` is what the row already holds: keeping it is fine, so a routine
 * whose access was removed can still be renamed or paused. With nothing
 * connected at all there is no better choice to ask for, and every run already
 * says so.
 */
export function modelRefusal(model: string | null | undefined, current?: string | null): string | null {
  const connected = connectedKinds()
  if (!model || model === current || !connected.length || accessFor(model, connected)) return null
  return cannotRun(model)
}

/** Resolve a stored/optional model id, falling back to the instance default. */
export function resolveModel(model?: string | null): string {
  return concreteModel(model ?? defaultModel())
}
