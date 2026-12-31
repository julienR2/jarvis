<p align="center">
  <img src="docs/jarvis_wave.gif" alt="Jarvis" width="120">
</p>

<h1 align="center">Jarvis</h1>

<p align="center"><strong>A self-hosted AI assistant with a machine of its own.</strong></p>

<p align="center">
  <img src="https://img.shields.io/badge/license-MIT-blue" alt="MIT license">
  <img src="https://img.shields.io/badge/deploy-docker%20compose-2496ED" alt="Docker Compose">
  <img src="https://img.shields.io/badge/TypeScript-3178C6" alt="TypeScript">
  <img src="https://img.shields.io/badge/engine-Claude%20Code%20CLI-D97757" alt="Claude Code CLI">
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: light)" srcset="docs/demo-light.gif">
    <img src="docs/demo.gif" alt="A tour of Jarvis: home, chat, generated apps, connectors, crons and models" width="760">
  </picture>
</p>

Jarvis is a web chat interface backed by the [Claude Code CLI](https://docs.anthropic.com/en/docs/claude-code). What separates it from other chat wrappers: **the assistant has a machine of its own, and makes itself useful there.** Ask it for something recurring and it sets up the routine; for a tool and it builds you a small app; for a service and it uses the connector — skills, routines, apps and memory are yours, and grow as you use it.

The product itself stays fixed and reviewable: the assistant does not rewrite Jarvis. You shape it by talking to it, not by forking it.

## Why it's different

- **It builds what it lacks.** Ask for a tool and it writes the app; for a habit and it sets up the routine; for a method and it keeps it as a skill.
- **It runs without you.** Crons and webhooks fire the agent on a schedule or an HTTP call, and what they find lands in a thread under your chat. Your assistant keeps working while you sleep.
- **It reaches your things.** Connectors let the agent use Gmail, GitHub, Slack, Linear, whatever you add, with no code and no restart. For most of them it never sees the credential itself.

## Features

| | |
|---|---|
| **An account each** | Invite people by link. Each account has containers, data and model keys of its own. |
| **Apps** | Interactive HTML/CSS/JS apps rendered in a split pane beside the chat — dashboards, tools, visualizations, games. |
| **Connectors** | Gmail, GitHub, Slack, Linear and more from the UI. Or a custom connector with just a name and env var fields. |
| **Cron jobs** | Scheduled prompts that report under the chat they belong to. "Summarize my inbox at 7am" — the agent writes the cron itself. |
| **Webhooks** | HTTP endpoints that trigger the agent with arbitrary payloads. Pairs well with n8n, Home Assistant, iOS Shortcuts. |
| **Skills** | Markdown instruction sets that auto-activate on context. The agent can write new skills for itself. |
| **Browser** | A real Chromium the agent drives through Playwright, for sites that need clicking rather than fetching. |
| **Voice input** | Audio streamed while you speak to a bundled speech model (Parakeet), transcribed by the time you stop, and injected into the conversation. |
| **Sharing** | Send someone a link to an app. No account needed on their side. |
| **API keys** | One header, and a script talks to the same API the web UI does — list chats, send a message, read the stream. |
| **Any model** | Claude by default, or any OpenRouter model that can run the agent. Both providers live at once. |
| **Mobile PWA** | Installable and responsive, with push notifications and share-target support. |

## A closer look

### Apps

Ask Jarvis to build a tool, game, or visualization — it writes the HTML/CSS/JS and renders it in a split pane next to the chat.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: light)" srcset="docs/screenshot-app-light.png">
    <img src="docs/screenshot-app.png" alt="App split view — a weather app the agent built, next to the chat" width="700">
  </picture>
</p>

### Connectors

Plug in third-party services from the UI. Built-in connectors for Gmail, GitHub, Slack, Linear, and ElevenLabs. Create custom ones with just a name and a set of env var fields — no code, no restart.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: light)" srcset="docs/screenshot-connectors-light.png">
    <img src="docs/screenshot-connectors.png" alt="Connectors settings page" width="700">
  </picture>
</p>

