# Accounts

One frontend, one speech service, and a small set of containers per person. The
router (`router/`) sends each request to the right account's backend, and answers
itself what belongs to no account. The original install, the `backend` and `engine` of
`docker-compose.yml`, is not one of them: once accounts are on, the router does not lead
to it.

```
browser → frontend → router ──┬─ acct-<id>:3005 ── engine, browsers     network of <id>
             jarvis-accounts  ├─ acct-<id>:3005 ── engine, browsers     network of <id>
             (shared network) └─ stt:9000
```

This is how Jarvis runs. Without the steps below there is no router and nothing here runs.
On an install already in use, its data is out of reach from the moment the router is in
front, until it is moved into an account ("Moving an original install into an account").

## Turning it on

On a fresh clone, one command does all of this section, and ends with the address and the
setup code:

```bash
scripts/install.sh
```

It can be run again: it looks before each step, and stops rather than change a `.env` line
or a launcher that says otherwise. It needs Linux with a systemd user session, Docker
Engine 28 and Compose 2.24 or later, Node 22 or later, git, and uid 1000. It is for a first
install with the default settings. An older install with data, a second one on the same host
or one with `ACCOUNTS_…` settings is done by hand.

The images and volumes are those of a Compose project called `jarvis`: the script writes
`COMPOSE_PROJECT_NAME=jarvis` in `.env`, so the checkout can have any name. It takes the
steps below in another order: 2, 3 and 4 with `ORIGINAL_INSTALL=0`, then
`docker compose up -d`, then the deploy and the images of step 1. By hand:

1. The main stack has run once (`frontend/dist`), and so has one deploy
   (`scripts/ship.sh`): it builds the images and fills the dependency volumes accounts
   use. Neither needs the original backend. Accounts never pull an image: get those of
   `accounts/compose.yml` once, with `docker pull` (`node:25`,
   `mcr.microsoft.com/playwright/mcp`, `lscr.io/linuxserver/chromium:latest`).
2. `accounts/account.sh release` exports the last commit and creates the
   `jarvis-accounts` network, which has to exist before step 4.
