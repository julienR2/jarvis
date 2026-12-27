import { API_BASE, BASE_PATH } from './base'
import type { Recording } from './lib/dictation'

const BASE = API_BASE

/**
 * Inside the Jarvis Launcher's WebView (android/, docs/launcher.md): the page
 * is kept alive behind the phone's home screen all day. There a hidden page
 * closes its live streams — their heartbeat would wake the phone's radio every
 * few seconds — and opens them again when shown, as it already does after a
 * sleep. A browser tab or the PWA never matches, and behaves as before.
 */
export const IN_LAUNCHER = typeof navigator !== 'undefined' && /JarvisLauncher\//.test(navigator.userAgent)
const sleepsWhenHidden = () => IN_LAUNCHER && document.visibilityState !== 'visible'

// Origin that serves generated apps. Same origin by default, which keeps a
// zero-config deploy working; set VITE_APPS_ORIGIN to a different host or port
// to give apps their own origin, so an app cannot reach the SPA's page or
// storage even though it runs with allow-same-origin (it needs that for its own
// localStorage). Documented in .env.example.
// Only the default: an account behind a router has its own. Read the origin in
// effect from lib/account, never this.
export const BUILD_APPS_ORIGIN: string =
  import.meta.env.VITE_APPS_ORIGIN?.replace(/\/+$/, '') || ''

/** A failed request, with the HTTP status that failed it. */
export class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message)
  }
}

/**
 * Where to send someone signed out: the login page, carrying the address they
 * were on so signing in lands them back there. A deep link (/c/<id>) opened
 * cold with no session used to sign in to Today instead of the chat it named.
 * Only an in-app path is ever carried, and the login page checks it again —
 * see `safeNext`.
 */
export function loginPath(from: string): string {
  return from === '/' || from.startsWith('/login') ? '/login' : `/login?next=${encodeURIComponent(from)}`
}

/** The `next` a login page was given, if it is a path inside the app. */
export function safeNext(next: string | null): string {
  // `//host` and `/\host` are protocol-relative: off to another origin.
  if (!next || !next.startsWith('/') || next.startsWith('//') || next.startsWith('/\\')) return '/'
  if (next.startsWith('/login')) return '/'
  return next
}

function getToken(): string | null {
  return localStorage.getItem('token')
}

function headers(hasBody: boolean): Record<string, string> {
  const token = getToken()
  return {
    ...(hasBody ? { 'Content-Type': 'application/json' } : {}),
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  }
}

function handleUnauthorized() {
  // Compared against the mounted path, not a bare '/login': under a sub-path
  // mount the login page is at '<base>/login', and treating it as "somewhere
  // else" turned a wrong password into a silent full reload of the form.
  const onLogin = window.location.pathname === `${BASE_PATH}/login`
  const hadToken = !!localStorage.getItem('token')
  localStorage.removeItem('token')
  if (hadToken && !onLogin) {
    window.__jarvisToast?.info('Your session expired — please sign in again.')
  }
  if (!onLogin) {
    const { pathname, search, hash } = window.location
    const here = pathname.slice(BASE_PATH.length) || '/'
    window.location.href = `${BASE_PATH}${loginPath(here + search + hash)}`
  }
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: headers(body != null),
    body: body != null ? JSON.stringify(body) : undefined,
  })
  if (res.status === 401) {
    handleUnauthorized()
  }
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }))
    throw new ApiError(err.error || res.statusText, res.status)
  }
  if (res.status === 204) return undefined as T
  return res.json()
}

async function upload<T>(path: string, form: FormData): Promise<T> {
  const token = getToken()
  const res = await fetch(`${BASE}${path}`, {
    method: 'POST',
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    body: form,
  })
  if (res.status === 401) handleUnauthorized()
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }))
    throw new ApiError(err.error || res.statusText, res.status)
  }
  return res.json()
}

/** What the server answers a dictation lacking audio: the offset to resume from. */
export interface Missing { missing: number }

export function isMissing(x: unknown): x is Missing {
  return typeof x === 'object' && x !== null && 'missing' in x
}

/** A dictation request, where a 409 is an answer: the server lacks the audio from `received` on. */
async function dictationRequest<T>(method: string, path: string, body?: BodyInit, type?: string): Promise<T | Missing> {
  const token = getToken()
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { ...(type ? { 'Content-Type': type } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body,
  })
  if (res.status === 401) handleUnauthorized()
  if (res.status === 409) {
    const { received } = (await res.json()) as { received: number }
    return { missing: received }
  }
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }))
    throw new ApiError(err.error || res.statusText, res.status)
  }
  return res.json()
}

