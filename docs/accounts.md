# Accounts

One frontend, one speech service, and a small set of containers per person. The
router (`router/`) sends each request to the right account's backend. The original
install (Compose project `jarvis`) is the default account and is not managed here.

```
browser → frontend → router ──┬─ jarvis-backend            the original install
                              │
             jarvis-accounts  ├─ acct-<id>:3005 ── engine, playwright   network of <id>
             (shared network) ├─ acct-<id>:3005 ── engine, playwright   network of <id>
                              └─ stt:9000
```

Off by default: without the steps below there is no router and nothing here runs.

## Turning it on

1. The main stack has run once (images, backend dependencies, `frontend/dist`), and
   one deploy included the engine (`docker compose run --rm deploy --engine`): it
   fills the engine dependencies accounts use.
2. `accounts/account.sh release` exports the last commit and creates the
   `jarvis-accounts` network.
3. Install the launcher, `~/.config/systemd/user/jarvis-launcher.service`, with the
   absolute paths of node (22 or later) and of the checkout:

   ```ini
   [Unit]
   Description=Starts Jarvis accounts for the router

   [Service]
   ExecStart=%h/.local/node/bin/node %h/workspace/jarvis/main/accounts/launcher.mjs
   # Settings of account.sh, if any: Environment=TZ=Europe/Paris
   Restart=on-failure

   [Install]
   WantedBy=default.target
   ```

   ```bash
   systemctl --user daemon-reload && systemctl --user enable --now jarvis-launcher
   loginctl enable-linger   # so it runs without anyone logged in
   ```
4. In `.env`, list the Compose files with the accounts one last (leave the override
   out if there is none):

   ```bash
   COMPOSE_FILE=docker-compose.yml:docker-compose.override.yml:docker-compose.accounts.yml
   ROUTER_MAX_ACCOUNTS=5                 # besides yours; 5 is the default
   ROUTER_APPS_DOMAIN=apps.example.org   # optional: "Apps on a hostname per account"
   ```
5. Fresh install: `docker compose up -d`. On a running one, step by step, without
   touching the backend or the engine:

   ```bash
   docker compose up -d --no-deps --wait accounts-router   # new container
   docker compose up -d --no-deps stt        # RECREATES stt: dictation stops while the model loads
   docker compose up -d --no-deps frontend   # RECREATES the frontend: Jarvis unreachable while it starts
   ```

From step 4 on, any `docker compose up -d` applies all of it. nginx, or whatever
proxies to the frontend, does not change. Sessions stay valid.

To turn it off, remove `COMPOSE_FILE` from `.env`, run the last two commands again,
then `docker rm -f` the router container. Accounts' data stays.

## Inviting someone

Whoever is signed in to the original install is an admin. An API key is not enough,
and other accounts are refused. In Settings, an admin creates an invitation and sends
its link. The link:

- is shown once, and stored only as a hash;
- creates one account, and is used up only once that account exists;
- expires after 7 days; at most 20 can be pending.

The same section lists the accounts and deletes them. Deleting stops the account's
containers, frees its email and its place, and leaves its data in
`ACCOUNTS_ROOT/<id>/`. Signing up again with the same email starts a new, empty account.

Nobody can sign up with an email that has logged in to the original install through
the router, or that opened this section. If the install has several users, or if you
set `ROUTER_SIGNUP=1`, list their emails in `ROUTER_DEFAULT_EMAILS` (comma-separated):
before the router has seen one, someone else could sign up with it and receive its
owner's requests.

`ROUTER_SIGNUP=1` lets anyone who reaches the login page sign up, without an
invitation, up to the cap.

## Apps on a hostname per account

Generated apps are untrusted code, better kept off the interface's origin. With
`ROUTER_APPS_DOMAIN=apps.example.org`, an account's apps are at
`<id>.apps.example.org`, and those of the original install at `home.apps.example.org`
(`ROUTER_DEFAULT_APPS_LABEL`). There the hostname alone picks the account, whatever
session, key or cookie comes along, and only the account's own `/api/` is served: no
login, sign-up or `/api/accounts`.

Start the value with a dash to stay one level deep: `ROUTER_APPS_DOMAIN=-apps.example.org`
gives `<id>-apps.example.org`, which a wildcard certificate and DNS record for
`example.org` already cover.

It needs, in the proxy in front of the frontend:

- a wildcard DNS record and certificate for `*.apps.example.org`;
- `Host` and `X-Forwarded-Proto` passed on, as for the interface;
- only `/api/` passed on for these hostnames, a 404 for the rest: the router never
  sees the other paths, and the frontend would answer them with the interface.

The interface cannot itself be on a name under this domain: it would be a 404. It must
share its registrable domain (`jarvis.example.org` here), or browsers drop the cookie
that apps load their own files with, which is `SameSite=Strict`.

