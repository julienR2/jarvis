/** Think hard on ('high' → `--effort high`) or the model's own default (no flag). */
export type EffortLevel = 'default' | 'high'

export interface ConvRow {
  id: string
  title: string
  claude_session_id: string | null
  app_path: string | null
  /** The count its app set as the chat's badge (app-badge.ts); null = none. */
  app_badge?: number | null
  /**
   * How the person hears about this chat's answers (notify.ts): `auto` —
   * Jarvis decides with its notify tool; `subscribe` (Always) — a badge and a
   * push for each; `unsubscribe` (Badge) — a badge, never a push; `silent` —
   * nothing. Failures and questions get through whatever the mode.
   */
  notify: 'subscribe' | 'unsubscribe' | 'auto' | 'silent'
  /**
   * The last model/effort a person sent a message with — where the input
   * starts next time. Each message records its own; routines never move this.
   * NULL = the instance default.
   */
  model: string | null
  effort: EffortLevel
  /** Legacy column, unused: reasoning summaries were removed (2026-09-21). */
  thinking: number
  section_id: string | null
  context_tokens: number | null
  context_window: number | null
  last_read_at: number
  /** When a push last went out for this chat; Today ranks on it. */
  notified_at: number | null
  /** Capability granted by the share link; null when the chat isn't shared. */
  share_mode: 'read' | 'write' | null
  share_token: string | null
  app_token: string | null
  /** JSON of a PendingQuestion while Jarvis waits on the person; else NULL. */
  pending_question: string | null
  /** When the topic's context was last handed to this conversation's session. */
  topic_context_at: number | null
  /** The conversation this one hangs under (a thread of it); null = top level. */
  parent_id: string | null
  /** A thread opened on a passage of its parent: the message it came from. */
  parent_message_id: string | null
  /** A thread a webhook call opened, by its key: "<webhook id>:<thread_key>". */
  fire_key: string | null
  created_at: number
  updated_at: number
  /** Put away (Done); cleared by its next message. */
  archived_at: number | null
  /** A routine's own conversation, kept only for its settings: never listed (threads.ts). */
  hidden?: number
  /** A run's thread, unlisted while the run works: it shows if the run reports, asks or fails. */
  run_pending?: number
  /** The routine a thread reports for: "cron:<id>" / "webhook:<id>". */
  routine_of?: string | null
}

/**
 * What a conversation is waiting on: a question Jarvis asked (AskUserQuestion,
 * `input.questions`) or a tool call its permission rules escalated (any other
 * tool_name, `input` = the call's arguments). One at a time per conversation;
 * the engine queues the rest.
 */
export interface PendingQuestion {
  request_id: string
  tool_name: string
  tool_use_id: string | null
  input: Record<string, unknown>
  /** Engine session key to answer on: the run's own key, or the conversation id. */
  session_key: string
  /** The run whose turn is parked, when a cron/webhook asked. */
  run_id: string | null
  asked_at: number
}

export interface SectionRow {
  id: string
  name: string
  position: number
  /** The topic's shared context, markdown. Empty for a plain group. */
  context: string
  context_updated_at: number | null
  /** 1 when the group is a plain folder: no brief shown, none given to its chats. */
  brief_hidden: number
  created_at: number
  /** When a document was last pinned to or removed from the topic. */
  docs_updated_at: number | null
}

export interface MessageRow {
  id: string
  conversation_id: string
  role: 'user' | 'assistant'
  type: 'activity' | 'error' | null
  content: string
  result: string | null
  metadata: string | null
  /** Sent with (user) or answered by (assistant); null on older rows. */
  model: string | null
  effort: EffortLevel | null
  created_at: number
  /** SQLite rowid — strict insertion order, used as the pagination cursor. */
  seq: number
}

export interface CronRow {
  id: string
  name: string
  schedule: string
  prompt: string
  /** The chat the routine's conversation hangs under; null = top level. */
  conversation_id: string | null
  enabled: number
  once: number
  model: string | null
  effort: EffortLevel
  /** Legacy column, unused. */
  thinking: number
  /** Legacy, unused: "only when idle" was removed with threads. */
  solo: number
  /** Legacy, unused: a run starts fresh in the routine's thread. */
  inherit_context: number
  /** The routine's thread, where its runs happen. Opened on the first fire. */
  thread_id: string | null
  last_run: number | null
  last_result: string | null
  created_at: number
}

export interface WebhookRow {
  id: string
  name: string
  token: string
  prompt: string
  conversation_id: string | null
  enabled: number
  model: string | null
  effort: EffortLevel
  /** Legacy column, unused. */
  thinking: number
  notify: 'auto' | 'never' | 'always'
  user_message_key: string | null
  /** Legacy, unused: a run starts fresh in the routine's thread. */
  inherit_context: number
  /** The routine's thread, where its runs happen. Opened on the first trigger. */
  thread_id: string | null
  /** 1 = each call opens a thread of its own (or goes back to its key's). */
  thread_per_fire: number
  /** 1 = paused because its chat was archived (restoring the chat resumes it). */
  archived_pause?: number
  last_run: number | null
  last_result: string | null
  created_at: number
}

export type RunKind = 'cron' | 'webhook'

/**
 * `running` and `needs_you` are the live states — the latter is a turn parked on
 * a question or approval, still stoppable, back to `running` once answered.
 * The rest are terminal; `interrupted` = lost, not cancelled.
 */
export type RunStatus = 'running' | 'needs_you' | 'done' | 'error' | 'stopped' | 'interrupted'

/** The states in which a run is still going and can be stopped. */
export const ACTIVE_RUN_STATUSES: RunStatus[] = ['running', 'needs_you']

export interface RunRow {
  id: string
  kind: RunKind
  /** The cron/webhook this came from. Kept after that row is deleted. */
  source_id: string | null
  source_name: string
  conversation_id: string
  /** Engine session key. NULL when the run used the conversation's own. */
  run_key: string | null
  inherit_context: number
  status: RunStatus
  started_at: number
  ended_at: number | null
  result: string | null
  error: string | null
  /** 1 = it ran and had nothing to report; the chat folds these away. */
  quiet: number
  /** 1 = it waited on the person at some point (a question, a draft to approve). */
  asked: number
  /** 1 = read and put away on Today. */
  dismissed: number
  /** 1 = what started it can be read (GET /runs/:id/trigger). Set by the list queries only. */
  has_trigger?: number
  /** Its first 300 characters, for the folded bubble. Set by the list queries only. */
  trigger_preview?: string | null
}

export interface UserRow {
  id: number
  email: string
  password_hash: string
  created_at: number
}

export interface ApiKeyRow {
  id: string
  user_id: number
  name: string
  key_hash: string
  /** Opening characters of the key, for telling keys apart in the UI. */
  prefix: string
  last_used_at: number | null
  created_at: number
}

export interface ConnectorRow {
  id: string
  name: string
  description: string
  icon: string
  fields_json: string
  proxy_json: string | null
  hide_values: number
  created_at: number
  updated_at: number
}