3. Install the launcher, which makes the directory the router mounts,
   `~/.config/systemd/user/jarvis-launcher.service`, with the
   absolute paths of node (22 or later) and of the checkout:

   ```ini
   [Unit]
   Description=Starts Jarvis accounts for the router

   [Service]
   ExecStart=%h/.local/node/bin/node %h/workspace/jarvis/main/accounts/launcher.mjs
   # Settings of account.sh, if any: Environment=ACCOUNTS_SUBNETS=10.213
   # always: stopped with SIGTERM (a memory watchdog) it exits cleanly, which is no failure
   Restart=always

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
   ROUTER_MAX_ACCOUNTS=5                 # everyone counted, the admin included; 5 is the default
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

**The first account.** While there is none, the router prints a one-time code at each
start: `docker compose logs accounts-router | grep setup`. The login page asks for it to
create the first account, which is an admin. Until then nobody signs up otherwise.

The router answers a visitor itself: sign-up and setup status, the manifest, a 401 for
the rest. It also refuses an unknown email (ten tries per five minutes) and an unknown
credential.

## Inviting someone

An admin is whoever is signed in to an account marked `admin`: the first one, and those
you mark. Their own backend confirms the session; an API key or an app is not enough,
and everyone else is refused. In Settings, an admin creates an invitation and sends its
link. The link:

- is shown once, and stored only as a hash;
- creates one account, and is used up only once that account exists;
- expires after 7 days; at most 20 can be pending.

The same section lists the accounts and deletes them. Deleting stops the account's
containers, frees its email and its place, and leaves its data in
`ACCOUNTS_ROOT/<id>/`. Signing up again with the same email starts a new, empty account.
An admin cannot delete their own, so there is always one left.

To mark an account (the router reads the flag when it starts):

```bash
docker compose exec accounts-router node src/make-admin.ts sam@example.org
docker compose restart accounts-router
```

If no account is an admin, nobody can invite, and the router says so in its log.

`ROUTER_SIGNUP=1` lets anyone who reaches the login page sign up, without an
invitation, up to the cap.

## Without the original install

Nothing of the original install has to run for accounts. Once nobody needs it, set
`ORIGINAL_INSTALL=0` in `.env`. The next `docker compose up -d` removes the
containers of `backend`, `engine`, `playwright` and the browser, and no later one starts
them again; `agent/` and the volumes stay. A deploy then has nothing to restart but
accounts. Its data is not moved: the next section does that for the person who uses it.

## Moving an original install into an account

`account.sh import-original` copies the original install's data into a new account, an
admin if no account is one yet. The same email and password sign in afterwards. The
original data is only read: to go back is to turn accounts off again.

With `--from <checkout>` it is the install of another checkout on this host that moves into
an account of this one: see "From another checkout" below for what differs.

Before:

- Accounts are on ("Turning it on"), and `scripts/ship.sh` has just run. From then on the
  person cannot reach the original, until step 3 below. Do not create an account for them
  with the setup code: their email would be taken.
- The original install may be of an older version: its database and `secrets.json` are
  brought up to date when the account first starts. Only a model key kept in its `.env` does
  not follow. The import says so, and the key is entered again in Settings.
- As much free disk as the data takes. The dry run says how much.
- On a host with several installs, each has its own `ACCOUNTS_ROOT`,
  `ACCOUNTS_PROJECT_PREFIX`, `ACCOUNTS_NETWORK` and `ACCOUNTS_SUBNETS`, and
  `ACCOUNT_{BACKEND,ENGINE}_IMAGE` and `ACCOUNT_{BACKEND,ENGINE}_MODULES` for its project's
  images and volumes. Set for `account.sh` what its launcher runs with.
- Jarvis is down for this person during the copy, and the routines due then do not run. The
  other accounts go on.

Steps, in the checkout:

1. See what would be copied, and what will not follow. It changes nothing, and the install
   can run. Deal with that list first: a connector on a local address needs a public one.
   In files, a local address is listed only if it is the name or alias of a container the
   original reaches over Docker: IPs, `.local` and names your own DNS knows are not. What
   the database holds (connectors, prompts) is checked for any address that is not public.

   ```bash
   accounts/account.sh import-original --dry-run      # several users: --email <email>
   ```
2. Stop what writes the data, then copy it. The command names the services that run.

   ```bash
   docker compose stop backend engine playwright      # and chromium browser-mcp, if you have them
   accounts/account.sh import-original
   ```
3. Do what it prints: `limits.env` if the original did more than the default ceilings allow
   (it had none), then `ORIGINAL_INSTALL=0` in `.env`, then

   ```bash
   accounts/account.sh up <id>
   docker compose up -d
   docker compose restart accounts-router
   ```

   In that order: without the line, `docker compose up -d` starts the original again, and
   its routines run twice. The router reads its accounts when it starts, and `up -d` does
   not restart it. The account has to be up for a key or a webhook URL to be recognised the
   first time.

Then check:

- the interface opens without signing in again, and signing in works too;
- an old chat remembers what was said in it;
- `curl -H "Authorization: Bearer <an API key>" https://<jarvis>/api/auth/me` answers 200;
- a webhook called at its usual address starts its routine;
- a routine: Run now, and its next run at the right hour;
- a push reaches a device that had them;
- an app opens in its chat, with what it had saved;
- Settings → Connectors: no secret waiting for a host, and one connector really used;
- Settings → Browser is still signed in to its sites.

**From another checkout**: all commands run in this one, and that one needs no update.

```bash
accounts/account.sh import-original --from ../other --dry-run
accounts/account.sh import-original --from ../other
```

- What it reads there: the Compose files, the containers and volumes of that project, `agent/`,
  and which skills and rules its last commit ships. It writes nothing there.
