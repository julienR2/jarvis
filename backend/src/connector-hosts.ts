// Where well-known services take their keys. The one list of them on this side;
// ConnectorsPage.tsx has a copy, which it suggests from.

export interface KnownService {
  /** Matched against a connector's id: `github`, `github-work`, `my-github`. */
  match: RegExp
  /** Missing for a service people host themselves: it is where its URL field says. */
  hosts?: string[]
  /** It takes its password in the body of a login request. */
  body?: boolean
}

const known = (name: string, hosts?: string[], more: Partial<KnownService> = {}): KnownService =>
  ({ match: new RegExp(`(^|-)${name}`), hosts, ...more })

const SERVICES: KnownService[] = [
  known('github', ['api.github.com', 'github.com', 'uploads.github.com']),
  known('slack', ['slack.com', 'files.slack.com']),
  known('linear', ['api.linear.app']),
  known('notion', ['api.notion.com']),
  known('elevenlabs', ['api.elevenlabs.io']),
  known('imagerouter', ['api.imagerouter.io']),
  known('fathom', ['api.fathom.ai']),
  known('brevo', ['api.brevo.com']),
  known('posthog', ['us.posthog.com', 'eu.posthog.com', 'app.posthog.com']),
  known('lunch-?money', ['dev.lunchmoney.app']),
  known('openai', ['api.openai.com']),
  known('anthropic', ['api.anthropic.com']),
  known('pocketbase', undefined, { body: true }),
  known('copyparty'),
]

/** The service a connector is for, from its id. */
export const knownService = (id: string): KnownService | undefined => SERVICES.find((s) => s.match.test(id))
