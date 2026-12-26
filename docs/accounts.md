# Accounts

One checkout, one frontend, one speech service, and a small set of containers per
person. The router (`router/`) sends each request to the right account's backend;
`accounts/account.sh` is what starts and stops an account. The original install
(Compose project `jarvis`) is the default account and is not managed here.

```
browser → frontend → router ──┬─ jarvis-backend            the original install
                              │
             jarvis-accounts  ├─ acct-<id>:3005 ── engine, playwright   network of <id>
             (shared network) ├─ acct-<id>:3005 ── engine, playwright   network of <id>
                              └─ stt:9000
```

## Commands

```bash
accounts/account.sh up <id>        # prints `ready` once backend and engine answer
accounts/account.sh down <id>      # stops it, keeps everything
accounts/account.sh status <id>    # ready | starting | stopped | absent
accounts/account.sh list
accounts/account.sh destroy <id> --yes [--delete-data]
```

An id is 12 characters of `a-z2-7`. Run them on the host as uid 1000 (the images'
user). `up` on a running account does nothing; `down` then `up` picks up new code,
skills and settings.

Before the first account: the main stack has run once (images, backend
dependencies, `frontend/dist`), and a deploy that included the engine has run once
(it fills the engine dependencies the accounts use). After the first `up` has
created the `jarvis-accounts` network, the router and `stt` must join it, `stt`
under that name.

## Shared and per account

| Shared, read-only | Per account, under `ACCOUNTS_ROOT/<id>/` |
| --- | --- |
| Images, backend and engine code | `data/`: database, own secrets. Backend only |
| Dependencies: `jarvis_backend-node-modules`, `jarvis_deploy-engine-node-modules` | `state/`, `home/`: CLI state, what the agent installs. Engine only |
| `agent/CLAUDE.md`, `settings.json`, `mcp.json` | `workspace/`, `uploads/`: files, memory, apps |
| Shipped skills and rules, copied at each start | `skills/`: those copies plus personal skills |

`stt` is shared too. The checkout's `.env` and the owner's personal skills, rules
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

- The router does not call `account.sh`; nothing starts accounts after a reboot
  or a crash (`restart: "no"`). A backend or engine asked to restart itself stays
  down until the next `up`.
- Idle stop, and waking an account for its routines.
- Deploys do not restart accounts. An account that starts runs whatever is in the
  checkout at that moment, deployed or not.
- The host and local network are reachable from engines (above).
- No disk quota. `ACCOUNTS_ROOT` is not in any backup set up here.
- The watchable browser (`chromium`, `browser-mcp`): deferred, it costs a few
  hundred MB per account and an unconfined seccomp profile.
- The agent's Bash sandbox (`AGENT_SANDBOX`) is off, as in the main stack.
- One time zone for all accounts, and no launcher APK served from an account.
