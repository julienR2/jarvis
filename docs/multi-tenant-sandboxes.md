# One stack, many people — Design Sketch

Status: proposal, not started. Written 2026-12-03.

Today every person runs a full Jarvis stack of their own: backend, engine,
frontend, stt, playwright, chromium, browser-mcp. This sketch moves to **one
shared control plane** that serves many people, with each person's agent in **a
sandbox of their own**. The same code stays self-hostable: self-hosting is
that stack with one tenant.

Selling it as a hosted service is a **separate, later decision** (Phase 3). The
phases before it are worth doing for a small invite-only group of friends and
family, and most of Phase 1 is worth doing even for a single user.

## Why

- **It doesn't scale to people.** A new person means a new stack: a new
  checkout, `.env`, compose project, deploy and update cycle. Seven containers
  stay up per person even when nobody is talking to Jarvis. The Whisper model
  and the browser load again in every instance.
- **The agent can't install what it needs.** The engine runs as `node` with no
  root (`engine/Dockerfile`). Asked to convert audio, it can't
  `apt-get install ffmpeg`. Fixing that by giving root to the engine would put
  root in the same box as the person's memory, workspace and credentials mirror.
- **No limits.** One heavy job (transcoding, a scraping loop, a runaway script)
  can take the whole host's CPU, RAM and disk.
- **Secrets sit next to the agent.** Provider tokens go into the agent's
  environment (`engine/src/shared.ts` `providerEnv`, `agentCredentials`).
  Connector values are fetched into its shell. `INTERNAL_SECRET` opens the whole
  `/internal` API. A prompt-injected page sees all of it.

Interface customisation by the agent (`frontend/src` mounted read-write,
self-edit, deploy) is being dropped as a product direction. That removes the
main reason the agent had to sit next to Jarvis's own source, and makes this
split much simpler.

## The pattern

Hosted agents generally run on the same shape (Claude Code on the web is the
reference we know best):

1. **A shared control plane.** One API, auth, database, scheduler and
   frontend for everyone. None of it runs user code.
2. **One sandbox per user**, created on demand, with root inside and hard
   CPU, RAM, PID and disk limits. Its disk persists, and its compute stops
   when idle.
3. **No secrets in the sandbox.** The LLM key is added by a gateway outside
   it, and connector credentials are added by a proxy outside it. A
   compromised sandbox has nothing to steal beyond its own user's files.
4. **Heavy shared services sit behind queues** (speech-to-text, models),
   shared and not duplicated.

## Target shape

```
                    ┌──────────────── control plane (shared) ────────────────┐
 browser / PWA ───► │ frontend (static)                                      │
 WhatsApp, mail ──► │ backend: auth, tenants, chats, crons, webhooks, apps   │
                    │ orchestrator (today's engine, minus the agent)         │
                    │ LLM gateway ── adds the user's own key, meters, caps   │
                    │ connector proxy ── adds connector credentials          │
                    │ sandbox manager ── the ONLY holder of the Docker socket│
                    │ stt (queue)                                            │
                    └───────────────┬────────────────────────────────────────┘
                                    │ start / exec / stop
             ┌──────────────────────┼──────────────────────┐
             ▼                      ▼                      ▼
      sandbox: alice         sandbox: bob           sandbox: …
      Claude CLI + Bash      root inside, apt/pip/npm free
      /home, workspace, memory, installed tools ── one persistent volume
      cpus / memory / pids / disk quota, egress via proxy, gVisor runtime
      browser profile of their own (when used)
```

### Where the agent loop runs: inside the sandbox

The Claude CLI runs **inside** the user's sandbox, as it does in Claude Code on
the web. Skills, Bash, files and auto-memory keep working as they do today, and
the agent sees one machine that is its own.

What reaches the sandbox is limited to:

- `ANTHROPIC_BASE_URL` pointing at the **gateway**, plus a short-lived
  **sandbox token**. The gateway maps the token to a tenant, adds that
  tenant's own key, records usage, and enforces caps. The engine already
  routes per model (`providerEnv`); this makes every route go through the
  gateway.
- The `/internal` API (or an MCP server on it), authenticated with the **same
  sandbox token**, scoped to that tenant. It replaces the global
  `INTERNAL_SECRET`, which currently grants every conversation, every
  connector's plaintext values and `/internal/restart`.
- Connectors **only through the proxy**. The `hide_values` connector proxy
  (`backend/src/routes/connectors.ts`) is already this pattern. It becomes the
  only way in, and `/internal/connectors/:id` stops returning values.

The orchestrator keeps what today's engine does around the CLI: the session map,
streaming, `canUseTool` prompts, reconnects. It stops spawning the CLI as a
local child and starts it **in the user's sandbox** through the sandbox manager.

### Sandboxes

