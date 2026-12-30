---
name: routines
description: Set up, change, list, run, pause or delete Jarvis routines — crons (on a schedule, including one-off reminders) and webhooks (run when a URL is called by n8n, a script, the Pebble, another routine). Use when the user mentions a cron, a reminder, "every morning", "remind me at", a scheduled or recurring task, a webhook, an HTTP trigger, an automation, or wants something to run on its own from this chat, and when an `<article data-jarvis="routine-report">` or `routine-thread` names a routine and the user wants to change, pause, re-target or delete it.
allowed-tools: Bash, Read, AskUserQuestion
---

# Routines — crons and webhooks

A **routine** is a prompt Jarvis runs without the user: on a schedule (**cron**)
or when its URL is called (**webhook**).

## The model, in four facts

1. **Each run is a fresh session** that remembers nothing of earlier runs or
   of the chat where it was set up. What earlier runs were sent and answered is
   in the routine's log: `GET /internal/runs?source_id=<id>&limit=20`, with
   `contains=<text>` to search it (an email's `messageId`, to tell whether it
   was already handled). That log, or a state file, is the routine's memory —
   never a conversation.
2. **It belongs to a chat**, never to a thread. Each run opens a **thread of its
   own** under that chat, unlisted while it works. A run with something for the
   user (a report, a question, a draft, a failure) shows as that thread, titled
   from its answer — make the first line the outcome. A run with nothing leaves
   only its line in the log; its thread is deleted. The routine itself is
   settings, not a conversation: on the Routines page, behind Routines in the
   chat's # list, and behind the chip in the title bar of a thread one of its
   runs opened. What you change through the API shows there at once.
3. **Unattached** (no chat) is only for a routine the user's own share starts,
   like a share target: it runs in a chat of its own, every run there.
4. **A chat filed under a topic** passes the topic's brief to every routine
   reporting into it.

**Notifications.** `notify` decides how the user hears about a run, attached or
not. Failures and questions get through in every mode.

| `notify` | In the UI | |
|---|---|---|
| `auto` (default) | Auto | the run calls the **notify tool** when something deserves attention, silent otherwise |
| `subscribe` | Always | a badge and a push every run |
| `unsubscribe` | Badge | a badge every run, no push |
| `silent` | Silent | nothing — for a routine whose work shows elsewhere (an app, a dashboard) |

In `auto` every run is told about the notify tool without you writing it
(`push: true` for a phone notification, `chat` to tell another chat such as a
dashboard it updated). The prompt only says **what counts** as worth reporting,
and as worth a push. Never ask a run for `[quiet]` / `[push: …]` markers: they
are ignored now.

## Choosing the right mechanism

| The need | Use |
|---|---|
| Something at a time, or repeatedly | a cron (`once: true` for a single later moment) |
| An outside system pushes events in | a webhook, its URL given to that system |
| Hand something to **another chat now**, so it acts with its own history | `POST /internal/conversations/<id>/messages` (CLAUDE.md, *Other chats*) — not a new webhook |
| A run should hand a payload to a self-contained processing step | a webhook with its own prompt, triggered by name with the payload |
| A new subject that deserves its own chat | `POST /internal/conversations` (CLAUDE.md) |
| Just tell the user | the notify tool (in `auto`; `chat` for another chat), or `POST /internal/notify` for a bare push |

## Setting one up

Keep it short and friendly: this is setup, not a project. `GET` the list first: a
routine doing nearly the same thing may only need its prompt or schedule changed.
Then find out, in as few turns as possible:

1. **What it does on each run.**
2. **When**: on a schedule (get the time and days, write the cron expression
   yourself) or when called.
3. **Which chat**: this one, unless the user names another.
4. **Notifications**: `auto`, unless the need says otherwise.

If the user's message already answers most of this, don't ask again: confirm in
one line and create. Otherwise ask with **AskUserQuestion**: one call, up to 4
questions, concrete options ("Every morning at 7", "Weekdays at 9", "Every hour",
"When called"). The user can always type their own answer.

**Write the prompt for the run, not for the user.** It must be self-contained:
what to check, where the context lives (a memory file, a CopyParty path), what
counts as worth saying, and what deserves a phone notification.

Afterwards, say in one or two lines what it does and when, and offer to run it
once now so they see a first result. Don't dump the API response unless something
failed. For a webhook, point the user to its link: in its settings, under Routines
in the chat's # list.

(The user can also start one alone, from the composer of an empty chat or a new
thread, with its "Every…" / "When called" pills.)

## Changing one

- In a chat a routine runs in, the `routine-thread` article holds its current
  settings, `id` included.
- In a thread one of its runs opened, `routine-report` gives only its name and
  `id`: find its settings in the two lists.