## How an account starts

The router faces the internet, so it has no access to Docker. It asks
`accounts/launcher.mjs`, on the host, over a unix socket: `up`, `down`, `status` or
`setup-code`, for one account id. The launcher runs `account.sh` and nothing else.

Signing up starts a stack and sets it up. Later, a request for an account that is
down waits while it starts, about 2 seconds. The router trusts a running account for
30 seconds; if it goes down in that window, the router starts it again and retries a
request that had not reached it (and any body-less GET). A write already partly sent
fails once with "Jarvis is starting, try again in a moment".

API keys, app links and webhook URLs do not name their account. The first time the
router sees one, it asks the backends whose it is, the default install first, and
keeps the answer as a hash in its data volume. It never starts a stopped account to
ask: a webhook or key of a stopped account that the router has not seen before is
not found.

## Commands

```bash
accounts/account.sh up <id>        # prints `ready` once backend and engine answer
accounts/account.sh down <id>      # stops it, keeps everything
accounts/account.sh status <id>    # ready | starting | stopped | absent
accounts/account.sh list
accounts/account.sh destroy <id> --yes [--delete-data]
accounts/account.sh release        # accounts now start on the last commit
accounts/account.sh restart-all    # moves the running ones to it
```

An id is 12 characters of `a-z2-7`. Run them on the host as uid 1000 (the images'
user). `destroy` does not free the account's email or its place under the cap: delete
the account in Settings for that, before or after.

## Code updates

Accounts run `ACCOUNTS_ROOT/releases/<sha>`, an export of a commit, never the
checkout. A running account keeps its release until it restarts. The last three are
kept, plus any still in use. After a deploy:

```bash
accounts/account.sh release && accounts/account.sh restart-all
```

Deploy first: dependencies and the built frontend are not in the export. Accounts use
the main install's, so a release that needs a new package only works once that is
installed. A deploy that changes the engine reinstalls the engine dependencies under
running accounts: run `restart-all` after it.

Changes to `router/` need `docker compose restart accounts-router`; changes to the
launcher, `systemctl --user restart jarvis-launcher`.

## Shared and per account

| Shared, read-only | Per account, under `ACCOUNTS_ROOT/<id>/` |
| --- | --- |
| Images; backend and engine code, from a release | `data/`: database, own secrets. Backend only |
| Dependencies: `jarvis_backend-node-modules`, `jarvis_deploy-engine-node-modules` | `state/`, `home/`: CLI state, what the agent installs. Engine only |
| `agent/CLAUDE.md`, `settings.json`, `mcp.json` | `workspace/`, `uploads/`: files, memory, apps |
| Shipped skills and rules, copied at each start | `skills/`: those copies plus personal skills |

`stt` and the built frontend are shared too. The checkout's `.env` and the owner's personal skills, rules
and data are never mounted.

An account can personalise its skills (through Jarvis), `CLAUDE.local.md`, its
memory, apps, routines, connectors and model provider. It cannot change
`CLAUDE.md`, rules, `settings.json` or `mcp.json`. An edit to a shipped skill made
on the Skills page is undone at the next start.

## Limits

| | Memory | CPUs | Processes | Override |
| --- | --- | --- | --- | --- |
| backend | 512 MB | 1 | 256 | `ACCOUNT_BACKEND_{MEM,CPUS,PIDS}` |
| engine | 2 GB, 4 open sessions | 2 | 512 | `ACCOUNT_ENGINE_{MEM,CPUS,PIDS,SESSIONS}` |
| playwright | 1.5 GB | 1 | 512 | `ACCOUNT_PLAYWRIGHT_{MEM,CPUS,PIDS}` |
| egress, gateway | 128 MB each | 1 | 64 | |

These are ceilings; an idle account uses about 300 MB. Other settings:
`ACCOUNTS_ROOT` (default `~/.local/state/jarvis-accounts`), `ACCOUNTS_SUBNETS`
(default `10.213`, one /24 per account: Docker's own pools are nearly used up on
a busy host), `ACCOUNTS_NETWORK`, `ACCOUNTS_STT_URL` (a container on that network, or
a public address), `TZ`.

## What an account can reach

The public internet over IPv4, and its own containers. Not the host, the local
network, another account, the router or `stt`.