- Mark the owner of this install as an admin first ("Inviting someone"): otherwise the
  person imported becomes the admin.
- If the two time zones differ, it prints the `ACCOUNT_TZ` line for the account's `limits.env`.
- Afterwards there is no line to add to `.env`: stop that install for good, start the
  account, then `docker compose restart accounts-router`. To go back, `account.sh down`,
  `register.ts --remove` as below, restart the router, and start that install again.
- The person changes address. Have the proxy lead their old one to this install's frontend,
  or they sign in again at this one, turn notifications on again, and change the address in
  webhooks and API clients.

**What survives**: sessions, API keys, webhook URLs, push subscriptions, app links on the
interface's own address, chats and their CLI sessions. **What does not**: app links on the
original's apps hostname (`home.apps.example.org`), a 404. The apps are at
`<id>.apps.example.org`, with the same token: a redirect in the proxy, for that one name,
keeps the old links working.

**To go back**: what was done in the account since stays in the account.

```bash
accounts/account.sh down <id>
docker compose run --rm --no-deps accounts-router node src/register.ts --remove <id>
# remove ORIGINAL_INSTALL and COMPOSE_FILE from .env
docker compose up -d
docker rm -f <project>-accounts-router-1
```

That turns accounts off for everyone: the original install is reached only without the
router.

`accounts/account.sh destroy <id> --yes --delete-data` then deletes the copy. A new
import makes another account.

**Deleting the original data**: once a few weeks have gone by without going back, and
`ACCOUNTS_ROOT` is in a backup. `git clean` here removes only what git ignores, so the
shipped skills and rules stay.

```bash
git clean -ndX agent/      # look first
git clean -fdX agent/
docker volume rm <project>_engine-home <project>_engine-node-modules
```

## Apps on a hostname per account

Generated apps are untrusted code, better kept off the interface's origin. With
`ROUTER_APPS_DOMAIN=apps.example.org`, an account's apps are at
`<id>.apps.example.org`. There the hostname alone picks the account, whatever session,
key or cookie comes along, and only the account's own `/api/` is served: no login,
sign-up or `/api/accounts`.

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

Both hold the cap, `ROUTER_MAX_ACCOUNTS` in the checkout's `.env`: the router on the
accounts that exist, the launcher on those that run, so that a router taken over cannot
start any number. Past it, the launcher refuses to start one more; an account that already
runs always passes. If you lower it below the number of accounts, those that are down may
not wake. `account.sh`, run by hand, does not look at it.

Signing up starts a stack and sets it up. From then on it runs, so that its routines do:
Docker starts its containers again after a crash or a reboot, unless `account.sh down`
(or deleting the account) stopped them. Later, a request for an account that is
down waits while it starts, about 2 seconds. The router trusts a running account for
30 seconds; if it goes down in that window, the router starts it again and retries a
request that had not reached it (and any body-less GET). A write already partly sent
fails once with "Jarvis is starting, try again in a moment".

API keys, app links and webhook URLs do not name their account. The first time the
router sees one, it asks the backends whose it is, and keeps the answer as a hash in its
data volume. It never starts a stopped account to
ask: a webhook or key of a stopped account that the router has not seen before is
not found.

## Commands

```bash
accounts/account.sh up <id>        # prints `ready` once backend and engine answer
accounts/account.sh down <id>      # stops it, keeps everything
accounts/account.sh status <id>    # ready | starting | stopped | absent
accounts/account.sh list
accounts/account.sh running        # ids of those with a container running, for the cap
accounts/account.sh destroy <id> --yes [--delete-data]
accounts/account.sh release        # accounts now start on the last commit
accounts/account.sh restart-all    # moves the running ones to it
accounts/account.sh import-original [--dry-run]   # "Moving an original install into an account"
```

An id is 12 characters of `a-z2-7`. Run them on the host as uid 1000 (the images'
user). `destroy` does not free the account's email or its place under the cap: delete
the account in Settings for that, before or after.