| | Homelab (Phases 1–2) | Later (a VPS or more) |
|---|---|---|
| Isolation | Docker + gVisor (`runsc`) | Firecracker microVMs (self-run, or a provider built for agents: E2B, Daytona, Fly Machines, Modal) |
| Limits | `--cpus`, `--memory`, `--pids-limit` | the provider's plan |
| Disk | a volume per user with a quota (ZFS dataset or XFS project quota) | the provider's persistent disk |
| Lifecycle | stop after N idle minutes, start on the next message | pause/resume with memory kept |
| Network | egress through a proxy. LAN blocked by default, allowed per tenant (self-host) | same |

**One driver interface** (`local-docker` / `remote`) hides which one is used.
Self-hosting and hosting differ only in the driver and the tenant count.

**Installs persist because the disk does.** Packages go to the volume (tools
prefix, `$HOME`, pip and npm user dirs). For apt, the sandbox image
replays a recorded package list on start, or the root filesystem lives on the
volume. Either way, "convert this audio" leads to "installed ffmpeg (once)"
and then the answer.

The sandbox manager is the only service with the Docker socket. It is small,
takes typed requests (`start(tenant)`, `exec(tenant, …)`, `stop(tenant)`), and
never runs anything the agent wrote with host privileges.

### Data: one SQLite file per tenant

Every table except `users` and `api_keys` has no owner column, and no handler
filters by `req.user` (inventory below). Two ways to fix that:

- **Shared database, `tenant_id` everywhere**: add the column to ~15 tables
  and a filter to every query in ~2.7k lines of `conversations.ts` alone.
  Missing one filter means a cross-tenant leak, and it looks fine in tests.
- **A database per tenant** *(proposed)*: the auth hook resolves the tenant,
  and `db` resolves to that tenant's file through `AsyncLocalStorage`, so the
  module-level `db` import keeps working and most handlers don't change. The
  isolation is physical. Exporting, backing up and deleting a person is a file
  operation, and self-hosting is "your file".

Global state that stays global: accounts, tenants, sandbox records, billing
later. All of it goes in a small `control.db`.

Background jobs (crons, nightly dossier tidy, empty-chat cleanup, archives)
loop over tenants and enter each tenant's context.

## What we gain, what we lose

### Gains

- **Adding a person is creating an account**, not running a new stack.
- **One thing to deploy and upgrade.** Everyone gets fixes at once, and
  staging is one more tenant set, not one more machine.
- **Lighter.** One Whisper, one backend and one frontend, with sandboxes that
  sleep. An idle user costs disk, not RAM.
- **Real installs.** The agent is root in its own box: apt, pip, npm and
  binaries, persisted, with no request back to us.
- **Resource limits.** A runaway job hits its own cgroup and slows nobody
  else down.
- **Better security for everyone, us included.** Keys and connector tokens
  leave the agent's reach, `INTERNAL_SECRET` stops being one key to
  everything, and the agent no longer sits next to Jarvis's source.
- **A self-hosting story that matches hosting**: the same images, a tenant
  count of 1, and the local driver.
- **A path to selling it**, if ever wanted, without a rewrite.

### Losses and costs

- **A new class of bug: cross-tenant leaks.** Today a bug exposes your own
  data to yourself. After this, a bug can show a friend's email to another
  friend. Per-tenant databases and scoped tokens make it structural, but
  shared paths (uploads, apps, SSE, push) need the same care. See the
  inventory below.
- **A shared blast radius.** A bad deploy or a crash takes everyone down, not
  one person. Staging has to be real.
- **No more code forking per person.** Today anyone can patch their own
  instance. Afterwards customisation goes only through supported surfaces:
  skills, apps, settings, and later plugins.
- **Reaching the home LAN.** Today the agent reaches homelab services
  (self-hosted file servers, databases, SSH to devices) because it shares the
  host's network. In a sandbox, egress is filtered. That's fine for hosted
  users, but self-host and per-tenant allowlists have to bring it back
  deliberately.
- **More moving parts**: a sandbox manager, a gateway, a connector proxy,
  gVisor, quotas. Each one is small, but they are new.
- **Latency risk.** A stopped sandbox adds a start on top of today's cold
  start of the CLI (see below). It needs warm-up and keep-alive, which costs
  the RAM we were trying to save. This is a real trade-off to tune, not a
  solved problem.
- **Bring-your-own-key friction.** Getting an API key is a hurdle for
  non-technical people, and pay-as-you-go can cost a heavy user more than a
  subscription. Whether a person may plug their own Claude *subscription*
  token into a service someone else hosts needs checking against Anthropic's
  terms before it is offered.

## Who it is for (and what that asks of the interface)

The people using Jarvis today fall into a few profiles, and they pull the
interface toward simpler, not more powerful:

