/**
 * Once, at the first start with `modelAccess`: secrets.json used to hold one
 * Claude token and one Anthropic-compatible provider, either of which could come
 * from the environment instead. What was in use, wherever it came from, moves
 * into `modelAccess`; the old fields go, and nothing reads them or those
 * variables afterwards. The file as it was stays next to it, for going back to
 * a release from before.
 */
import { chmodSync, copyFileSync, existsSync, statSync } from 'fs'
import { dirname, join } from 'path'
import { kindsFor, type AccessKind } from './model-access.js'
import { GATEWAY_DEFAULT_MODEL } from './models.js'
import { readSecrets, SECRETS_PATH, str, writeSecrets, type ModelAccess } from './secrets.js'

export const BACKUP_PATH = join(dirname(SECRETS_PATH), 'secrets.before-model-access.json')

const OLD_FIELDS = [
  'claudeOauthToken', 'providerBaseUrl', 'providerAuthToken',
  'defaultProvider', 'defaultModelAnthropic', 'defaultModelGateway',
]

/** Not its subdomains: eu.openrouter.ai keeps requests in Europe, and is not what OPENROUTER_URL is. */
function isOpenRouter(url: string): boolean {
  return URL.canParse(url) && new URL(url).hostname === 'openrouter.ai'
}

export function migrateModelAccess(): void {
  const s = readSecrets()
  if (s.modelAccess === undefined) {
    if (existsSync(SECRETS_PATH)) {
      copyFileSync(SECRETS_PATH, BACKUP_PATH)
      chmodSync(BACKUP_PATH, statSync(SECRETS_PATH).mode & 0o777)
    }

    // The environment won for the token, and lost for the provider.
    const claude = process.env.CLAUDE_CODE_OAUTH_TOKEN || str(s.claudeOauthToken)
    const baseUrl = str(s.providerBaseUrl) || process.env.ANTHROPIC_BASE_URL
    const key = str(s.providerAuthToken) || process.env.ANTHROPIC_AUTH_TOKEN
    const unsupported = baseUrl && !isOpenRouter(baseUrl) ? { baseUrl, key, model: s.defaultModelGateway } : undefined

    // A `local:` id is a model that was served on this machine, which is gone.
    const model = (field: string, kind: AccessKind) => {
      const id = str(s[field])?.trim()
      return id && !id.startsWith('local:') && kindsFor(id).includes(kind) ? id : undefined
    }
    const claudeModel = model('defaultModelAnthropic', 'claude-subscription')
    const openRouterModel = unsupported ? undefined : model('defaultModelGateway', 'openrouter')
    const startOnOpenRouter = s.defaultProvider === 'gateway' && !unsupported

    for (const field of OLD_FIELDS) delete s[field]
    s.modelAccess = {
      ...(claude ? { 'claude-subscription': { key: claude } } : {}),
      ...(baseUrl && !unsupported && key ? { openrouter: { key } } : {}),
    } satisfies ModelAccess
    s.unsupportedProvider = unsupported
    // See models.ts for how these two fit together.
    s.defaultModel = startOnOpenRouter ? openRouterModel ?? GATEWAY_DEFAULT_MODEL : claudeModel
    const other = startOnOpenRouter
      ? claudeModel && { 'claude-subscription': claudeModel }
      : openRouterModel && { openrouter: openRouterModel }
    if (other) s.startModels = other
    writeSecrets(s)
  }

  if (s.unsupportedProvider) {
    console.warn('[models] The saved provider is not OpenRouter, the only one supported: its URL and key are kept in secrets.json as unsupportedProvider, and unused.')
  }
}