export const api = {
  // Auth
  login: (email: string, password: string) =>
    request<{ token: string }>('POST', '/auth/login', { email, password }),
  getSetupStatus: () => request<{ needsSetup: boolean; hasToken: boolean }>('GET', '/auth/setup-status'),
  setup: (email: string, password: string, setupCode: string) =>
    request<{ token: string }>('POST', '/auth/setup', { email, password, setupCode }),
  /**
   * Whether this install takes sign-ups — a router in front of per-account
   * backends answers; a single instance has no such route. Anything but a
   * clear yes is a no, and it never goes through `request`: a 401 or 404 here
   * says nothing about the session. With an invitation, also whether that one
   * still lets someone in.
   */
  getSignupStatus: async (invite?: string | null): Promise<{ open: boolean; invited: boolean }> => {
    try {
      const res = await fetch(`${BASE}/auth/signup-status${invite ? `?invite=${encodeURIComponent(invite)}` : ''}`)
      if (!res.ok) return { open: false, invited: false }
      const body = await res.json()
      return { open: body?.open === true, invited: !!invite && body?.invite === 'valid' }
    } catch {
      return { open: false, invited: false }
    }
  },
  signup: (email: string, password: string, invite?: string) =>
    request<{ token: string }>('POST', '/auth/signup', { email, password, invite }),
  setupToken: (token: string) =>
    request<{ ok: boolean }>('POST', '/auth/setup-token', { token }),
  getBrowserStatus: () => request<{ enabled: boolean }>('GET', '/browser-status'),
  // Server-fed so switching provider changes the picker without a rebuild.
  getModels: () => request<ModelCatalogue>('GET', '/models'),
  /** What the composer's `/` menu offers — one list whatever the model. */
  getCommands: () => request<{ commands: SlashCommand[] }>('GET', '/commands'),
  getConnection: () => request<ConnectionStatus>('GET', '/auth/connection'),
  setConnection: (body: { mode: 'anthropic' | 'gateway' | 'local'; baseUrl: string; credential: string; contextWindow?: number | null }) =>
    request<{ ok: boolean; busy: string[]; models?: string[]; contextWindow?: number | null }>('POST', '/auth/connection', body),
  setConnectionDefaults: (body: {
    provider?: 'anthropic' | 'gateway'
    anthropicModel?: string
    gatewayModel?: string
  }) =>
    request<{
      ok: boolean
      defaultProvider: 'anthropic' | 'gateway'
      anthropicModel: string
      gatewayModel: string
    }>('PUT', '/auth/connection/defaults', body),
  clearConnection: (provider: 'anthropic' | 'gateway' | 'local') =>
    request<{ ok: boolean }>('DELETE', `/auth/connection/${provider}`),
  // Mirrors the session into an httpOnly cookie so <img>/<a> inside chat and
  // apps can load uploads and proxied connector content, which can't send an
  // Authorization header. Best-effort: failure only costs inline media.
  syncSessionCookie: () =>
    request<{ ok: boolean }>('POST', '/auth/session-cookie').catch(() => ({ ok: false })),
  getMe: () => request<{ id: number; email: string; onboarded: boolean }>('GET', '/auth/me'),
  /**
   * The account as the router knows it; null on an install without one, which
   * answers 404. Undefined is no answer (offline, restarting): ask again.
   * Never through `request`, like getSignupStatus.
   */
  getAccountMe: async (): Promise<AccountMe | null | undefined> => {
    try {
      const res = await fetch(`${BASE}/accounts/me`, { headers: headers(false) })
      if (res.status === 404) return null
      return res.ok ? await res.json() : undefined
    } catch {
      return undefined
    }
  },
  // People (admins, behind a router)
  getAccounts: () => request<AccountsList>('GET', '/accounts'),
  // `url` is present on this response and nowhere else, like an API key.
  createInvite: (note?: string) =>
    request<{ id: string; url: string; expiresAt: number }>('POST', '/accounts/invites', { note }),
  deleteInvite: (id: string) => request<void>('DELETE', `/accounts/invites/${id}`),
  /** Removes the person's access; their data stays on the server. */
  deleteAccount: (id: string) => request<void>('DELETE', `/accounts/${id}`),
  completeOnboarding: () => request<{ ok: boolean }>('POST', '/auth/complete-onboarding'),

  // Uploads
  // `conversationId` files the upload under uploads/<id>/ so it can be cleaned
  // up with the conversation. Omitted when there is no conversation yet (share
  // intent into a not-yet-created chat) — those land flat, as before.
  uploadFile: async (file: File, conversationId?: string): Promise<Attachment> => {
    const form = new FormData()
    form.append('file', file)
    const token = getToken()
    const qs = conversationId ? `?conversationId=${encodeURIComponent(conversationId)}` : ''
    const res = await fetch(`${BASE}/uploads${qs}`, {
      method: 'POST',
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      body: form,
    })
    if (res.status === 401) handleUnauthorized()
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: res.statusText }))
      throw new Error(err.error || res.statusText)
    }
    return res.json()
  },

  // Conversations
  getConversations: () =>
    request<Conversation[]>('GET', '/conversations'),
  createConversation: (title?: string, sectionId?: string | null) =>
    request<Conversation>('POST', '/conversations', { title, section_id: sectionId ?? undefined }),
  // Messages come back as the newest page (oldest-first within the page).
  // `limit` is how many of them to load — pass the count already held to keep
  // previously paged-in history when re-syncing.
  getConversation: (id: string, limit?: number) =>
    request<ConversationWithMessages>(
      'GET',
      `/conversations/${id}${limit ? `?limit=${limit}` : ''}`,
    ),
  // The newest page of messages WITHOUT marking the conversation read — what
  // Today's cards show. Opening the chat (getConversation) is what marks it.
  getMessages: (id: string, limit?: number) =>
    request<MessagePage>('GET', `/conversations/${id}/messages${limit ? `?limit=${limit}` : ''}`),
  // Older messages, walking backwards from a message's `seq`.
  getOlderMessages: (id: string, before: number, limit?: number) =>
    request<MessagePage>(
      'GET',
      `/conversations/${id}/messages?before=${before}${limit ? `&limit=${limit}` : ''}`,
    ),
  updateConversation: (
    id: string,
    data: { title?: string; notify?: string; section_id?: string | null; parent_id?: string | null; archived?: boolean },
  ) => request<Conversation>('PATCH', `/conversations/${id}`, data),
  /**
   * Start a thread from a passage: a conversation forked from this one, opening
   * with `content` as a reply to the passage. Answers with the thread.
   */
  createThread: (
    parentId: string,
    data: { content: string; reply_to?: ReplyTo; model?: string; effort?: Effort; attachments?: Attachment[] },
  ) => request<Conversation>('POST', `/conversations/${parentId}/threads`, data),
  /** Mark read without opening — Today's ✓ on a chat's card. */
  markConversationRead: (id: string) => request<{ ok: boolean }>('POST', `/conversations/${id}/read`),
  /** Unread again from this message on — it is back on Today. */
  markConversationUnread: (id: string, messageId: string) =>
    request<{ ok: boolean }>('POST', `/conversations/${id}/unread`, { message_id: messageId }),
  /** For good, now, with everything under it. The app archives instead (updateConversation). */
  deleteConversation: (id: string) => request<{ ok: boolean }>('DELETE', `/conversations/${id}`),

  // Sections (sidebar groups). The default "Chats" group is section_id === null
  // and has no row of its own.
  getSections: () => request<Section[]>('GET', '/sections'),
  createSection: (name: string) => request<Section>('POST', '/sections', { name }),
  renameSection: (id: string, name: string) =>
    request<Section>('PATCH', `/sections/${id}`, { name }),
  getSection: (id: string) => request<Section>('GET', `/sections/${id}`),
  /** Rewrite a topic's brief (and/or rename it). */
  updateSection: (id: string, data: { name?: string; context?: string; brief_hidden?: boolean }) =>
    request<Section>('PATCH', `/sections/${id}`, data),
  reorderSections: (ids: string[]) =>
    request<Section[]>('PUT', '/sections/order', { ids }),
  deleteSection: (id: string) => request<{ ok: boolean }>('DELETE', `/sections/${id}`),

  // Messages
  sendMessage: (conversationId: string, content: string, attachments?: Attachment[], model?: string, effort?: Effort, replyTo?: ReplyTo | null) =>
    request<{ id: string; message: Message }>('POST', `/conversations/${conversationId}/messages`, {
      content,
      attachments: attachments?.length ? attachments : undefined,
      model,
      effort,
      reply_to: replyTo ?? undefined,
    }),

  /** Spawn the chat's agent session ahead of the message (best effort). */
  warmConversation: (conversationId: string, model?: string, effort?: Effort) =>
    request<{ state: string }>('POST', `/conversations/${conversationId}/warm`, { model, effort }),

  // The app link, the only share. The token is scoped to this conversation's app and carries
  // no account rights, unlike the session JWT these URLs used to embed.
  getAppToken: (conversationId: string) =>
    request<{ token: string }>('GET', `/conversations/${conversationId}/app-token`),
  /** Whether the chat's app listens for shares (`jarvis:share-intent`). */
  appAcceptsShares: (conversationId: string) =>
    request<{ accepts: boolean }>('GET', `/conversations/${conversationId}/app-share`),
  rotateAppToken: (conversationId: string) =>
    request<{ token: string }>('POST', `/conversations/${conversationId}/app-token/rotate`),

  // Tabs beside the chat: documents and links (the app is not one of them).
  getTabs: (conversationId: string) =>
    request<{ tabs: ChatTab[] }>('GET', `/conversations/${conversationId}/tabs`),
  openTab: (conversationId: string, tab: { kind: ChatTab['kind']; target: string; title?: string; pinned?: boolean }) =>
    request<{ tab: ChatTab; tabs: ChatTab[] }>('POST', `/conversations/${conversationId}/tabs`, tab),
  updateTab: (conversationId: string, tabId: string, changes: { pinned?: boolean; title?: string }) =>
    request<{ tabs: ChatTab[] }>('PATCH', `/conversations/${conversationId}/tabs/${tabId}`, changes),
  closeTab: (conversationId: string, tabId: string) =>
    request<{ tabs: ChatTab[] }>('DELETE', `/conversations/${conversationId}/tabs/${tabId}`),
  /** Make one of the chat's tabs its topic's: a tab in every chat of the topic. */
  shareTabWithTopic: (conversationId: string, tabId: string) =>
    request<{ tab: ChatTab; tabs: ChatTab[] }>('POST', `/conversations/${conversationId}/tabs/${tabId}/topic`),
  getTopicDocs: (sectionId: string) =>
    request<{ docs: TopicDoc[] }>('GET', `/sections/${sectionId}/docs`),
  removeTopicDoc: (sectionId: string, docId: string) =>
    request<{ docs: TopicDoc[] }>('DELETE', `/sections/${sectionId}/docs/${docId}`),
  // Dossiers: a chat with a memory of its own.
  getDossier: (conversationId: string) =>
    request<{ dossier: Dossier; changes: DossierChange[] }>('GET', `/conversations/${conversationId}/dossier`),
  /** Turn a chat into a dossier, or change its purpose. */
  setDossier: (conversationId: string, purpose: string) =>
    request<{ dossier: Dossier }>('PUT', `/conversations/${conversationId}/dossier`, { purpose }),
  removeDossier: (conversationId: string) =>
    request<{ ok: boolean }>('DELETE', `/conversations/${conversationId}/dossier`),
  setDossierMemory: (conversationId: string, memory: string) =>
    request<{ dossier: Dossier }>('PUT', `/conversations/${conversationId}/dossier/memory`, { memory }),
  /** The nightly tidy-up, now. Resolves once it is done (it is then a change under History). */
  tidyDossier: (conversationId: string) =>
    request<{ status: 'done' | 'nothing' | 'skipped' | 'rejected' | 'failed'; reason?: string }>('POST', `/conversations/${conversationId}/dossier/tidy`),
  undoDossierChange: (conversationId: string, changeId: string) =>
    request<{ dossier: Dossier }>('POST', `/conversations/${conversationId}/dossier/changes/${changeId}/undo`),
  /** `window.jarvis.ask` from the chat's app: a one-off answer that stays out of the chat. */
  askFromApp: (conversationId: string, prompt: string) =>
    request<{ answer: string }>('POST', `/conversations/${conversationId}/ask`, { prompt }),
  /** `window.jarvis.setBadge`: the count shown on this chat; null clears it. */
  setAppBadge: (conversationId: string, count: number | null) =>
    request<{ ok: boolean }>('PUT', `/conversations/${conversationId}/badge`, { count }),
  /** `window.jarvis.run`: fire a routine that runs under this chat. */
  runFromApp: (conversationId: string, name: string, payload: unknown, sync: boolean) =>
    request<{ ok: boolean; answer?: string }>('POST', `/conversations/${conversationId}/run`, { name, payload, sync }),
  /** A document tab's text, for the kinds the pane renders itself (markdown, plain text). */
  getTabText: async (conversationId: string, tabId: string): Promise<string> => {
    const res = await fetch(`${BASE}/conversations/${conversationId}/tabs/${tabId}/content`, { headers: headers(false) })
    if (res.status === 401) handleUnauthorized()
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: res.statusText }))
      throw new ApiError(err.error || res.statusText, res.status)
    }
    return res.text()
  },

  cancelMessage: (conversationId: string) =>
    request<{ ok: boolean }>('POST', `/conversations/${conversationId}/cancel`),

  // Runs — one row per cron/webhook fire. Scoped to a conversation here
  // because that is where they are shown; the unscoped list is the same
  // endpoint without the parameter.
  listRuns: (conversationId: string, limit = 50) =>
    request<Run[]>('GET', `/runs?conversation_id=${conversationId}&limit=${limit}`),
  /** What started a run: the routine's prompt, with the payload it was called with. */
  runTrigger: (runId: string) => request<{ prompt: string }>('GET', `/runs/${runId}/trigger`),
  stopRun: (runId: string) =>
    request<{ stopped: boolean }>('POST', `/runs/${runId}/stop`),
  /** The Activity log: every conversation, filtered and paged by `seq`. */
  listRunsAll: (opts: {
    /** One routine's runs. */
    sourceId?: string
    status?: RunStatus[]
    kind?: 'cron' | 'webhook'
    sectionId?: string
    since?: number
    /** `<started_at>:<seq>` of the last row seen. */
    before?: string
    limit?: number
  } = {}) => {
    const q = new URLSearchParams()
    if (opts.sourceId) q.set('source_id', opts.sourceId)
    if (opts.status?.length) q.set('status', opts.status.join(','))
    if (opts.kind) q.set('kind', opts.kind)
    if (opts.sectionId) q.set('section_id', opts.sectionId)
    if (opts.since) q.set('since', String(opts.since))
    if (opts.before) q.set('before', opts.before)
    if (opts.limit) q.set('limit', String(opts.limit))
    return request<RunListItem[]>('GET', `/runs?${q}`)
  },
  retryRun: (runId: string) => request<{ ok: boolean }>('POST', `/runs/${runId}/retry`),
  /** Put a finished run away: Today stops listing it. */
  dismissRun: (runId: string) => request<{ dismissed: boolean }>('POST', `/runs/${runId}/dismiss`),
  /** Answer the conversation's pending question or decide on its tool call. */
  answerQuestion: (conversationId: string, body: AnswerBody) =>
    request<{ answered: boolean; error?: string }>('POST', `/conversations/${conversationId}/answer`, body),

  // Resolves once the server has transcribed and posted the message, with the
  // saved row — the composer shows "Transcribing…" until then. The server
  // finishes the job even if the client navigates away meanwhile.
  // What else the composer held goes with it — typed text ahead of the
  // transcript, the attachments, the quote.
  //
  // The recording streamed to the server while it was spoken (lib/dictation),
  // so this mostly waits on its last few seconds. Should that keep failing,
  // the recording is uploaded whole instead, as before.
  sendAudio: async (
    conversationId: string,
    recording: Recording,
    opts: { model?: string; effort?: Effort; text?: string; attachments?: Attachment[]; replyTo?: ReplyTo | null } = {},
  ): Promise<{ message: Message }> => {
    const { model, effort, text, attachments, replyTo } = opts
    const query = new URLSearchParams()
    if (model) query.set('model', model)
    if (effort) query.set('effort', effort)
    const qs = query.size ? `?${query}` : ''
    try {
      return await recording.deliver((dictation, length) =>
        dictationRequest<{ message: Message }>('POST', `/conversations/${conversationId}/dictation${qs}`, JSON.stringify({
          dictation,
          length,
          text: text?.trim() || undefined,
          attachments: attachments?.length ? attachments : undefined,
          reply_to: replyTo ?? undefined,
        }), 'application/json'),
      )
    } catch (err) {
      if (err instanceof ApiError && err.status < 500) throw err
      console.warn('Streamed voice message failed, uploading it whole:', err)
    }
    const form = new FormData()
    if (text?.trim()) form.append('text', text)
    if (attachments?.length) form.append('attachments', JSON.stringify(attachments))
    if (replyTo) form.append('reply_to', JSON.stringify(replyTo))
    form.append('file', recording.wav(), 'audio.wav')
    return upload(`/conversations/${conversationId}/audio${qs}`, form)
  },

  transcribeAudio: async (recording: Recording): Promise<{ transcript: string }> => {
    try {
      return await recording.deliver((id, length) =>
        dictationRequest<{ transcript: string }>('POST', `/dictation/${id}/finish?length=${length}`))
    } catch (err) {
      if (err instanceof ApiError && err.status < 500) throw err
      console.warn('Streamed dictation failed, uploading it whole:', err)
    }
    const form = new FormData()
    form.append('file', recording.wav(), 'audio.wav')
    return upload('/conversations/audio', form)
  },

  /** A whole recording, transcribed — for an app's `jarvis.transcribe`. */
  transcribeBlob: (audio: Blob): Promise<{ transcript: string }> => {
    const form = new FormData()
    form.append('file', audio, audio instanceof File && audio.name ? audio.name : 'audio')
    return upload('/conversations/audio', form)
  },
  /** Audio from byte `offset` of a dictation on; answers with how much the server holds. */
  appendDictation: async (id: string, offset: number, pcm16: Uint8Array<ArrayBuffer>): Promise<{ received: number }> => {
    const answer = await dictationRequest<{ received: number }>('PUT', `/dictation/${id}?offset=${offset}`, pcm16, 'application/octet-stream')
    return isMissing(answer) ? { received: answer.missing } : answer
  },
  dropDictation: (id: string) => request<{ ok: boolean }>('DELETE', `/dictation/${id}`),

  // Crons
  getCrons: () => request<Cron[]>('GET', '/crons'),
  /** Enabled crons with their next fire, soonest first — Today's "Coming up". */
  getUpcomingCrons: () => request<UpcomingCron[]>('GET', '/crons/upcoming'),
  createCron: (data: CronInput) => request<Cron>('POST', '/crons', data),
  updateCron: (id: string, data: Partial<CronInput>) =>
    request<Cron>('PATCH', `/crons/${id}`, data),
  deleteCron: (id: string) => request<{ ok: boolean }>('DELETE', `/crons/${id}`),
  triggerCron: (id: string) => request<{ ok: boolean }>('POST', `/crons/${id}/trigger`),

  // Webhooks
  getWebhooks: () => request<Webhook[]>('GET', '/webhooks'),
  createWebhook: (data: WebhookInput) => request<Webhook>('POST', '/webhooks', data),
  updateWebhook: (id: string, data: Partial<WebhookInput>) =>
    request<Webhook>('PATCH', `/webhooks/${id}`, data),
  deleteWebhook: (id: string) => request<{ ok: boolean }>('DELETE', `/webhooks/${id}`),
  triggerWebhook: (id: string) => request<{ ok: boolean }>('POST', `/webhooks/${id}/trigger`),
  /** Open the webhook's thread if it has none yet — shared files are uploaded into it. */
  webhookThread: (id: string) => request<{ thread_id: string }>('POST', `/webhooks/${id}/thread`),
  /** Fire it from the share sheet, the shared content as the run's message. */
  shareToWebhook: (id: string, data: { title?: string; text?: string; url?: string; attachments?: Attachment[] }) =>
    request<{ ok: boolean; thread_id: string }>('POST', `/webhooks/${id}/share`, data),

  // The share sheet's pins, in order. Written whole.
  getShareTargets: () => request<ShareTarget[]>('GET', '/share-targets'),
  setShareTargets: (targets: ShareTarget[]) =>
    request<ShareTarget[]>('PUT', '/share-targets', { targets }),

  // API keys
  getApiKeys: () => request<ApiKey[]>('GET', '/api-keys'),
  // `key` is present on this response and nowhere else — the backend stores
  // only a hash, so a key not saved now is a key gone for good.
  createApiKey: (name: string) =>
    request<ApiKey & { key: string }>('POST', '/api-keys', { name }),
  deleteApiKey: (id: string) => request<{ ok: boolean }>('DELETE', `/api-keys/${id}`),

  // Push notifications
  getVapidKey: () => request<{ key: string }>('GET', '/push/vapid-key'),
  subscribePush: (subscription: PushSubscriptionJSON) =>
    request<{ ok: boolean }>('POST', '/push/subscribe', { subscription }),
  testPush: () => request<{ delivered: number }>('POST', '/push/test'),

  // Connectors
  getConnectors: () => request<ConnectorInfo[]>('GET', '/connectors'),
  getKnownServices: () => request<KnownService[]>('GET', '/connectors/_services'),
  getConnector: (id: string) => request<ConnectorDetail>('GET', `/connectors/${id}`),
  createConnector: (def: ConnectorInput) =>
    request<ConnectorDetail>('POST', '/connectors', def),
  updateConnector: (id: string, def: ConnectorInput) =>
    request<ConnectorDetail>('PATCH', `/connectors/${id}`, def),
  /** Answer the hosts Jarvis proposes, as they were shown. Refused (409) if they changed since. */
  answerHosts: (id: string, hosts: string[], answer: 'approve' | 'refuse') =>
    request<{ ok: true }>('POST', `/connectors/${id}/hosts/${answer}`, { hosts }),
  deleteConnector: (id: string) => request<{ ok: boolean }>('DELETE', `/connectors/${id}`),

  // One (withone.ai) — managed connectors
  getOneStatus: () => request<OneStatus>('GET', '/one/status'),
  setOneKey: (key: string) => request<{ ok: boolean }>('PUT', '/one/key', { key }),
  clearOneKey: () => request<{ ok: boolean }>('DELETE', '/one/key'),
  setOneEnabled: (enabled: boolean) => request<{ ok: boolean }>('PUT', '/one/enabled', { enabled }),
  getOneConnections: () => request<OneConnection[]>('GET', '/one/connections'),
  deleteOneConnection: (id: string) => request<{ ok: boolean }>('DELETE', `/one/connections/${encodeURIComponent(id)}`),
  getOneCatalog: () => request<OnePlatform[]>('GET', '/one/catalog'),

  // Skills (read-only)
  getSkills: () => request<SkillSummary[]>('GET', '/skills'),
  getSkill: (name: string) => request<{ name: string; content: string; raw: string }>('GET', `/skills/${encodeURIComponent(name)}`),
  saveSkill: (name: string, raw: string) => request<{ ok: boolean }>('PUT', `/skills/${encodeURIComponent(name)}`, { raw }),
}