- **The cloud-power user.** Rarely opens the app; values that Jarvis "runs in
  the cloud" and does more than a plain chat assistant (transcription, file
  conversions). Needs: installs that just work, files in and out, nothing to
  configure.
- **The apps user.** Enjoys the small apps Jarvis builds. Needs: apps up front
  (a gallery, home-screen install, sharing), not buried in a chat.
- **The messaging-only user.** Not technical, wants the simplest thing, happy
  on WhatsApp. Receives things like a daily report. Needs: messaging as a
  first-class channel, ready-made automations ("every morning, send me…"),
  apps delivered as links in the thread.

What this means for the product:

- **Messaging as a channel, per tenant.** WhatsApp today is a personal skill
  tied to one number. Hosted, it becomes one shared business number that
  routes by sender phone to a tenant (plus email in, later).
- **A simple mode by default.** The engine already hides thinking, tool
  results and quiet tools, and the activity bubble keeps only prose. What
  still leaks through:
  - Intermediate assistant paragraphs ("Let me check X first…") render as
    full prose in the final answer (`frontend/src/components/MessageBubble.tsx`
    `buildGroups`, only the last chunk is deduplicated). Fold them into a
    collapsed "steps" line by default.
  - Live status shows raw tool labels (`playwright: browser navigate`). Map
    them to plain words ("Browsing the web", "Installing ffmpeg").
  - There is no setting for this: hiding is hard-coded. Add one toggle
    (simple / detailed), with simple as the default for new accounts.
- **Automation templates** instead of the cron editor for the people who
  won't open settings.

## Latency (to do before any of the above)

The slowness on simple questions most likely comes from **cold starts**, not
from the question. In rough order (to be measured, not assumed):

1. **Cold spawn + resume.** A session is reaped after 15 idle minutes
   (`ENGINE_IDLE_TTL_MS`, unset in compose) or evicted past 8 live sessions.
   The next message spawns a new CLI process, connects the MCP servers, and
   resumes the transcript (median ~300 KB, some up to 50 MB). The engine also
   reads the whole transcript synchronously first (`lastAnswerId`).
2. **Uncached prefill.** ~30k fixed tokens per session (61k via the gateway,
   which disables tool search), plus the history. That's cheap when the 1 h
   prompt cache is warm and slow when it isn't. See `docs/token-overhead.md`.
3. **Hidden thinking.** Opus thinks even at default effort, and thinking
   deltas are dropped, so it shows as dead time.
4. **MCP connection at spawn** (playwright, chromium, and One via `npx -y`
   when enabled). Whether the CLI waits for them before the first call is
   unknown.

Next steps:

- **Measure first.** Log time-to-first-token per turn, split into cold vs
  warm, with `cache_creation` vs `cache_read` tokens (`recordUsage` already
  has them).
- **Show it's working.** A visible "Thinking…" state as soon as thinking
  starts, so dead time reads as progress.
- **Pre-warm** the session when a chat is opened or typing starts. Nothing
  does that today.
- **Trim the fixed prompt** per `docs/token-overhead.md` (−26% on Anthropic,
  −52% via the gateway).
- **Read the transcript tail asynchronously**, not the whole file in sync.

In the multi-tenant shape this becomes a policy: how long a sandbox and its
CLI stay warm after a message, per plan.

## Phases

**Phase 0: now, on today's stacks.** Latency measurement and quick wins, simple
mode in the interface. These are independent of everything else and help every
user today.

**Phase 1: the sandbox split, still one person per stack.** Sandbox manager
(local Docker + gVisor), the agent in its own sandbox with root and limits,
LLM gateway, connectors through the proxy only, a scoped sandbox token
instead of `INTERNAL_SECRET` in the agent's environment, and the self-edit
mount removed. This fixes installs and hardens every existing instance. It
also builds the seam Phase 2 needs.

**Phase 2: one control plane, invite-only.** Tenants, a database per tenant,
per-tenant paths, push, SSE, apps origin and browser. Sign-up by invitation.
Move the existing instances onto it. Staging = the self-hosted instance;
prod and staging can share the homelab at first, as two compose projects.

**Phase 3: hosted service (separate, later).** Public sign-up, plans,
quotas, metering per bring-your-own key, a managed sandbox provider once off
the homelab, terms and liability. This needs its own decision.

## Inventory: what assumes one user today

From a read of the code at the time of writing. Line numbers will drift.

### Data and auth
- No owner column on `conversations`, `messages`, `sections`, `crons`,
  `webhooks`, `runs`, `run_triggers`, `share_targets`, `conversation_tabs`,
  `section_docs`, `dossiers*`, `connectors`, `push_subscriptions`
  (`backend/src/db.ts`, `push.ts`).
- One DB file (`config.ts` `dbPath`), opened as a module singleton
  (`db.ts`). Migrations use one `user_version`.
