---
name: routines
description: Create, change, list, run or delete Jarvis routines — crons (on a schedule, including one-off reminders) and webhooks (run when a URL is called by n8n, a script, the Pebble, another routine). Use when the user mentions a cron, a reminder, "every morning", "remind me at", a scheduled or recurring task, a webhook, an HTTP trigger, an automation, or wants something to run without them. Inside a routine's own thread, `routine-setup` leads the conversation; this is the API reference behind it.
allowed-tools: Bash, Read
---

# Routines — crons and webhooks

A **routine** is a prompt Jarvis runs without the user: on a schedule (**cron**)
or when its URL is called (**webhook**). The UI shows them on `/routines`, and
the ⟳ control in a chat's title bar lists those reporting into that chat.

## The model, in four facts

1. **Each run is a fresh session** that remembers nothing of earlier runs or
   of the chat where it was set up. So the prompt must be self-contained: what
   to check, where the context lives (a memory file, a CopyParty path), what
   counts as worth saying. What earlier runs were sent and answered is in the
   routine's log: `GET /internal/runs?source_id=<id>&limit=20`, with
   `contains=<text>` to search it (an email's `messageId`, to tell whether it
   was already handled). That log, or a state file, is the routine's memory —
   never a conversation.
2. **It belongs to a chat** (`conversation_id`, a chat — never a thread: a
   thread's id is taken as its chat's). Each run opens a **thread of its own**
   under that chat, unlisted while it works. A run with something for the user
   (a report, a question, a draft, a failure) shows as that thread, titled from
   its answer — make the first line the outcome. A run with nothing leaves only
   its line in the log; its thread is deleted. The routine itself is settings
   (the Routines page, the chat's # list), not a conversation.
3. **Unattached** (no `conversation_id`) — only for one the user's own share
   starts, like a share target — it runs in a chat of its own, every run there.
   Either way, its `notify` mode decides how the user hears about a run:
   `auto` (Jarvis decides: the run tells the user with the notify tool, silent otherwise), `subscribe` (Always: a badge and a push every run), `unsubscribe` (Badge: a badge every run, no push), `silent` (nothing; failures and questions still get through).
   In `auto` every run is told, without you writing it, to call the **notify
   tool** when something deserves attention (`push: true` for a phone
   notification, `chat` to tell another chat such as a dashboard it updated),
   and to stay silent otherwise. So the prompt only has to say **what counts**
   as worth reporting, and as worth a push. Never ask a run for `[quiet]` /
   `[push: …]` markers: they are ignored now. A routine whose work lands
   somewhere else (an app, a dashboard) and needs no word is `silent`.
4. **A chat filed under a topic** passes the topic's brief to every routine
   reporting into it.

## API

Every call takes `-H "X-Internal-Secret: $INTERNAL_SECRET"` against `$BACKEND_URL`.
Crons and webhooks share the same shape; swap `crons` ↔ `webhooks`.

| | |
|---|---|
| List | `GET /internal/crons` · `GET /internal/webhooks` (webhooks include `token`) |
| Create / update | `POST /internal/crons` · `POST /internal/webhooks` — upsert, see below |
| Run now | `POST /internal/crons/<id or name>/trigger` · `POST /internal/webhooks/<id or name>/trigger` — a JSON body is the webhook's payload; `?sync=1` waits for its answer; `?show=1` (webhooks) when the user asked for the run: its thread shows under its chat at once, instead of only once it has something to say |
| Delete | `DELETE /internal/crons/<name>` · `DELETE /internal/webhooks/<name>` — by **name**; the thread and its history stay |
| Its log | `GET /internal/runs?source_id=<id>&limit=20` (`contains=` searches what each run was sent and answered) |

### Create or update

```bash
curl -s -X POST "$BACKEND_URL/internal/crons" \
  -H "Content-Type: application/json" -H "X-Internal-Secret: $INTERNAL_SECRET" \
  -d "$(python3 - <<'PY'
import json
print(json.dumps({
  "name": "surf-watch",
  "schedule": "0 7 * * *",
  "prompt": open("/tmp/prompt.md").read(),   # write long prompts to a file first
  "conversation_id": "<chat id>",            # or leave out
}))
PY
)"
```

Upsert rule: with `id` → updates that routine (the way to **rename** it); else by
`name` → updates if it exists, creates otherwise. On update, send only what
changes; what you leave out is kept. The response is `{created|updated, cron|webhook: <row>}`.

| Field | | |
|---|---|---|
| `name` | create | kebab-case, unique per kind; also the thread's name |
| `prompt` | create | the run's instructions (see fact 1) |
| `schedule` | cron, create | 5-field cron expression, in `$TZ` |
| `once` | cron | `true` = fires once then deletes itself — reminders, one-offs |
| `conversation_id` | | the chat to hang under (a thread's id means its chat: routines belong to chats, and reach their threads from there); `null` detaches. Its own conversation is refused |
| `thread_id` | | unattached only: an existing conversation to run in (used by `routine-setup`). Ignored for a routine under a chat, whose own conversation only holds its settings |
| `notify` | | `auto` \| `subscribe` \| `unsubscribe` \| `silent` (fact 3) |
| `enabled` | | `false` pauses without deleting |
| `model` | | a model id; `null` = the instance default. Pin a cheap one for frequent, simple runs. Refused when no connected model access can run it |
| `effort` | | `high` = think hard; else the default |
| `user_message_key` | webhook | a payload field shown as the run's message in the thread (e.g. `message` for dictation) |
| `thread_per_fire` | webhook | under a chat, every call opens a thread already; this is for an unattached webhook, whose calls then get threads under its own chat. Either way a call whose payload has a `thread_key` (an email's thread id, say) goes back into the thread that key opened, which resumes its session: a reply in the same exchange is handled with what was said before. One thread per email, per order, per ticket |

**Which chat?** From inside a chat, `$JARVIS_CONVERSATION_ID` is that chat —
use it unless the user names another. From inside a thread or a routine's run,
it is a thread, not a chat: find the chat with `GET /internal/conversations?limit=50`
(most recent first, with topic names) or leave `conversation_id` out.

Reminder times: compute from `date` in `$TZ`; for "in 20 minutes", schedule the
exact minute/hour/day/month with `once: true`.

### Webhook URLs

From inside Jarvis (a chat, another routine), call it by name — no token needed:

(Add `?show=1` when the user asked for it — "forward this to …" — so they can
watch it work; leave it off when a routine hands an item over on its own.)

```bash
curl -s -X POST "$BACKEND_URL/internal/webhooks/<name>/trigger" \
  -H "X-Internal-Secret: $INTERNAL_SECRET" -H "Content-Type: application/json" \
  -d @payload.json
```

From outside (n8n, a script, a device), with its `token`:

```
POST https://<jarvis public host>/api/hooks/<token>/trigger
```

No other auth — the token is the secret, so don't paste it anywhere public.
Either way, a JSON body becomes the run's `Webhook payload:` appended to the prompt. With `thread_per_fire`, a `thread_key` field in it picks the thread (see the table).
`?sync=1` waits and returns the run's answer as `response` (what the Pebble
uses); without it the call returns at once. `POST …/<token>/cancel` stops a
running run.
The body is JSON only (1 MB) and lands whole in the prompt: a device that
records audio transcribes it first (`jarvis-api` skill) and sends the text.

## Choosing the right mechanism

| The need | Use |
|---|---|
| Something at a time, or repeatedly | a cron (`once: true` for a single later moment) |
| An outside system pushes events in | a webhook, its URL given to that system |
| Hand something to **another chat now**, so it acts with its own history | `POST /internal/conversations/<id>/messages` (CLAUDE.md, *Other chats*) — not a new webhook |
| A run should hand a payload to a self-contained processing step | a webhook with its own prompt, triggered by name with the payload |
| A new subject that deserves its own chat | `POST /internal/conversations` (CLAUDE.md) |
| Just tell the user | the notify tool (in `auto`; `chat` for another chat), or `POST /internal/notify` for a bare push |

Before creating, `GET` the list: a routine doing nearly the same thing may
already exist and only need its prompt or schedule changed.

## After a change

Confirm in one or two lines what it does and when, and offer to run it once now
(`…/trigger`) so they see a first result. Don't dump the API response unless
something failed.