- From anywhere else, find it by name in the lists.

Ask what to change if the user hasn't said. Then `POST` only what changes, by
`id`, and confirm in one line. Rewrite a prompt whole. Delete only when asked
explicitly.

## API

Every call takes `-H "X-Internal-Secret: $INTERNAL_SECRET"` against `$BACKEND_URL`.
Crons and webhooks share the same shape; swap `crons` ↔ `webhooks`.

| | |
|---|---|
| List | `GET /internal/crons` · `GET /internal/webhooks` (webhooks include `token`) |
| Create / update | `POST /internal/crons` · `POST /internal/webhooks` — upsert, see below |
| Run now | `POST /internal/crons/<id or name>/trigger` · `POST /internal/webhooks/<id or name>/trigger` |
| Delete | `DELETE /internal/crons/<name>` · `DELETE /internal/webhooks/<name>` — by **name**; the threads its runs opened stay, and so does an unattached one's chat |
| Its log | `GET /internal/runs?source_id=<id>&limit=20` (`contains=` searches what each run was sent and answered) |

```bash
# Create
curl -s -X POST "$BACKEND_URL/internal/crons" \
  -H "Content-Type: application/json" -H "X-Internal-Secret: $INTERNAL_SECRET" \
  -d "$(python3 - <<'PY'
import json, os
print(json.dumps({
  "name": "surf-watch",
  "schedule": "0 7 * * *",                   # not for a webhook
  "prompt": open("/tmp/prompt.md").read(),   # write long prompts to a file first
  "conversation_id": os.environ["JARVIS_CONVERSATION_ID"],
}))
PY
)"

# Change
curl -s -X POST "$BACKEND_URL/internal/crons" \
  -H "Content-Type: application/json" -H "X-Internal-Secret: $INTERNAL_SECRET" \
  -d '{"id": "<id>", "schedule": "0 8 * * 1-5"}'
```

With `id` it updates that routine (the way to **rename** it); else by `name`, it
updates if one exists and creates otherwise. What you leave out of an update is
kept. The response is `{created|updated, cron|webhook: <row>}`.

| Field | | |
|---|---|---|
| `name` | create | short, kebab-case, unique per kind; also the name of an unattached one's chat |
| `prompt` | create | the run's instructions |
| `schedule` | cron, create | 5-field cron expression, in `$TZ` |
| `once` | cron | `true` = fires once then deletes itself — reminders, one-offs. Compute the time from `date` in `$TZ`; for "in 20 minutes", the exact minute, hour, day and month |
| `conversation_id` | | the chat to hang under. A thread's id means its chat, so `$JARVIS_CONVERSATION_ID` is right in a side chat or a run too. For another chat: `GET /internal/conversations?limit=50` (most recent first, with topics). Never the routine's own conversation. `null` detaches |
| `thread_id` | | unattached only, instead of `conversation_id`: an existing conversation to run in, such as this one. Ignored for a routine under a chat |
| `notify` | | `auto` \| `subscribe` \| `unsubscribe` \| `silent` |
| `enabled` | | `false` pauses without deleting, `true` resumes |
| `model` | | a model id; `null` = the instance default. Pin a cheap one for frequent, simple runs. Refused when no connected model access can run it |
| `effort` | | `high` = think hard; else the default |
| `user_message_key` | webhook | a payload field shown as the run's message in the thread (e.g. `message` for dictation) |
| `thread_per_fire` | webhook | unattached only: each call gets a thread under the routine's chat (under a chat, it always does) |

## Calling a webhook

From inside Jarvis (a chat, another routine), by name — no token needed:

```bash
curl -s -X POST "$BACKEND_URL/internal/webhooks/<name>/trigger" \
  -H "X-Internal-Secret: $INTERNAL_SECRET" -H "Content-Type: application/json" \
  -d @payload.json
```

Add `?show=1` when the user asked for the run ("forward this to …"): its thread
shows under its chat at once, so they can watch it work. Leave it off when a
routine hands an item over on its own.

From outside (n8n, a script, a device), with its `token`:

```
POST https://<jarvis public host>/api/hooks/<token>/trigger
```

No other auth — the token is the secret, so don't paste it anywhere public.
`POST …/<token>/cancel` stops a running run.

Either way:

- The body is JSON only (1 MB) and lands whole in the prompt, as `Webhook
  payload:`. A device that records audio transcribes it first (`jarvis-api`
  skill) and sends the text.
- `?sync=1` waits and returns the run's answer as `response` (what the Pebble
  uses); without it the call returns at once.
- When calls get a thread each, a `thread_key` field in the payload (an email's
  thread id, say) sends the call back into the thread that key opened and resumes
  its session: a reply in the same exchange is handled with what was said before.
  One thread per email, per order, per ticket.