## Code updates

Accounts run `ACCOUNTS_ROOT/releases/<sha>`, an export of a commit, never the
checkout. A running account keeps its release until it restarts. The last three are
kept, plus any still in use. One command, on the host, does everything:

```bash
scripts/ship.sh [--dry-run] [--fast] [--engine] [--all]
```

1. Builds the images whose Dockerfile changed.
2. Deploys: dependencies (when the lockfiles changed), checks, frontend, and the
   original install if there is one.
3. Restarts the router if `router/` changed.
4. `account.sh release`, then `restart-all` if the commit changes what accounts run, or
   with `--all`. That ends the conversations running in them.

It needs the same variables as `account.sh`, if you set any. If the launcher changed, it
says so: `systemctl --user restart jarvis-launcher`.

Run it promptly after updating the checkout. `accounts/` (Compose file, gateway, egress)
is used straight from the checkout, and backend and engine code from the release: until
then, an account that starts mixes the new ones with the old code. For the same reason,
when new dependencies are installed, running accounts have them under their old code
until step 4. If a check fails in between, fix it and run the command again; if
`restart-all` was interrupted, run it by hand.

When a Dockerfile moves to another major version of Node, add `--all`: compiled
modules have to be reinstalled although the lockfile is the same.

## Shared and per account

| Shared, read-only | Per account, under `ACCOUNTS_ROOT/<id>/` |
| --- | --- |
| Images; backend and engine code, from a release | `data/`: database, own secrets. Backend only |
| Dependencies, installed by deploy: `jarvis_backend-node-modules`, `jarvis_deploy-engine-node-modules` | `state/`, `home/`: CLI state, what the agent installs. Engine only |
| `agent/CLAUDE.md`, `settings.json`, `mcp.json` | `workspace/`, `uploads/`: files, memory, apps |
| Shipped skills and rules, copied at each start | `skills/`: those copies plus personal skills |
| | `browser/`: profile of the browser in Settings, logged in to sites. `chromium` only |
| | `ca/`, `trust/`: its certificate authority. Egress only; the public part, engine too |

`stt` and the built frontend are shared too. The checkout's `.env` and the owner's personal skills, rules
and data are never mounted.

An account can personalise its skills (through Jarvis), `CLAUDE.local.md`, its
memory, apps, routines, connectors and model provider. It cannot change
`CLAUDE.md`, rules, `settings.json` or `mcp.json`. An edit to a shipped skill made
on the Skills page is undone at the next start.

A skill that stops shipping leaves the account at its next start:
`ACCOUNTS_ROOT/<id>/shipped-skills`, which no container sees, names those the last start
copied. An account with no such file yet (last started before it existed) keeps those
retired until then: delete them from its `skills/` by hand, once.

## Limits

| | Memory | CPUs | Processes | Override |
| --- | --- | --- | --- | --- |
| backend | 512 MB | 1 | 256 | `ACCOUNT_BACKEND_{MEM,CPUS,PIDS}` |
| engine | 2 GB, 4 open sessions | 2 | 512 | `ACCOUNT_ENGINE_{MEM,CPUS,PIDS,SESSIONS}` |
| playwright | 1.5 GB | 1 | 512 | `ACCOUNT_PLAYWRIGHT_{MEM,CPUS,PIDS}` |
| chromium | 1.5 GB | 2 | 1024 | `ACCOUNT_CHROMIUM_{MEM,CPUS,PIDS}` |
| browser-mcp | 384 MB | 1 | 128 | |
| egress | 192 MB | 1 | 64 | |
| gateway | 128 MB | 1 | 64 | |

For one account, write `ACCOUNTS_ROOT/<id>/limits.env`, then `account.sh down <id>` and
`up <id>`:

