---
name: apps
description: Build apps that live beside a chat — dashboards, games, tools, experiments, small sites or pages to share — as HTML/CSS/JS in the chat's side pane, and show documents (a spec, a plan, a report, a PDF) or links there as tabs. Use when the user asks for an app, a dashboard, a widget, a game, a visualization, a page or site, or "something I can open/click", when a dossier or project would be easier to follow as a dashboard, and when a document you wrote is the deliverable and belongs beside the chat.
allowed-tools: Bash, Read, Write, Edit
---

# Apps and the side pane

A chat has a **side pane**. It can hold the chat's **app** — a folder of static
HTML/CSS/JS served in a frame — and **tabs**: documents rendered beside the chat,
and links. On desktop it sits next to the chat (the Chat / App toggle in the
title bar); on the phone it is a full-screen view of its own.

An app often becomes the chat's front door: Finances, Todos, a dossier's
dashboard are opened for the app, and the chat is where it gets changed.

## What an app is good for

- **Dashboards** over data you can fetch or compute: a dossier's state (dates,
  amounts, what is waiting on whom), finances, a project's progress.
- **Tools** the user comes back to: a todo list, bookmarks, a scratchpad, a drive browser.
- **Games and experiments**: anything playable or explorable.
- **Pages to share**: a memorial site, a photo story, a trip plan — the share
  link opens it with no account.

Offer one when the user keeps asking the same question of the same data, or a
dossier has grown past what a chat can show at a glance. Don't build one for a
single answer; a table in the chat is enough.

## Creating and updating an app

```bash
# 1. Register: gives the chat an app, or finds the one it has. Answers
#    {conversation_id, app_path, path}: `path` is the folder to write in.
curl -s -X POST "$BACKEND_URL/internal/apps" -H "X-Internal-Secret: $INTERNAL_SECRET" \
  -H 'Content-Type: application/json' -d "{\"conversation_id\":\"$JARVIS_CONVERSATION_ID\"}"

# 2. Write index.html (required) and whatever else, into that folder

# 3. Refresh the preview — after every write
curl -s -X POST "$BACKEND_URL/internal/apps/$JARVIS_CONVERSATION_ID/notify" -H "X-Internal-Secret: $INTERNAL_SECRET"
```

**An app belongs to a chat at the top.** In a side chat, the app is its
chat's: registering from a side chat gives the chat an app (or finds the one it
already has — a chat has one app), and it shows in the chat's side pane as a
tab beside the side chat. Refresh, badge and delete with the side chat's id act
on that same app. So a side chat is a good place to work on its chat's app;
it never has an app of its own.

The app a conversation works on is `app` in
`GET /internal/conversations/$JARVIS_CONVERSATION_ID` (`{conversation_id,
app_path}`, null when there is none). Its folder is `apps/<slug>`: most slugs
are the chat's id, some older ones a name (`apps/todos`, `apps/drive`). Edit
the one it points at.

**Delete** only when asked: `DELETE /internal/apps/$JARVIS_CONVERSATION_ID` archives
the folder to `apps-archive/` (recoverable) and turns the chat back into a plain chat.

## How to build it

- **Static only.** The backend serves the folder's files and nothing else: no
  server code, no routes, no ports. For React and libraries, use ES modules from
  a CDN (`<script type="importmap">` with `https://esm.sh/react@18`, …).
- **Data in a file, refreshed by a routine.** Fetch or compute it ahead of time
  into `data.json` beside `index.html` (a small `generate.py` in the folder is the
  usual shape), and load it client-side. When it must stay fresh, a cron in the
  `routines` skill re-runs the generator and calls notify. For a dossier, the
  run that updates the dossier updates its dashboard too.
- **Built for both sizes**: a ~40%-wide pane beside the chat on desktop, the
  whole screen on a phone. Test the narrow layout first.
- **Keep the folder light.** It is served whole, and archived whole on delete.
  Photos, videos and archives belong on the drive (CopyParty), loaded through the
  connector proxy below — not copied in by the hundred megabytes.