// ── SSE connection ───────────────────────────────────────────────────────────

export interface EventConnection {
  close(): void
}

export function connectEvents(
  conversationId: string,
  onEvent: (ev: ChatEvent) => void,
  onStatusChange?: (connected: boolean) => void,
): EventConnection {
  let es: EventSource | null = null
  let stopped = false
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null
  let attempt = 0
  let lastActivityTime = Date.now()
  const maxDelay = 15000
  const baseDelay = 1000
  // 2 minutes — long enough to ignore normal tab switches,
  // short enough to catch laptop sleep / OS background kill
  const SLEEP_THRESHOLD = 120_000

  function connect() {
    // Hidden in the launcher: shown again, the wake-up below connects.
    if (stopped || sleepsWhenHidden()) return

    const token = getToken()
    es = new EventSource(`${BASE}/conversations/${conversationId}/events?token=${token}`)

    es.onopen = () => {
      attempt = 0
      lastActivityTime = Date.now()
      onStatusChange?.(true)
    }

    es.onmessage = (e) => {
      lastActivityTime = Date.now()
      try {
        onEvent(JSON.parse(e.data))
      } catch { /* ignore */ }
    }

    es.onerror = () => {
      es?.close()
      es = null
      onStatusChange?.(false)
      scheduleReconnect()
    }
  }

  function scheduleReconnect() {
    if (stopped || sleepsWhenHidden()) return
    const delay = Math.min(baseDelay * 2 ** attempt, maxDelay)
    attempt++
    reconnectTimer = setTimeout(connect, delay)
  }

  // Force-close stale connection and reconnect with fresh token
  function forceReconnect() {
    if (stopped) return
    if (reconnectTimer) clearTimeout(reconnectTimer)
    es?.close()
    es = null
    attempt = 0
    onStatusChange?.(false)
    connect()
  }

  // Detect wake-up from sleep: big time gap or dead connection
  function handleWakeUp() {
    if (document.visibilityState !== 'visible') {
      if (sleepsWhenHidden()) {
        if (reconnectTimer) clearTimeout(reconnectTimer)
        es?.close()
        es = null
      }
      return
    }
    const slept = Date.now() - lastActivityTime > SLEEP_THRESHOLD
    const dead = !es || es.readyState === EventSource.CLOSED
    if (slept || dead) {
      forceReconnect()
    }
  }

  document.addEventListener('visibilitychange', handleWakeUp)
  window.addEventListener('online', handleWakeUp)

  connect()

  return {
    close() {
      stopped = true
      if (reconnectTimer) clearTimeout(reconnectTimer)
      es?.close()
      es = null
      document.removeEventListener('visibilitychange', handleWakeUp)
      window.removeEventListener('online', handleWakeUp)
    },
  }
}