```bash
ACCOUNT_ENGINE_MEM=6g
ACCOUNT_ENGINE_CPUS=6
ACCOUNT_ENGINE_PIDS=2048
ACCOUNT_ENGINE_SESSIONS=8
ACCOUNT_BACKEND_MEM=768m
ACCOUNT_TZ=Europe/Lisbon
```

Those six and no other, each optional, over the defaults above. Memory is a whole number
and `m` or `g`. The time zone is an IANA name; one that does not exist is not noticed, and
counts as UTC. A comment takes a line of its own. Anything else in the file and the account
does not start; the error names the line. No container mounts the file, so an account
cannot change its own.

These are ceilings; an idle account uses about 850 MB, 500 of them for
`chromium` and `browser-mcp`. Other settings:
`ACCOUNTS_ROOT` (default `~/.local/state/jarvis-accounts`), `ACCOUNTS_SUBNETS`
(default `10.213`, one /24 per account: Docker's own pools are nearly used up on
a busy host), `ACCOUNTS_NETWORK`, `ACCOUNTS_STT_URL` (a container on that network, or
a public address).

The time zone, which decides when routines run, is `TZ` in the checkout's `.env`, as for
the main stack: `account.sh` reads that one line. Only without it does the `TZ` of its own
environment count, then UTC. `ACCOUNT_TZ` in an account's `limits.env` replaces it for that
account. A change applies when an account restarts (`restart-all`).

## What an account can reach

The public internet over IPv4, and its own containers. Not the host, the local
network, another account, the router or `stt`.

The networks of an account's engine, browser and backend have no route out and no
address of the host on them. The one way out is the account's `egress` container
(`accounts/egress.mjs`), an HTTP proxy that resolves each name itself, refuses any
address that is not public, and connects to the address it checked. The backend goes
through it too, because the agent can have it call any URL (a connector's proxy).
It holds connectors' secrets as well: "Connector secrets" below.

- **Works**: anything that honours `HTTPS_PROXY`, which is set for the agent: the
  Claude CLI, curl, git over https, npm, pip, Python's `urllib`, Node, Chromium. git
  over ssh too, through `GIT_SSH_COMMAND`.
- **Does not**: programs that ignore the proxy, looking up a name in DNS directly,
  UDP, IPv6-only sites, plain `ssh` and mail over IMAP or SMTP (unless the program can
  use an HTTP proxy: it accepts any port).
- **By design**: a connector on the local network. Give it a public
  address. A refusal is an HTTP 403, `Not a public address`.

What this install publishes on the internet stays reachable, as from anywhere. Coming
from inside, such a request may carry a local source address: do not let a reverse
proxy trust those without a login.

Backends share a network, so one can call another's HTTP API, where it is refused
without that account's own session or secret. The agent does not run there.

## The browser in Settings

Each account has its own `chromium`, seen and driven from Settings → Browser and by the
agent through `browser-mcp`, as on the original install. It starts with the account and
goes out through `egress`, whose refusals also cover its own `localhost`.

- **The profile** (`browser/`) holds the cookies of the person's sites. Only `chromium`
  mounts it. That protects the files, not the sessions: the agent drives this browser,
  so it can use every site the person signed in to, and read its cookies through it.
- **DevTools** (9222) listens on `localhost` in the network namespace `chromium` and
  `browser-mcp` share. The engine reaches `browser-mcp` on 8931. It also reaches the
  live view on 3000, which asks for a password that only the backend is given
  (`ACCOUNTS_ROOT/<id>/browser-password`, made at the first start).
- **No `seccomp:unconfined`.** The image always starts Chromium with `--no-sandbox`, so
  that setting would only offer more of the kernel to a hostile page. The container is
  the sandbox: Docker's default seccomp profile, five capabilities for the image's own
  start-up script, none for Chromium, which runs as uid 1000 and cannot gain any. A page
  that breaks out of Chromium's renderer gets this container: the profile, and what the
  account's network offers without a password, as the agent has (the model gateway).

## Model keys

The keys of the person's model accesses (a Claude token, a Claude API key, an
OpenRouter key) are not in the
engine's container, where the agent has a shell. The account's `gateway` container
(`accounts/gateway.mjs`) holds them: the engine sends its model calls there with a
placeholder, and the gateway puts the real credential on them. A key added or changed
in Settings applies to the next request.

