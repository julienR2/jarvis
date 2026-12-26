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
   out if there is none), and the emails that log in to this install:

   ```bash
   COMPOSE_FILE=docker-compose.yml:docker-compose.override.yml:docker-compose.accounts.yml
   ROUTER_DEFAULT_EMAILS=you@example.com
   ROUTER_SIGNUP=1          # 0 (the default) closes sign-up; accounts keep working
   ROUTER_MAX_ACCOUNTS=5    # besides yours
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
user). `destroy` does not free the account's email or its place under the cap: those
are in the router's `accounts.json`.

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

These are ceilings; an idle account uses about 300 MB. Other settings:
`ACCOUNTS_ROOT` (default `~/.local/state/jarvis-accounts`), `ACCOUNTS_SUBNETS`
(default `10.213`, one /24 per account: Docker's own pools are nearly used up on
a busy host), `ACCOUNTS_NETWORK`, `ACCOUNTS_STT_URL`, `TZ`.

## What an account can reach

An engine reaches the internet, its own backend and its own playwright. It cannot
reach another account's containers, the router or `stt`. It can still reach
anything the host listens on beyond loopback, and the local network. Closing that
takes firewall rules on the host (`DOCKER-USER` and `INPUT`) dropping traffic from
the accounts' subnets to private addresses.

Backends share a network, so one can call another's HTTP API, where it is refused
without that account's own session or secret. The agent does not run there.

## Not done yet

- Idle stop: a started account runs until `down` or a reboot. After either, only a
  request wakes it, so its routines do not run while it is down.
- An API key, app link or webhook the router has never seen, of an account that is
  stopped, is not found (above). A hook called while disabled can stay unknown for
  up to a minute after it is enabled.
- A deploy does not make a release or restart accounts: it prints the command to run
  on the host (above).
- Engines can reach the host and the local network (above).
- No disk quota. `ACCOUNTS_ROOT` is not in any backup set up here.
- The account cap is the router's: the launcher itself would start any number.
- The watchable browser (`chromium`, `browser-mcp`): deferred, it costs a few
  hundred MB per account and an unconfined seccomp profile.
- The agent's Bash sandbox (`AGENT_SANDBOX`) is off, as in the main stack.
- One time zone for all accounts, and no launcher APK served from an account.