/**
 * Add the session token to a same-origin media URL.
 *
 * Uploaded files and proxied connector content are authenticated, but they are
 * loaded by `<img>`/`<a>`, which can't send a header. The session cookie covers
 * this, but it is established asynchronously on boot and a failed image load
 * never retries — so put the token on the URL too rather than racing it.
 */
export function withMediaToken(url?: string): string {
  if (!url) return ''
  // Only this origin's own API: on any other URL the token would go to whoever serves it.
  if (!url.startsWith('/api/')) return url
  if (!url.startsWith('/api/uploads/files/') && !url.includes('/proxy/')) return url
  const token = getToken()
  if (!token) return url
  return `${url}${url.includes('?') ? '&' : '?'}token=${encodeURIComponent(token)}`
}

// ── Types ─────────────────────────────────────────────────────────────────────

/** 'high' = the Think hard switch is on (--effort high); 'default' = no flag, the model decides. */
export type Effort = 'default' | 'high'

export interface ModelCatalogue {
  provider: 'anthropic' | 'gateway'
  models: { id: string; name: string; desc: string; effort?: boolean }[]
  /** The Local provider's models (`local:` ids) — empty when none is configured. */
  local?: { id: string; name: string; desc: string; effort?: boolean; local?: boolean; contextWindow?: number }[]
  /** Why the local server's models couldn't be listed, when it is configured but down. */
  localError?: string
  default: string
  /** Gateways serve more than they list; let the user type an id. */
  allowCustom?: boolean
  error?: string
}