- **Progress worth keeping** (scores, a save, settings that should follow the
  person to their phone) goes to the app's saved state, not `localStorage`:
  `fetch('state')` → `{ at, state }` (`state` is `null` until something is
  saved), and `fetch('state', { method: 'PUT', headers: { 'Content-Type':
  'application/json' }, body: JSON.stringify({ state }) })` replaces it. One
  JSON value per app, 512 KB at most; the app's own link is its credential.
- `localStorage` is shared with the Jarvis UI: prefix every key with the app's
  name (`todos-filter`, never `filter`), and **never read `token`** — that is
  the user's whole account session.

## Reaching data and Jarvis from an app

**A connector** (CopyParty, any service with a proxy configured): through
`/api/connectors/<id>/proxy/…`, authenticated with the app's own token, which is
in the URL the app is opened with. It can proxy through connectors and nothing
else, and the user can rotate it per app.

```js
const APP_TOKEN = new URLSearchParams(location.search).get('token') || ''
const auth = () => (APP_TOKEN ? { Authorization: `Bearer ${APP_TOKEN}` } : {})
const res = await fetch('/api/connectors/copyparty/proxy/notes/', { headers: auth() })   // GET, PUT, POST, DELETE
```

**Jarvis itself**, through `window.jarvis` — present in every app page, nothing
to include:

```js
if (jarvis.available) {                                    // false when opened alone (a share link)
  await jarvis.send('Add milk to the list')                // posts into the chat as the user; the chat answers
  const n = await jarvis.ask('How many invoices are unpaid? Reply with a number')   // one-off, stays out of the chat
  await jarvis.prefill({ quote: emailText, text: '' })     // stages a message the user finishes and sends themselves
  await jarvis.run('evenings-note', { note })               // fire a routine of this chat ({sync: true} waits for its answer)
  await jarvis.openDoc('/jarvis/agent/workspace/memory/dossier/state.md')           // a tab beside the chat
  const threadId = await jarvis.openThread({ quote: itemText, text: '' })   // a side chat about this item; its id once the user sends, null if closed
  await jarvis.openConversation(threadId)                  // open it again later (a side chat beside the app, another chat in its place)
  const { conversationId, title, topicId } = await jarvis.context()
  const stop = jarvis.onMessage(({ id, text }) => render(text))   // each answer that finishes in the chat
  await jarvis.setBadge(unhandled.length)                  // the count on the chat; null or 0 clears it
  const words = await jarvis.transcribe(blob)              // a recording (Blob/File) → its transcript
}
```

- `send` is for what should happen *in the conversation* (a request the user
  could have typed: the chat runs a full turn, with its history). `ask` is for
  what the app needs back (a number, a JSON blob, a sentence to display): a
  fresh session that can read the chat and use tools, whose answer never shows
  in the chat. Ask for an exact format and parse it.
- `prefill` is for "ask Jarvis about this" buttons: the user writes the
  question. `quote` shows above the composer like a reply-to passage and is
  sent with the message as context (the item itself: the email, the record —
  up to 8000 characters); `text` goes into the input, under anything already
  typed. The chat comes into view (a phone switches to it, a desktop with the
  chat hidden shows it beside the app) with the cursor in the input. Nothing
  is sent. Either field may be left out, not both.
- `openThread` is `prefill` in a side chat of its own: for "discuss this"
  on one item of many (a subject, an email, a task), so each keeps its own
  conversation instead of all piling into the chat. The new side chat opens
  beside the app (on a phone, over it), `quote` above its input, `text` in it.
  Nothing exists until the user sends; the promise then resolves with the side
  chat's id — store it on the item, and next time call
  `openConversation(id)` instead of opening another. It resolves `null` if
  the user closes it unsent. `{ text, quote, send: true }` starts it at once
  with `text` as the first message (the side chat answers) and resolves with
  its id straight away. A side chat is titled from its first exchange.
- `transcribe(audio)` turns a recording into text with Jarvis's own
  speech-to-text — the engine behind the chat's voice input. Record with
  `MediaRecorder` (webm/opus) or pass any audio File the user picked; any
  format ffmpeg reads. Resolves with the transcript; rejects with
  `No speech detected` on silence (treat that as "nothing heard"). Use it
  for any voice feature in an app: no key, no connector to set up.