The networks of an account's engine, browser and backend have no route out and no
address of the host on them. The one way out is the account's `egress` container
(`accounts/egress.mjs`), an HTTP proxy that resolves each name itself, refuses any
address that is not public, and connects to the address it checked. The backend goes
through it too, because the agent can have it call any URL (a connector's proxy).

- **Works**: anything that honours `HTTPS_PROXY`, which is set for the agent: the
  Claude CLI, curl, git over https, npm, pip, Python's `urllib`, Node, Chromium. git
  over ssh too, through `GIT_SSH_COMMAND`.
- **Does not**: programs that ignore the proxy, looking up a name in DNS directly,
  UDP, IPv6-only sites, plain `ssh` and mail over IMAP or SMTP (unless the program can
  use an HTTP proxy: it accepts any port).
- **By design**: a connector or model server on the local network. Give it a public
  address, or use it from the original install. A refusal is an HTTP 403, `Not a
  public address`.

What this install publishes on the internet stays reachable, as from anywhere. Coming
from inside, such a request may carry a local source address: do not let a reverse
proxy trust those without a login.

Backends share a network, so one can call another's HTTP API, where it is refused
without that account's own session or secret. The agent does not run there.

## Model keys

The Claude token and the provider's key (OpenRouter or another) are not in the
engine's container, where the agent has a shell. The account's `gateway` container
(`accounts/gateway.mjs`) holds them: the engine sends its model calls there with a
placeholder, and the gateway puts the real credential on them. A key added or changed
in Settings applies to the next request.

- The backend writes the keys to `data/gateway/credentials.json`, mounted in the
  gateway alone. The engine's own file only says which of the two is connected.
- The gateway passes on `/v1/messages`, `/v1/messages/count_tokens` and `/v1/models`,
  to `api.anthropic.com` or to the provider's base URL, which must be `https://`.
  Everything else is a 404. It goes out through `egress`, so public addresses only.
- When a key is saved in Settings the backend tests it itself, with one small request.

`MODEL_GATEWAY_URL`, set in `accounts/compose.yml` for the backend and the engine,
turns this on. The original install does not set it: there, the agent can still read
both keys.

Limits:

- The gateway asks for no password. It is on the account's private network only, so
  the agent can use the keys, for any model and any amount, without being able to read
  them. Nobody else's containers reach it.
- A key connected before the account ran with a gateway was readable by its agent.
  Replace it if that matters.
- `OPENROUTER_API_KEY` is not set for the agent, so the media skill (images, video)
  does not work in an account.
- One's key and the internal secret are still readable by the agent.
- Claude Code makes a few calls of its own to `api.anthropic.com` (feature flags,
  telemetry), not through the gateway. They carry the placeholder and are refused.

## Connector secrets

The agent uses a connector without reading its secret: it calls the service through
the backend's proxy (`/api/connectors/<id>/proxy/…`), which adds the credential.
`CONNECTOR_SECRETS=proxy`, set for the backend in `accounts/compose.yml`, turns this on
for every connector, whatever its "Jarvis's access" setting. The original install does
not set it: there, that setting decides.

- **Secret** is every field, unless its type is Text or Email. Those two are secret as
  well when the proxy sends them as the credential, or when they are a URL with a
  password in it. A token typed as Text is readable.
- **Usable**: HTTP APIs that take the credential in a header, a cookie or a URL
  parameter, once the proxy is set up in Settings → Connectors ("Also serve it through
  the proxy").
- **Not usable by the agent**: anything else. Mail over IMAP or SMTP, git over https,
  basic auth, a login with a password (PocketBase). The agent is told, and tells the
  person.
- **Changes**: only the person changes a connector that holds a secret. The agent can
  still fill in and set up one that holds none.
- The proxy sends the credential under the base URL only, redirects included, and
  removes it from the headers and errors it returns.

Limits:

- The agent can do through the proxy whatever the credential allows.
- What a service answers is passed on as it is. One that repeats the credential in the
  body of a response, or hands out others (an API that creates tokens), gives it to the
  agent.
- The agent can set up a connector that has no secret yet. Check its URL before typing
  one in.
- The proxy does not tell apps apart: any app of the account can use any connector that
  has a proxy.
- An app opened on the interface's own origin can read the session, and with it every
  connector. "Apps on a hostname per account" avoids that.
- A secret stored before was readable by the agent. Replace it if that matters.

## Not done yet

- Idle stop: a started account runs until `down` or a reboot. After either, only a
  request wakes it, so its routines do not run while it is down.
- An API key, app link or webhook the router has never seen, of an account that is
  stopped, is not found (above). A hook called while disabled can stay unknown for
  up to a minute after it is enabled.
- A deploy does not make a release or restart accounts: it prints the command to run
  on the host (above).
- No disk quota. `ACCOUNTS_ROOT` is not in any backup set up here.
- The account cap is the router's: the launcher itself would start any number.
- The watchable browser (`chromium`, `browser-mcp`): deferred, it costs a few
  hundred MB per account and an unconfined seccomp profile.
- The agent's Bash sandbox (`AGENT_SANDBOX`) is off, as in the main stack.
- One time zone for all accounts, and no launcher APK served from an account.