export interface ProviderStatus {
  configured: boolean
  credentialHint: string
  envManaged: boolean
  baseUrl?: string
  /** The model this provider starts new conversations on. */
  defaultModel: string
}

/** The Local provider: an OpenAI-compatible server on this machine. */
export interface LocalProviderStatus {
  configured: boolean
  baseUrl: string
  /** The optional API key, redacted; empty when there is none. */
  credentialHint: string
  envManaged: boolean
  /** The window assumed when the server reports none; null = the 8k default. */
  contextWindow: number | null
}

/** The providers, independently configurable. */
export interface ConnectionStatus {
  anthropic: ProviderStatus
  gateway: ProviderStatus
  local: LocalProviderStatus
  /** Which provider new conversations belong to. Forced when only one is set up. */
  defaultProvider: 'anthropic' | 'gateway'
}

/** A passage the person is replying to: of an earlier message of the chat or,
 *  with no `message_id`, handed over by the chat's app (`jarvis.prefill`). */
export interface ReplyTo {
  message_id?: string
  text: string
}

export interface Conversation {
  id: string
  title: string
  claude_session_id: string | null
  app_path: string | null
  notify: 'subscribe' | 'unsubscribe' | 'auto' | 'silent'
  /** The last model/effort sent with here — where the input starts. Null = instance default. */
  model: string | null
  effort: Effort
  /** Legacy column, unused since reasoning summaries were removed. */
  thinking: number
  section_id: string | null
  /**
   * A local model has spoken here (backend/src/private.ts): it only runs on
   * local models from now on, and the agent can't see it.
   */
  is_private?: number
  /** Context fill as of the last assistant message — null until the first turn. */
  context_tokens: number | null
  context_window: number | null
  unread_count: number
  /** The count its app set as its badge (jarvis.setBadge); shown in place of unread_count. */
  app_badge?: number | null
  /** JSON of a PendingQuestion while Jarvis waits on you — see pendingQuestionOf. */
  pending_question?: string | null
  /** When you last read it (opening the chat, or "mark as read" on Today). */
  last_read_at?: number | null
  /** When a push last went out for it; Today ranks a notified chat above a merely unread one. */
  notified_at?: number | null
  /** The conversation this one hangs under (a thread of it); null = top level. */
  parent_id?: string | null
  /** The routine that runs here, as `cron:<id>` or `webhook:<id>`. */
  thread_of?: string | null
  /** How many routines belong to it (their runs report here as threads). */
  routine_count?: number
  /** A thread a routine's run opened to report: "cron:<id>" / "webhook:<id>". */
  routine_of?: string | null
  /** A side chat started from another thread of its chat: that thread. */
  from_id?: string | null
  /** Any routine ever ran here. With neither this nor a routine, a "New routine" is a setup draft. */
  has_runs?: number
  /** A thread opened on a passage of its parent: the message it was taken from. */
  parent_message_id?: string | null
  /** Archived since then, with what is under it; deleted for good a week later. Cleared by its next message. */
  archived_at?: number | null
  /** A dossier: a chat with a purpose and a memory of its own. */
  is_dossier?: number
  created_at: number
  updated_at: number
}