- The backend writes the keys to `data/gateway/credentials.json`, mounted in the
  gateway alone. The engine's own file only lists which kinds are connected.
- Each kind has its route, `/claude-subscription`, `/claude-api-key` or `/openrouter`,
  with a fixed address behind it: `api.anthropic.com` for the first two, or
  `openrouter.ai/api`.
- With both a Claude token and a Claude API key, the token is used: the subscription is
  already paid for (`backend/src/model-access.ts`).
- The gateway passes on `/v1/messages`, `/v1/messages/count_tokens` and `/v1/models`.
  For OpenRouter also what the media skill calls: `POST /v1/images`, `POST /v1/videos`,
  `GET /v1/videos/<id>` and its `/content`. Everything else is a 404. It
  goes out through `egress`, so public addresses only.
- The agent's own tools find the OpenRouter route in `OPENROUTER_BASE_URL`, with the
  placeholder in `OPENROUTER_API_KEY`. The original install leaves the first empty and
  puts the key in the second; the media skill then calls OpenRouter directly.
- When a key is saved in Settings the backend tests it itself, with one small request.

`MODEL_GATEWAY_URL`, set in `accounts/compose.yml` for the backend and the engine,
turns this on. The original install does not set it: there, the agent can still read
the keys.

Limits:

- The gateway asks for no password. It is on the account's private network only, so
  the agent can use the keys, for any model and any amount, without being able to read
  them. Nobody else's containers reach it.
- A key connected before the account ran with a gateway was readable by its agent.
  Replace it if that matters.
- The internal secret is still readable by the agent.
- Claude Code makes a few calls of its own to `api.anthropic.com` (feature flags,
  telemetry), not through the gateway. They carry the placeholder and are refused.

## Connector secrets

The agent gets a placeholder where a connector's secret would be, and uses it like
the real one: `$GITHUB_TOKEN` in a header, as the password of `git` over https. The
account's way out puts the real value on the request, only towards the hosts that
secret is bound to.

```
engine ──(placeholder)──> egress:3130 ──(real value)──> api.github.com
                               └──(as it is)──────────> every other host
backend, gateway, browsers ──> egress:3128 ───────────> any host, never changed
```

`CONNECTOR_SECRETS=swap`, set for the backend in `accounts/compose.yml`, turns this on.
The original install does not set it: there, the agent reads the values, unless a
connector hides them.

**Where a secret may go**, the first of:

1. the hosts set on the connector (approved, or typed under Advanced in its form);
2. those of the service it is named after (`backend/src/connector-hosts.ts`);
3. the hosts of its own `https://` addresses, on port 443. Not for a password (a
   website's login), unless the service is in that list.

**A secret with no host is pending**: the agent gets nothing of it, not even a
placeholder. It proposes up to five hosts (its `propose_hosts` tool, or
`POST /internal/connectors/<id>/hosts`), which binds nothing. The person sees them in
the chat and in Settings → Connectors, and approves or refuses. Only their session can
answer, not the agent, an app or an API key, and only the proposal they were shown; any
change to the connector drops it. Approved hosts are added to those it had, and become
the hosts set on the connector (1. above). An `http://` service, or one on another port,
has no host to approve: use the backend's proxy, below.

**The agent asks for a secret with a card** (its `request_secrets` tool, or
`POST /internal/connectors/<id>/secrets`), on every install. The person types it in the
chat's card, which sends it to `POST /api/connectors/<id>/secrets`: into the connector,
never into the chat, the tool's answer or the engine. Same rule as for hosts: only their
session, only the request they were shown, and any change to the connector drops it.
Only empty secret fields can be asked for; changing one stays in Settings. The card says
where each value will be sent, or that the agent will be able to read it, and refuses a
value that would be readable when it said otherwise.

**A secret that cannot be put in is readable**, as on the original install: mail (IMAP,
SMTP), website logins, keys that sign, SSH, a value with a space or shorter than 8
characters. A key that signs is never sent: something is computed with it, and with a
placeholder the result is wrong. Mail stays open on purpose: the agent speaks IMAP and
SMTP itself, so that any mail server can be connected. The API says which: `readable:
true` or `pending: true` on a field for the agent, `swap` on a connector for the
interface.

**Which fields**: every one, unless its type is Text or Email. An account id typed as a
password gets a placeholder too, and is refused in a URL: make it Text.

**How it is put in**: in header values and inside HTTP Basic. In the query string only
if the connector's proxy sends it there; in a small JSON or form body only for
PocketBase. Only on TLS to port 443, when the address asked for, the TLS server name
and the `Host` header all name the same bound host.

**Changes**: only the person changes a connector that holds a secret, readable or not:
its address can say where the secret goes. A change applies to the next request.

A connector set to hide its values gives the agent none, not even a placeholder: it is
used through the backend's proxy (`/api/connectors/<id>/proxy/…`), as generated apps do.
There the backend adds the credential itself, under the base URL only.

**One's key** (Capabilities → One) goes the same way, bound to `api.withone.ai`,
with nothing to approve. Switched off there, it is not put in at all.

### What this does not protect

- **Use.** The agent can do with a placeholder all that the secret allows on its service.
- **A service that gives the value back.** Real values in an answer are turned back into
  placeholders, but one that comes back compressed all the same, encoded, or in a
  WebSocket message is not seen. The backend's proxy only removes them from headers.
  Do not bind a secret to a host that repeats what it is sent. The same goes for a
  service that hands out new credentials (an API that creates tokens, a login).
- **Readable secrets**, by definition.
- **A placeholder sent to a host nothing is bound to** is not seen: that traffic is a
  tunnel. It arrives as it is, worthless. On a host bound to another secret, or over
  `http://`, it is a 403 that names the connector.
- **An address the agent wrote.** It can set up a connector that has no secret yet.
  Check its addresses before typing one in.
- **Apps on the interface's own origin** can read the session, and with it every
  connector. "Apps on a hostname per account" avoids that. The backend's proxy does not
  tell apps apart: any app can use any connector that has one.
- **A secret the agent could read before.** Replace it if that matters.

Placeholders do nothing in the separate browsers (`playwright`, `chromium`), which go out
by the port that changes nothing.

### Its certificates

To put a value in, `egress` opens the TLS of bound hosts, and only those, with
certificates it makes. Their authority is the account's own, made at the first start:

- `ca/ca.pem`, key included: mounted in `egress` only.
- `trust/`: the public certificate, alone and with the public roots. Read-only in the
  engine, whose variables (`accounts/compose.yml`) tell curl, git, Python, Node, npm and
  pip about it, and a policy file tells Chromium.

A program with its own list of authorities (Java, some Python packages) says that the
certificate of a bound host is self-signed or not trusted; other hosts work. Point it at
`/run/trust/bundle.crt`.

To replace the authority: `account.sh down <id>`, delete `ca/ca.pem`, `account.sh up <id>`.

`docker logs <project>-egress-1` says each time a secret is put in or refused: which
connector, which host, never the value.

## Not done yet

- Idle stop: a started account runs until `down`. After that only a request wakes it, and
  its routines do not run while it is down.
- An API key, app link or webhook the router has never seen, of an account that is
  stopped, is not found (above). A hook called while disabled can stay unknown for
  up to a minute after it is enabled.
- No disk quota. `ACCOUNTS_ROOT` is not in any backup set up here.
- Around connectors: keeping a secret from routines, a person's approval before what
  cannot be undone (a payment, a push), and logging in to a website without giving the
  agent the password.
