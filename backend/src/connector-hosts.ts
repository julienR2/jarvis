// The one list of well-known services: where each takes its keys, and what to ask
// for when someone adds it. The form reads it too (GET /api/connectors/_services).
import type { ConnectorField } from './connectors.js'

export interface KnownService {
  /** Matched against a connector's id: `github`, `github-work`, `my-github`. */
  match: RegExp
  /**
   * The rows the form starts with. A key is made from its label ("GitHub token" →
   * GITHUB_TOKEN), and the shipped skills look for these: connector-hosts.test.ts.
   */
  fields: Array<Pick<ConnectorField, 'label' | 'type'>>
  /** Missing for a service people host themselves: it is where its URL field says. */
  hosts?: string[]
  /** It takes its password in the body of a login request. */
  body?: boolean
  /** A mailbox: its password is not sent over HTTP. */
  mail?: boolean
}

const known = (name: string, fields: KnownService['fields'], hosts?: string[], more: Partial<KnownService> = {}): KnownService =>
  ({ match: new RegExp(`(^|-)${name}`), fields, hosts, ...more })
const secret = (label: string) => ({ label, type: 'password' as const })
const text = (label: string) => ({ label, type: 'text' as const })

export const SERVICES: KnownService[] = [
  known('github', [secret('GitHub token')], ['api.github.com', 'github.com', 'uploads.github.com']),
  known('slack', [secret('Slack user token')], ['slack.com', 'files.slack.com']),
  known('linear', [secret('Linear API key')], ['api.linear.app']),
  known('notion', [secret('Notion API key')], ['api.notion.com']),
  known('elevenlabs', [secret('ElevenLabs API key')], ['api.elevenlabs.io']),
  known('imagerouter', [secret('ImageRouter API key')], ['api.imagerouter.io']),
  known('fathom', [secret('Fathom API key')], ['api.fathom.ai']),
  known('brevo', [secret('Brevo API key')], ['api.brevo.com']),
  known('posthog', [secret('PostHog API key')], ['us.posthog.com', 'eu.posthog.com', 'app.posthog.com']),
  known('lunch-?money', [secret('Lunch Money API key')], ['dev.lunchmoney.app']),
  known('openai', [secret('OpenAI API key')], ['api.openai.com']),
  known('anthropic', [secret('Anthropic API key')], ['api.anthropic.com']),
  known('gmail', [text('Gmail address'), secret('Gmail app password')], undefined, { mail: true }),
  known('pocketbase', [text('PocketBase URL'), text('PocketBase email'), secret('PocketBase password')], undefined, { body: true }),
  known('copyparty', [text('Copyparty URL'), secret('Copyparty password')]),
]

/** The service a connector is for, from its id. */
export const knownService = (id: string): KnownService | undefined => SERVICES.find((s) => s.match.test(id))