/**
 * What a conversation is waiting on: a question Jarvis asked (AskUserQuestion —
 * `input.questions`) or a tool call awaiting approval (any other tool_name).
 */
export interface PendingQuestion {
  request_id: string
  tool_name: string
  tool_use_id: string | null
  input: Record<string, unknown>
  session_key: string
  run_id: string | null
  asked_at: number
}

export interface AskOption {
  label: string
  description?: string
}

export interface SlashCommand {
  name: string
  description: string
  /** e.g. `<file>`; empty when the command takes nothing. */
  argumentHint: string
  /** Claude Code's own, as opposed to one of this instance's skills. */
  builtin: boolean
}

export interface AskQuestion {
  question: string
  header?: string
  options: AskOption[]
  multiSelect?: boolean
}

export function pendingQuestionOf(conv: Pick<Conversation, 'pending_question'> | undefined): PendingQuestion | null {
  if (!conv?.pending_question) return null
  try {
    return JSON.parse(conv.pending_question) as PendingQuestion
  } catch {
    return null
  }
}

/**
 * An option that only means "let me type something": the model adds one now
 * and then. The composer is already that — whatever is typed answers — so a
 * chip for it would only select the word "Other" as the answer.
 */
const CATCH_ALL = /^(other|something else|autre( chose)?|custom( answer)?|(type|write) (my|your) own( answer)?)\s*(\(.*\))?[.…:!?]*$/i

/** The questions of an AskUserQuestion prompt; empty for a tool approval. */
export function questionsOf(q: PendingQuestion): AskQuestion[] {
  if (q.tool_name !== 'AskUserQuestion') return []
  const list = (q.input as { questions?: unknown }).questions
  if (!Array.isArray(list)) return []
  return (list as AskQuestion[])
    .filter((x) => x && typeof x.question === 'string')
    .map((x) => ({ ...x, options: (x.options ?? []).filter((o) => !CATCH_ALL.test(String(o?.label ?? '').trim())) }))
}

/**
 * Jarvis's review tool: a text about to be sent or published, shown editable in
 * the composer. Approving sends back the person's version; typing in the input
 * instead is a reply ("make it shorter"), like an approval's.
 */
export const REVIEW_TOOL = 'mcp__jarvis__review_text'

/** Hosts proposed for a connector's secrets. The card shows what the backend holds (HostsRequest). */
export const HOSTS_TOOL = 'mcp__jarvis__propose_hosts'

export interface ReviewDraft {
  text: string
  /** A few words on what it is and where it goes, when Jarvis gave them. */
  note: string
  /** Who it goes to, copied, its subject, its files — each empty when not given. */
  to: string
  cc: string
  subject: string
  attachments: string[]
}

/** The draft of a review_text prompt, or null for anything else. */
export function reviewOf(q: PendingQuestion): ReviewDraft | null {
  if (q.tool_name !== REVIEW_TOOL) return null
  const input = q.input as Record<string, unknown>
  const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '')
  return {
    text: typeof input.text === 'string' ? input.text : '',
    note: str(input.note),
    to: str(input.to),
    cc: str(input.cc),
    subject: str(input.subject),
    attachments: Array.isArray(input.attachments) ? input.attachments.map(str).filter(Boolean) : [],
  }
}

/** One line saying what is being waited on — the row summary outside the chat. */
export function describePending(q: PendingQuestion): string {
  const questions = questionsOf(q)
  if (questions.length) return questions.map((x) => x.question).join(' · ')
  const review = reviewOf(q)
  if (review) return `Review before sending: ${review.note || (review.to && `to ${review.to}`) || review.text.trim().split('\n')[0]}`
  if (q.tool_name === HOSTS_TOOL) return `Where may the key of "${q.input.connector}" be sent?`
  const input = q.input as Record<string, unknown>
  const detail =
    typeof input.description === 'string' ? input.description
    : typeof input.command === 'string' ? input.command
    : typeof input.file_path === 'string' ? input.file_path
    : typeof input.url === 'string' ? input.url
    : ''
  const name = q.tool_name.replace(/^mcp__([^_]+(?:_[^_]+)*?)__(.+)$/, '$1: $2').replace(/_/g, ' ')
  return detail ? `Approve ${name}: ${detail}` : `Approve ${name}`
}

export interface AnswerBody {
  request_id: string
  answers?: Record<string, string>
  behavior?: 'allow' | 'deny'
  message?: string
  /** Files sent with a typed answer, already uploaded. */
  attachments?: Attachment[]
  /** review_text approved: the text as the person left it, edited or not. */
  text?: string
  /** review_text, with `behavior: 'allow'`: not to send yet — Jarvis looks it over and shows it again. */
  polish?: boolean
}

export interface Message {
  id: string
  conversation_id: string
  role: 'user' | 'assistant'
  type?: 'activity' | 'error' | null
  content: string
  result?: string | null
  metadata?: string | null
  /** Sent with (user) or answered by (assistant); null on older rows. */
  model?: string | null
  effort?: Effort | null
  created_at: number
  /** Server-side insertion order — the pagination cursor. */
  seq: number
}

export interface MessagePage {
  messages: Message[]
  /** Whether older messages exist before `messages[0]`. */
  has_more: boolean
}

export interface ConversationWithMessages extends Conversation, MessagePage {
  /** Marked unread from inside the chat: loading it did not mark it read. */
  unread_held?: boolean
}