- `openConversation(id)` opens a conversation inside Jarvis (never a browser
  tab): a side chat of this chat beside the app, any other chat in place of
  this one. It rejects for an id that doesn't exist (deleted).
- `setBadge` is for an app with a count that matters — mail still to deal
  with, tasks due today. It shows on the chat in the sidebar in place of its
  unread replies, stays while the user is in the chat, and goes into the total
  on the installed app's icon. Set it whenever the number changes; leave it
  unset when the app has nothing to count. The app only runs while it is open,
  so when a routine changes the data, the routine sets the badge too:
  `curl -s -X PUT "$BACKEND_URL/internal/apps/<chat id>/badge" -H "X-Internal-Secret: $INTERNAL_SECRET" -H 'Content-Type: application/json' -d '{"count": 6}'`
  (`{"count": null}` clears it). Use the app's chat id, not the routine's own.
- `run` is for an app with its own automation — a webhook with a narrow prompt
  that hangs under the app's chat (create it with `conversation_id` set to the
  chat). Only routines attached to the app's own chat can be run.
- The bridge answers with the user's session from the page around the app; the
  app holds no credential. Opened on its own (a share link) there is no bridge:
  check `jarvis.available` and degrade (read-only view, hide the buttons).
- Older apps call a webhook with its token written in their source; anyone
  holding the share link can read that token. Prefer the bridge, and move such
  an app over when you touch it.

**Shares from the phone**: an app that handles `jarvis:share-intent` messages
is offered in the share sheet, and receives what was shared:

```js
window.addEventListener('message', (e) => {
  if (e.data?.type !== 'jarvis:share-intent') return
  const { title, text, url, files } = e.data   // files: [{ name, type, dataUrl }]
})
```

Jarvis looks for the literal string `jarvis:share-intent` in the app's code to
decide; keep it written out. Give visual feedback when a share lands.

## Documents and links as tabs

When a document you wrote **is the deliverable** — a spec, a plan, a report, a
draft you will iterate on together — open it beside the chat rather than pasting
it into the answer:

```bash
curl -s -X POST "$BACKEND_URL/internal/conversations/$JARVIS_CONVERSATION_ID/tabs" \
  -H "X-Internal-Secret: $INTERNAL_SECRET" -H 'Content-Type: application/json' \
  -d '{"path": "/jarvis/agent/workspace/uploads/<conversation-id>/spec.md"}'
#  or {"url": "https://…"} for a page;  "title": "…" to name the tab;  "pin": true to keep it
```

- The tab **points at the file**; it does not copy it. Keep editing the file with
  your usual tools: the pane re-renders on every save, while the user watches.
- Unpinned, it is the chat's **temporary tab**, replaced by the next one you open.
  That is the default: open freely, nothing piles up. `pin: true` only for a
  document the chat will live with (the dossier's state, the project spec); the
  user can pin or close any tab themselves.
- **Where the file lives decides who sees it**: in the chat's uploads folder it
  is this chat's; under `$WORKSPACE_DIR/memory/…` or in the repo (`/jarvis/docs/…`)
  any chat can open the same one.
- **A document a whole topic works from** (the dossier's state, the project
  spec) is pinned to the topic instead: a tab in every chat of it, listed on the
  topic page and in the topic's context — `topic` skill.
- Renders: Markdown (`.md`), text (`.txt .csv .json .yml .log`), PDF, HTML
  (sandboxed, no scripts — interactive pages are apps), images. Up to 5 MB. Paths
  under the workspace or the repo, not `agent/` outside the workspace.
- On the phone the tab opens but the view stays on the chat, so **also link the
  file in your answer** (`[spec.md](/jarvis/agent/workspace/uploads/<id>/spec.md)`):
  a tap on such a link opens it in the pane, on any device.
- Not for: a short answer, a file the user only needs to download, every file
  you touch along the way.

`GET …/tabs` lists a chat's tabs; `DELETE …/tabs/<tab id>` closes one.

A **link tab** frames a web page beside the chat. Many sites refuse to be
framed; the pane then offers to open it in a new browser tab. Use it for a page
the user works with alongside the chat (a dashboard, a doc, a map), not for every
URL you cite.
