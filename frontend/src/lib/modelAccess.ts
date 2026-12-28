// Which of a person's model accesses serves a model id. The one rule, written
// once and shared by three packages that have no build step and no mount in
// common, so it exists as identical copies:
//
//   backend/src/model-access.ts
//   engine/src/model-access.ts
//   frontend/src/lib/modelAccess.ts
//
// Edit one, copy it over the others: backend/src/model-access.test.ts fails
// when they differ.

/**
 * A way to reach models that a person can connect, at most one of each kind.
 * `openai` and `chatgpt` are reserved: nothing connects them yet.
 */
export type AccessKind = 'claude-subscription' | 'claude-api-key' | 'openrouter' | 'openai' | 'chatgpt'

/** The Anthropic-compatible root; `/v1/…` goes after it. */
export const OPENROUTER_URL = 'https://openrouter.ai/api'

/**
 * The kinds that can serve a model id, by its shape, preferred first:
 *
 *   openai:x       a ChatGPT plan, or an OpenAI key
 *   vendor/model   OpenRouter
 *   anything else  Claude, no id at all included: the subscription, which is
 *                  already paid for, before the API key, which bills per use
 */
export function kindsFor(modelId?: string | null): readonly AccessKind[] {
  if (modelId?.startsWith('openai:')) return ['chatgpt', 'openai']
  if (modelId?.includes('/')) return ['openrouter']
  return ['claude-subscription', 'claude-api-key']
}

/** The connected access that serves a model id, or null when none does. */
export function accessFor(modelId: string | null | undefined, connected: readonly AccessKind[]): AccessKind | null {
  return kindsFor(modelId).find((kind) => connected.includes(kind)) ?? null
}