export interface Run {
  id: string
  kind: 'cron' | 'webhook'
  source_id: string | null
  source_name: string
  conversation_id: string
  /** Engine session key; null when the run used the conversation's own. */
  run_key: string | null
  /** 0 = the run could not see this conversation's history. */
  inherit_context: number
  status: RunStatus
  started_at: number
  ended_at: number | null
  result: string | null
  error: string | null
  /** 1 = it ran and had nothing to report: no badge, and not in the chat — read from the routine's log. */
  quiet: number
  /** 1 = it waited on the person at some point; such a run is never quiet. */
  asked?: number
  /** 1 = read and put away on Today. */
  dismissed: number
  /** 1 = what started it can be read (runTrigger). */
  has_trigger?: number
  /** Its first 300 characters, for the folded bubble. */
  trigger_preview?: string | null
}

export type RunStatus = 'running' | 'needs_you' | 'done' | 'error' | 'stopped' | 'interrupted'

/** A run as the Activity page lists it. */
export interface RunListItem extends Run {
  /** Insertion order — the paging cursor. */
  seq: number
  conversation_title: string | null
  section_id: string | null
  /** The chat the run's conversation hangs under, if any. */
  parent_id: string | null
}

export interface Section {
  id: string
  name: string
  position: number
  /** The topic's shared brief, markdown — empty for a plain group. */
  context: string
  context_updated_at: number | null
  /** 1 when the group is a plain folder: the brief is hidden and not given to its chats. */
  brief_hidden: number
  created_at: number
  /** When a document was last pinned to or removed from the topic. */
  docs_updated_at?: number | null
}

export interface Cron {
  id: string
  name: string
  schedule: string
  prompt: string
  /** The chat the routine's conversation hangs under; null = top level. */
  conversation_id: string | null
  /** Where the runs happen. */
  thread_id: string | null
  enabled: number
  /** Fires once, then deletes itself. Set by Jarvis, not the form. */
  once: number
  model: string | null
  effort: Effort
  last_run: number | null
  last_result: string | null
  created_at: number
}

export interface UpcomingCron {
  id: string
  name: string
  schedule: string
  conversation_id: string | null
  /** Unix seconds; null when the scheduler holds no task for it. */
  next_run: number | null
}

export interface CronInput {
  name: string
  schedule: string
  prompt: string
  enabled?: boolean
  once?: boolean
  model?: string
  effort?: Effort
  /** The chat the routine's conversation hangs under; null = top level. */
  conversation_id?: string | null
  /** The draft thread it was set up in — it becomes the routine's home. */
  thread_id?: string
}

export interface Webhook {
  id: string
  name: string
  token: string
  prompt: string
  /** The chat the routine's conversation hangs under; null = top level. */
  conversation_id: string | null
  /** Where the runs happen. */
  thread_id: string | null
  /** 1 = each call opens a thread of its own (a `thread_key` in the payload sends a follow-up back to it). */
  thread_per_fire?: number
  enabled: number
  notify: 'auto' | 'never' | 'always'
  model: string | null
  effort: Effort
  last_run: number | null
  last_result: string | null
  created_at: number
}

/** A pin on the share sheet: a chat, a topic (a new chat in it) or a webhook. */
export interface ShareTarget {
  kind: 'conversation' | 'section' | 'webhook'
  target_id: string
}

export interface WebhookInput {
  name: string
  prompt: string
  enabled?: boolean
  model?: string
  effort?: Effort
  /** The chat the routine's conversation hangs under; null = top level. */
  conversation_id?: string | null
  /** The draft thread it was set up in — it becomes the routine's home. */
  thread_id?: string
  /** Each call opens a thread of its own. */
  thread_per_fire?: boolean
}

export interface AccountMe {
  id: string
  admin: boolean
  /** Where this account's generated apps are served; null for the build's own. */
  appsOrigin: string | null
}

export interface AccountsList {
  accounts: { id: string; email: string; createdAt: number }[]
  invites: { id: string; note: string | null; createdAt: number; expiresAt: number }[]
  max: number
}

export interface ApiKey {
  id: string
  name: string
  /** Opening characters only — enough to recognise a key, not to use it. */
  prefix: string
  last_used_at: number | null
  created_at: number
}

export interface CodeEntry {
  path: string
  status: string | null
}

export interface CodeListingEntry {
  name: string
  path: string
  dir: boolean
  ignored: boolean
  /** Porcelain status of a file; null when unchanged (and for folders). */
  status: string | null
  /** Changed files under a folder. */
  changes: number
}

export interface CodeListing {
  path: string
  entries: CodeListingEntry[]
  truncated: boolean
}

export interface CodeFile {
  path: string
  status: string | null
  content: string | null
  binary: boolean
  tooLarge: boolean
  diff: string | null
}

export interface Commit {
  hash: string
  message: string
  author: string
  date: string
}

export interface CommitDetail extends Commit {
  files: CodeEntry[]
}

export interface Attachment {
  id: string
  filename: string
  originalName: string
  mimetype: string
  size: number
  url: string
  path: string
}

export interface ConnectorField {
  key: string
  label: string
  value: string
  type?: 'text' | 'password' | 'email'
}

export interface ConnectorProxy {
  baseUrlField: string
  authHeader?: { name: string; valueField: string; prefix?: string }
  cookieField?: { name: string; valueField: string }
  authQuery?: { name: string; valueField: string }
}

// List view: fields carry no values.
export interface ConnectorInfo {
  id: string
  name: string
  description: string
  icon: string
  fields: Array<Pick<ConnectorField, 'key' | 'label' | 'type'>>
  proxy?: ConnectorProxy
  /** Secret values are withheld from Jarvis; it calls the service through the proxy. */
  hideValues?: boolean
  /** Where its secrets may be sent. */
  hosts?: string[]
  /** Only where Jarvis holds placeholders for the secrets (CONNECTOR_SECRETS=swap). */
  swap?: {
    /** Keys of the secrets it reads all the same: they cannot be put in on the way out. */
    readable: string[]
    /** Keys of those with nowhere to go yet: it gets nothing of them. */
    pending: string[]
    hosts: string[]
    /** Hosts it proposes, waiting for an answer. */
    proposal: { hosts: string[]; reason: string } | null
  }
  created_at: number
  updated_at: number
}

// Detail view (for editing): fields include their values.
export interface ConnectorDetail extends Omit<ConnectorInfo, 'fields'> {
  fields: ConnectorField[]
}

/** A service the form recognises from the connector's id (connector-hosts.ts). */
export interface KnownService {
  /** A regular expression's source. */
  match: string
  fields: Array<Pick<ConnectorField, 'label' | 'type'>>
  hosts: string[]
}

export interface OneStatus {
  configured: boolean
  enabled: boolean
  keyHint: string | null
  environment: 'test' | 'live' | null
}

export interface OneConnection {
  id: string
  key: string
  platform: string
  name: string
  description: string
  image: string
  state: 'operational' | 'degraded' | 'failed' | 'unknown'
  identity: string | null
  tags: string[]
}