- First-run setup gates on `userCount() == 0`. One account, no sign-up
  (`routes/auth.ts`). `ADMIN_EMAIL` and `ADMIN_PASSWORD` seed one admin.
- The JWT carries `{id, email}` and `verifySession` checks the user exists,
  but **handlers never filter by `req.user`**.
- Any valid token opens: all uploads, the global SSE bus (`sse.ts`
  `emitGlobalEvent`), every app, and every connector's proxy.
- Settings are global in `secrets.json`: default provider and model, local
  LLM, the Claude OAuth token, gateway key, One key, timezone (used by crons,
  dossier tidy, dates in prompts).
- Webhook tokens and share tokens resolve globally, with no owner.

### Filesystem
- `WORKSPACE_DIR=/jarvis/agent/workspace` and `CLAUDE_CONFIG_DIR=/jarvis/agent`
  are hard-coded as defaults. Literal `/jarvis/agent/workspace` rewrites appear
  in `dossiers.ts`, `topics.ts`, `routes/internal.ts`, `tabs.ts`, and in
  `agent/CLAUDE.md`'s file-link instructions.
- Uploads, private uploads, apps, dossier memory, archives: one tree each.
  Uploads are already keyed by conversation.
- One set of Claude CLI state: transcripts, sessions, shell snapshots,
  auto-memory, `CLAUDE.local.md`.
- Repo coupling: `JARVIS_REPO_DIR`, `frontend/src` read-write, self-edit,
  `/internal/restart`. All of it goes away.

### Secrets
- `secrets.json` + the engine mirror `credentials.json`, mounted at
  `/run/jarvis`.
- Provider tokens are put in the agent's env (`providerEnv`,
  `agentCredentials`; the gateway key is set even on Anthropic turns). The One
  key goes into an MCP child env and a temp file.
- `INTERNAL_SECRET` is one global value with three jobs: backend→engine
  bearer, `/internal` auth, and the agent's credential. It grants everything.
- Connector values are stored in plaintext, one global set, and
  `/internal/connectors/:id` returns them to the agent's shell.
- One VAPID keypair. `sendPushToAll` goes to every device.

### Engine and scheduling
- One global session map keyed by conversation id. A cap of 8 and a 15-minute
  TTL, shared across everything.
- `/status`, `/restart`, `/recycle` act on all sessions. `/recycle` follows
  any credential change.
- One `ENGINE_URL`, no routing. Crons scheduled in-process with one
  timezone. Runs, webhooks and nightly jobs over the whole database.

### Shared services
- **stt**: shareable. Dictation ids need an owner check.
- **Playwright MCP**: `--isolated` contexts, but one shared `/uploads` output.
- **Headful Chromium**: **one persistent profile** with logins and cookies,
  shared by the agent and the person. It must become per user.
- **Apps origin** is baked into the frontend build: one host and one apps
  directory. It needs a per-tenant origin or path (origin isolation between
  tenants' apps).
- Personal integrations (messaging bridges, mail triggers, SSH to devices)
  live as untracked personal skills and connectors. They belong in a
  per-tenant layer, not the product.

### Agent config
- `agent/CLAUDE.md`, `settings.json`, `mcp.json`, `rules/` are one copy for
  everyone. That's fine as the product default; per-tenant additions go in the
  tenant's volume.
- `agent/skills/` mixes built-ins and personal skills. `/internal/skills`
  writes to that one directory. It becomes the tenant's own skills dir.
- `allowedTools` is fixed and `settingSources` unset, so instance-wide sources
  load for every session.

### Already pointing the right way
- `users` with ids, JWTs with `id`, one auth choke point (`app.authenticate`).
- `api_keys` already scoped by `user_id`.
- Per-conversation share and app tokens: a model for scoped sandbox tokens.
- The `hide_values` connector proxy: the model for "credentials never reach
  the agent".
- `agent/data` hidden from the engine by tmpfs, with a curated credentials
  mirror: the backend/agent split is half-done.
- `private.ts` already filters what `/internal` returns, so `/internal` can
  scope.
- Credentials are read fresh on each spawn, and `sess.envVars` exists, so a
  per-tenant gateway URL and token can be swapped in at spawn.

## Open questions

- gVisor on the homelab kernel: compatibility with Chromium and ffmpeg inside
  the sandbox (both are known to work, but it needs checking on the real
  host).
- apt persistence: replaying a package list on start, or a root filesystem on
  the volume?
- Browser: one per sandbox (heavy), or a pool of per-tenant persistent
  contexts?
- Keep-warm policy vs RAM budget per tenant.
- Bring-your-own-key: API key only, or also a person's own Claude
  subscription token (terms to check)?
- How a self-hosted single tenant opts back into LAN access and host
  integrations.