### Cron jobs & webhooks

Schedule prompts on any cron expression. Expose HTTP endpoints that trigger the agent with arbitrary payloads.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: light)" srcset="docs/screenshot-crons-light.png">
    <img src="docs/screenshot-crons.png" alt="Routines page: crons and webhooks in one list, each with its last result" width="340">
  </picture>
  <picture>
    <source media="(prefers-color-scheme: light)" srcset="docs/screenshot-webhooks-light.png">
    <img src="docs/screenshot-webhooks.png" alt="A webhook's settings: the link that triggers it, and what the agent is asked" width="340">
  </picture>
</p>

### Browser

Some things can't be fetched, they have to be clicked — a site behind a login, a flow with no API. Jarvis ships a headless Chromium the agent drives over the Playwright MCP server, available to every conversation with no setup.

Headless has a limit: it can't solve a captcha or take a login you'd rather type yourself. For that each account has a second browser, in Settings → Browser, that you can watch and take over, handing control back when you're done.

### Images and video

Ask for a picture and you get one: the `media` skill calls the gateway's image
endpoint and drops the result into the conversation. Video works the same way.
Both need an OpenRouter key in Capabilities → Models — the chat model itself
cannot draw.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: light)" srcset="docs/screenshot-image-light.png">
    <img src="docs/screenshot-image.png" alt="A generated pixel art image in the conversation" width="700">
  </picture>
</p>

### Sharing

A generated app has a link you can send. The other person needs no account, and sees nothing of yours but the app. The app itself can use your connectors, so treat its link as you would what it can do. Replacing a link revokes the old one.

### API keys

Settings → General mints long-lived keys for the HTTP API. There is no separate
integration API to learn: a key authenticates the same endpoints the web
interface calls, so anything you can do in the UI, a script can do with one
header.

```bash
curl https://your-jarvis/api/conversations \
  -H "Authorization: Bearer jarvis_sk_..."

curl -X POST https://your-jarvis/api/conversations/<id>/messages \
  -H "Authorization: Bearer jarvis_sk_..." \
  -H "Content-Type: application/json" \
  -d '{"content": "What is on my calendar today?"}'
```

A key carries full account access and never expires — it is stored only as a
hash and shown once, at creation. It cannot mint or revoke keys, so a leaked one
can be cut off from the UI without it minting a replacement first.

## Quick Start

Requires a Linux host with systemd, Docker Engine 28+ with Compose v2.24+, Node 22+ and git, and a user with uid 1000 who may use Docker. An idle account uses about 850 MB of memory.

```bash
git clone https://github.com/julienR2/jarvis.git
cd jarvis
scripts/install.sh
```