export interface OnePlatform {
  platform: string
  name: string
  description: string
  category: string
  image: string
  oauth: boolean
  status: string
  tools: number
}

export interface ConnectorInput {
  name?: string
  description?: string
  icon?: string
  fields?: Array<{ key?: string; label: string; value: string; type?: ConnectorField['type'] }>
  proxy?: ConnectorProxy | null
  hideValues?: boolean
  hosts?: string[]
}

/** A tab beside a chat: a document (a file Jarvis can keep editing) or a link. */
export interface ChatTab {
  id: string
  conversation_id: string
  kind: 'doc' | 'link'
  /** The file's absolute path, or the URL. */
  target: string
  title: string
  /** 0 = the chat's temporary tab, replaced by the next one opened. */
  pinned: number
  created_at: number
  /** Set on a document pinned to the chat's topic: shown in every chat of it, changed on the topic. */
  topic?: { id: string; name: string }
  /** Set on the memory of the dossier the chat works for (id `memory`): always there, edited from its own view. */
  dossier?: { id: string }
}

/** A chat with a memory of its own (backend/src/dossiers.ts). */
export interface Dossier {
  id: string
  purpose: string
  path: string
  memory: string
  created_at: number
}

/** A change to a dossier's memory: who made it, the file before and after. */
export interface DossierChange {
  id: string
  /** `person`, `chat` (a turn), `routine:<name>`, `tidy`, `undo`, `unknown`. */
  source: string
  conversation_id: string | null
  before: string
  after: string
  undone_at: number | null
  created_at: number
}

/** A document (or link) pinned to a topic. */
export interface TopicDoc {
  id: string
  section_id: string
  kind: 'doc' | 'link'
  target: string
  title: string
  created_at: number
}

/** Where a topic's document is read from, outside any chat (the topic page). */
export function topicDocUrl(doc: TopicDoc): string {
  if (doc.kind === 'link') return doc.target
  const token = getToken()
  return `${BASE}/sections/${doc.section_id}/docs/${doc.id}/content${token ? `?token=${encodeURIComponent(token)}` : ''}`
}

/** Where a document tab's file is read from — for what renders in a frame (PDF, HTML, images). */
export function tabContentUrl(tab: ChatTab): string {
  const token = getToken()
  return `${BASE}/conversations/${tab.conversation_id}/tabs/${tab.id}/content${token ? `?token=${encodeURIComponent(token)}` : ''}`
}

export type ChatEvent =
  | { type: 'message'; message: Message }
  | { type: 'conversation'; id: string; title?: string }
  | { type: 'thinking'; thinking: boolean }
  // The conversation's in-flight cron/webhook runs, whole list on every change
  // (and once on connect). An empty array is meaningful: it clears the pill.
  | { type: 'runs'; runs: Run[] }
  // What the conversation waits on changed: a question opened (payload) or
  // closed (null).
  | { type: 'question'; question: PendingQuestion | null }
  | { type: 'app_updated' }
  // The chat's tabs, whole list on every change. `focus` = Jarvis opened
  // that one and wants it shown.
  | { type: 'tabs'; tabs: ChatTab[]; focus?: string }
  // A document open in a tab changed on disk.
  | { type: 'tab_updated'; tab_id: string }
  | { type: 'usage'; contextTokens: number; contextWindow: number | null }
  // Live-only, never persisted: answer text as it is written (append). Dropped
  // once the authoritative `message` for the turn arrives — see the chat store's
  // clearLive.
  | { type: 'delta'; text: string }

export interface SkillSummary {
  name: string
  description: string
  /** Ships with the repo, rather than added on this instance. */
  builtin: boolean
}

export type GlobalEvent =
  | { type: 'new_message'; conversation_id: string }
  // A new frontend build landed (Jarvis edited its own UI). The tab is running
  // stale code until it reloads — see useFrontendUpdate.
  | { type: 'frontend_updated' }
  // A run started or ended somewhere. A nudge, not a payload: whoever shows
  // runs outside a conversation refetches.
  | { type: 'runs'; conversation_id: string }
  // A conversation started or stopped waiting on you. Carries the payload so
  // the loaded list can be patched in place.
  | { type: 'question'; conversation_id: string; question: PendingQuestion | null }
  // A topic was renamed, rewritten or removed — refetch the sections.
  | { type: 'sections' }
  | { type: 'conversations_removed'; ids: string[] }
  // A thread was listed in the sidebar (or a conversation changed shape).
  | { type: 'conversation_changed'; conversation_id: string }
  // A routine was created or changed (by Jarvis, in its thread): its panel refetches.
  | { type: 'routine_changed'; thread_id: string }

// ── Global SSE connection ────────────────────────────────────────────────────

export function connectGlobalEvents(
  onEvent: (ev: GlobalEvent) => void,
): EventConnection {
  let es: EventSource | null = null
  let stopped = false
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null
  let attempt = 0
  let lastActivityTime = Date.now()
  const maxDelay = 15000
  const baseDelay = 1000
  const SLEEP_THRESHOLD = 120_000

  function connect() {
    // Hidden in the launcher: shown again, the wake-up below connects.
    if (stopped || sleepsWhenHidden()) return

    const token = getToken()
    es = new EventSource(`${BASE}/events?token=${token}`)

    es.onopen = () => {
      attempt = 0
      lastActivityTime = Date.now()
    }

    es.onmessage = (e) => {
      lastActivityTime = Date.now()
      try {
        onEvent(JSON.parse(e.data))
      } catch { /* ignore */ }
    }

    es.onerror = () => {
      es?.close()
      es = null
      scheduleReconnect()
    }
  }

  function scheduleReconnect() {
    if (stopped || sleepsWhenHidden()) return
    const delay = Math.min(baseDelay * 2 ** attempt, maxDelay)
    attempt++
    reconnectTimer = setTimeout(connect, delay)
  }

  function handleWakeUp() {
    if (document.visibilityState !== 'visible') {
      if (sleepsWhenHidden()) {
        if (reconnectTimer) clearTimeout(reconnectTimer)
        es?.close()
        es = null
      }
      return
    }
    const slept = Date.now() - lastActivityTime > SLEEP_THRESHOLD
    const dead = !es || es.readyState === EventSource.CLOSED
    if (slept || dead) {
      if (stopped) return
      if (reconnectTimer) clearTimeout(reconnectTimer)
      es?.close()
      es = null
      attempt = 0
      connect()
    }
  }

  document.addEventListener('visibilitychange', handleWakeUp)
  window.addEventListener('online', handleWakeUp)

  connect()

  return {
    close() {
      stopped = true
      if (reconnectTimer) clearTimeout(reconnectTimer)
      es?.close()
      es = null
      document.removeEventListener('visibilitychange', handleWakeUp)
      window.removeEventListener('online', handleWakeUp)
    },
  }
}
