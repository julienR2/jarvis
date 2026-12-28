import type { FastifyInstance } from 'fastify'
import { defaultModel } from '../models.js'
import { ANTHROPIC_MODELS, gatewayModels } from '../catalogue.js'
import type { ModelOption } from '../catalogue.js'
import { accessFor, OPENROUTER_URL } from '../model-access.js'
import { connectedKinds, modelAccess } from '../secrets.js'

export async function modelRoutes(app: FastifyInstance) {
  app.get('/api/models', { onRequest: [app.authenticate] }, async () => {
    const access = modelAccess()

    // Both catalogues when both are configured. They are distinguishable by id
    // shape (model-access.ts), which is the same rule the engine uses to decide
    // where to send a turn, so what the picker offers and what actually runs
    // can't disagree.
    const anthropic = accessFor(null, connectedKinds()) ? ANTHROPIC_MODELS : []
    let gateway: ModelOption[] = []
    let error: string | undefined

    if (access.openrouter) {
      try {
        gateway = await gatewayModels(access.openrouter.key)
      } catch (err: any) {
        error = `Couldn't list models from the gateway: ${err?.message ?? err}`
      }
    }

    return {
      // Kept for callers that just want to know what is available at all.
      provider: gateway.length && anthropic.length
        ? 'both'
        : gateway.length
          ? 'gateway'
          : 'anthropic',
      anthropic,
      gateway,
      gatewayBaseUrl: access.openrouter ? OPENROUTER_URL : '',
      // Flat list of everything selectable, for lookups by id.
      models: [...anthropic, ...gateway],
      // Follows the configured providers, so a gateway-only instance
      // defaults to the gateway's route rather than a bare id it can't reach.
      default: defaultModel(),
      allowCustom: !!access.openrouter,
      // The accesses there are: with model-access.ts, what says whether a chat's
      // model can still run, and what is left to connect.
      connected: connectedKinds(),
      error,
    }
  })
}
