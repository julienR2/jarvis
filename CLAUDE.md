# Jarvis — Personal AI Assistant

A self-hosted, full-stack AI assistant powered by Claude Code CLI, with a chat web interface, voice input, scheduled automation, and file management.

## Git Integration

The Jarvis repo itself is git-controlled. Each person has an account, a set of
containers of its own (`accounts/compose.yml`, `docs/accounts.md`). They run an export
of a commit, not the checkout; an account's data is under `ACCOUNTS_ROOT/<id>/`, outside
the repo.

**The agent's container (engine) does not see the repo, and the agent does not change
Jarvis.** It sees its workspace and CLI state read-write, and the engine,
skills, rules and agent CLAUDE.md read-only — no frontend, backend or e2e.
The account's `data/` — the DB,
`secrets.json` — is not mounted there, and it gets no `.env`. The few
credentials it has come from `data/engine/credentials.json`, a mirror the backend
writes (`backend/src/secrets.ts`): the internal secret, and a placeholder for the One
key. Model keys are in the `gateway` container, connectors' secrets in `egress`. Skills change through
`/internal/skills`, which refuses the built-in ones. See the comments in
`accounts/compose.yml`, and keep that boundary when adding mounts or env.

**Deploying** happens from the host only, after review and commit:

```bash
scripts/ship.sh [--dry-run] [--fast] [--engine] [--all]
```

It runs the deploy tool (`docker compose run --rm deploy`, `scripts/deploy.sh`),
then moves accounts to the new commit and restarts them if it changes what they run
(`docs/accounts.md`). Run it right after updating the checkout: accounts mix files of
the checkout (`accounts/`) with code of their release.

The deploy tool installs backend and engine dependencies when the lockfiles changed,
typechecks, runs the e2e suite, and builds the frontend into `dist/`. Where the older
`backend` and `engine` of `docker-compose.yml` still run (no `ORIGINAL_INSTALL=0` in
`.env`), it restarts that backend too (and, with `--engine`, that engine). The commit deployed last is the git ref `refs/jarvis/deployed`.
The agent cannot run it. It never loads the engine's own `node_modules`, and runs with
a fixed `PATH`, no `.env` and no Docker — keep it that way: nothing it executes may
come from a path the agent can write.

**Showing a change**: prod serves the last deployed build, so a page cannot be
previewed by pointing at it. Instead `e2e/` starts a throwaway stack on demand —
the source on disk, its own `mktemp` database seeded with fixtures, a vite dev
server and a stub engine — and `e2e/shot.sh --out <dir> <route>…` screenshots
it. About ten seconds, and prod's data is never opened. It runs wherever the
suite does: in the deploy container, not in the agent's. One stack at a time for a
checkout: a second one waits for the first, then gives up (`e2e/stack.sh`). Never start
several in parallel to go faster: each takes about 3 GB.

**Recovery strategy**: done with git on the host, in the repo. First discard
uncommitted changes (`git restore`, or `git clean` for new files). If the repo
is clean but still broken, revert the last commit (`git revert HEAD`). Either way the running code only changes after a
deploy. An account that is down is started with `accounts/account.sh up <id>`, the
router and the frontend with `docker compose up -d`, on the host.

## Typechecking your own edits

After changing anything under `backend/src` or `frontend/src`:

```bash
npm --prefix /jarvis/backend run typecheck
npm --prefix /jarvis/frontend run typecheck
```

Run it before deploying — the deploy script runs it too and refuses to go on
if it fails, but a type error caught while editing is cheaper than one caught
at deploy time.

**Use `npm run`, never `npx tsc`.** `npm run` resolves the project's own compiler
from its `node_modules/.bin`. npx resolves from the current directory, and in a
project whose `node_modules` is empty it falls through to the registry and installs
a squatter package named `tsc` that just prints "This is not the tsc command you are
looking for", then exits 0. That reads as a missing compiler and is really a silent
no-op.

Dependencies are in named volumes (`backend-node-modules` and
`deploy-engine-node-modules`, which the deploy tool fills and accounts run on, and
`frontend-node-modules`, which the frontend fills) rather than in the host tree, because `better-sqlite3` and `bcrypt` are compiled for this
container's OS and arch. The host tree has none, so from the host, typecheck in a
container that mounts them, e.g. `docker compose run --rm --entrypoint bash deploy -c
'npm --prefix backend run typecheck'`.
If typecheck reports hundreds of "cannot find module" errors for things like `fs`,
those mounts aren't live — recreate the containers (`docker compose up -d`) rather
than believing the errors.