It builds the images, starts everything, and ends with the address to open (`http://localhost:5173` by default) and a **setup code**. If it stops on the way, fix what it says and run it again. [docs/accounts.md](docs/accounts.md#turning-it-on) explains each step.

The first visit asks for the code to create your account, which is the admin, then for a model: a Claude subscription, a Claude API key or an OpenRouter key. The code is there so an instance reachable from the internet before you've finished setting it up can't be claimed by someone else. Until the first account exists, the router prints a new one at each start:

```bash
docker compose logs accounts-router | grep setup
```

Your model credentials aren't frozen at setup: Capabilities → Models changes them at any time. Each is verified before it's saved, and takes effect on your next message without a restart. If you go the OpenRouter route, read [Models and providers](#models-and-providers) first — not every model can run the agent.

The script writes the few lines `.env` needs. [`.env.example`](.env.example) lists the others you can set, such as the time zone your routines run in (`TZ`, UTC by default).

An older install, from when Jarvis was a single `backend` and `engine`, cannot be updated in place. Keep it at its commit, and [move it into an account](docs/accounts.md#moving-an-older-install-in) of a new one.

## Guardrails

An agent with a shell that nobody watches needs limits that don't depend on its good behaviour. Here is what makes it workable:

- **It can't change Jarvis.** Its container has its workspace and memory, and reads the code that runs it. The rest of the source, the database and Docker are not there. New code goes live only when a person runs `scripts/ship.sh` on the host.
- **It can't reach your login.** The keys that sign sessions are not in its container.
- **It uses keys it doesn't hold.** Model keys and most connector secrets are put on its requests outside its container, and only towards their own service. Some secrets can't work that way, and stay readable: mail, website logins, SSH.
- **It reaches public addresses only.** Not the host, your local network, or another account.
- **Nothing is exposed by accident.** Published ports bind to localhost. What reaches the internet is whatever you deliberately put a reverse proxy in front of.

## Security

Worth being plain about, because Jarvis is unusual: it is an agent with a shell, and the use of your accounts elsewhere.

- **One person per account.** Each account has its own containers, database and secrets, and does not see the others. An admin can invite people and delete accounts, not read their conversations. Whoever runs the host can read everything.
- **The agent runs unattended.** It executes commands without prompting for approval, because a cron firing at 7am has nobody to ask. Whatever the agent can use, a sufficiently convincing web page or email it reads can also use. Give it credentials scoped to what it actually needs.
- **First run is claimed with a code.** Creating the first account requires a setup code printed in the router's log, so an instance that is reachable before you have configured it can't be taken over by whoever finds it.
- **API keys are hashed and can't escalate.** Keys are stored as SHA-256, shown once, and refused on the key-management endpoints — revoking a leaked key is final.
- **Secrets are generated, never defaulted.** Each account's JWT and internal secrets are random, made at its first start and stored outside git. There are no default credentials.

Found a vulnerability? See [SECURITY.md](SECURITY.md).

## Models and providers

Capabilities → Models holds the agent's providers: Claude, through a subscription
or an API key, and OpenRouter. Either can be the default for new chats, each
carries its own starting model, and a key is tested before it is saved. With both
a Claude subscription and a Claude API key, the subscription is used.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: light)" srcset="docs/screenshot-connection-light.png">
    <img src="docs/screenshot-connection.png" alt="Models settings — Claude subscription and OpenRouter, each with its own default model" width="700">
  </picture>
</p>

Both providers are configured at once, and the **shape of the model id decides where a message goes**: a namespaced id (`openai/gpt-5.6`) goes to OpenRouter, a bare one (`claude-opus-5`) to Anthropic. That is per-conversation, so a chat on GPT and a chat on Claude can run side by side. The engine and the model picker apply the same rule, so they cannot disagree.

If you point Jarvis at OpenRouter, the model list is filtered, and **the interesting-looking model you wanted may not be there**. To run the agent, a text model must:

- **support tool calling** — every turn may reach for Bash, Read or Edit, so a model without tools cannot complete a single turn;
- **accept `max_tokens`** — the Messages API requires it;
- **have a context window of at least 32k** — the smallest real Jarvis turn measured here is around 36k once the system prompt and skills are counted, so a 4k or 8k window cannot hold one.

Image and video models are exempt from all three. They are never asked to run the agent — they are called directly at `/v1/images` or `/v1/videos` with your message as the prompt — so filtering them on tool support would hide every image model there is.

**Audio generation is not wired up yet.** Audio models are listed and selectable, but picking one and asking for a sound fails with "audio generation isn't supported yet" — the generation path handles image and video only. Listed because the catalogue reports them honestly; unimplemented because the endpoint shape hasn't been confirmed.

Two further caveats worth setting expectations on:

- OpenRouter's own Claude Code guide warns that it "may not work correctly with other providers". Jarvis does not change that. Non-Anthropic models work, but treat tool-heavy and subagent-heavy work as the part to check first on a model you have not tried.
- **Switching provider mid-conversation loses the CLI's context carry-over.** Jarvis keeps its own transcript, so nothing disappears from the screen, but the underlying CLI starts fresh — a transcript belongs to the provider that produced it.

## Deploying it somewhere

Jarvis runs from a **git checkout, not a published image**. Deploying it means cloning the repo on a host you have a shell on, and running `scripts/install.sh` there.

A managed Docker platform (Coolify, Dokploy, Portainer) is not enough by itself. Accounts are started by a small process on the host, [the launcher](docs/accounts.md#how-an-account-starts), because the router, which faces the internet, must not have access to Docker. Such a platform only runs containers.

- **A reverse proxy with TLS** goes in front of the frontend, port 5173. Ports bind to `127.0.0.1` by default. If your proxy is on another machine, set `BIND_ADDR` in `.env`, and make sure only the proxy can reach the port.
- **`ROUTER_APPS_DOMAIN`** puts generated apps on hostnames of their own, away from the interface. Set it before you invite anyone: [how](docs/accounts.md#apps-on-a-hostname-per-account).

Accounts' data is not in the checkout. It is in `~/.local/state/jarvis-accounts`, one directory per account, and nothing backs it up for you: see [SECURITY.md](SECURITY.md#deployment-advice).

Upgrades are `git pull`, then `scripts/ship.sh`. It checks and builds the new code, then restarts the accounts if it changes what they run, which ends the conversations running in them. It says so when something is left to do by hand. Database migrations run when an account starts.

## Architecture

```
jarvis/
├── frontend/         React SPA (chat, settings, connectors, app preview)
├── router/           Sends each request to its account's backend
├── backend/          Fastify API + SSE streaming + cron scheduler
├── engine/           Owns the Claude CLI subprocess lifecycle
├── stt/              Speech-to-text
├── agent/            Claude config: system prompt, skills, rules
├── accounts/         An account's containers, and what starts them
├── docker-compose.yml, docker-compose.accounts.yml
└── scripts/          install.sh, ship.sh
```

Shared by everyone. Only the frontend publishes a port:

| Service | Description |
|---------|-------------|
| frontend | Web UI, on port 5173 |
| accounts-router | Sign-up, sign-in, and which account a request is for |
| stt | Speech-to-text (Parakeet, streamed while you speak) |

One set per account, on a network of its own:

| Service | Description |
|---------|-------------|
| acct-backend | REST API + SSE streaming, database, routines |
| engine | Owns the Claude CLI process: where the agent runs |
| playwright | Headless Chromium the agent drives via MCP |
| chromium, browser-mcp | The browser of Settings → Browser, which the agent drives too |
| gateway | Holds the model keys, and puts them on the engine's calls |
| egress | The only way out: public addresses only, connector secrets put in on the way |

- **Backend**: Fastify 5, better-sqlite3 (WAL mode), TypeScript
- **Frontend**: React 19, Vite, Tailwind CSS 4, TypeScript
- **AI engine**: Claude Code CLI spawned as a subprocess per conversation, streaming JSON events to the browser over SSE
- **Infrastructure**: Docker Compose, Node 25

## Make It Yours

The point of Jarvis is that it adapts to you. A few ways in:

**Add connectors from the UI.** Capabilities → Connectors. Built-in options include Gmail, GitHub, Slack, Linear, and others. Credentials are stored in the account's SQLite database — no `.env` changes, no restarts. The agent gets a placeholder where it can, and the real value goes on the request outside its container ([which, and the exceptions](docs/accounts.md#connector-secrets)).

**Create custom connectors.** Give it a name and a set of environment variable fields. That is it — no code required. If Jarvis does not know the service, you approve the hosts its secret may go to.

**Write skills.** Skills are Markdown files, `<name>/SKILL.md`. The shipped ones are in `agent/skills/`, yours in your account. Each describes a capability — when to use it, what tools to call, what APIs to hit. Claude reads the relevant skill automatically based on conversation context. You can also ask Claude to write skills for itself: "create a skill that queries my Notion database."

**Change Jarvis itself from your editor.** The assistant does not edit its own source. Work on the repo with the tools you'd use for any project, then `scripts/ship.sh` typechecks, runs the e2e suite, builds and restarts.

## Stack

TypeScript throughout. Node 25, Fastify 5, React 19, better-sqlite3, Vite, Tailwind CSS 4, Docker Compose. The AI engine is the [Claude Code CLI](https://docs.anthropic.com/en/docs/claude-code) running as a subprocess.

## License

MIT
