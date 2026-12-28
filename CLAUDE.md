# Jarvis — Personal AI Assistant

A self-hosted, full-stack AI assistant powered by Claude Code CLI, with a chat web interface, voice input, scheduled automation, and file management.

## Git Integration

The Jarvis repo itself is git-controlled. Changes can be reviewed (diff), committed, or reverted through the API. The backend mounts the whole repo at `/jarvis` (working dir), so source, agent config, workspace, and data all live under one tree.

**The agent's container (engine) does not, and the agent does not change
Jarvis.** It sees its workspace and CLI state read-write, and the engine,
skills, rules and agent CLAUDE.md read-only — no frontend, backend or e2e.
`agent/data` — the DB,
`secrets.json` — is hidden behind a tmpfs, and it gets no `.env`. Its few
credentials come from `agent/data/engine/credentials.json`, a mirror the backend
writes (`backend/src/secrets.ts`). Skills change through `/internal/skills`,
which refuses the built-in ones. See the comment on the engine service in
`docker-compose.yml`, and keep that boundary when adding mounts or env.

**Deploying** happens from the host only, after review and commit:

```bash
scripts/ship.sh [--dry-run] [--fast] [--engine] [--all]
```

It runs the deploy tool (`docker compose run --rm deploy`, `scripts/deploy.sh`),
then moves accounts to the new commit and restarts them if it changes what they run
(`docs/accounts.md`). Run it right after updating the checkout: accounts mix files of
the checkout (`accounts/`) with code of their release.

The deploy tool installs backend and engine dependencies when the lockfiles changed,
typechecks, runs the e2e suite, builds the frontend into `dist/`, and restarts
the original install's backend (and, with `--engine`, its engine), unless `.env` says
`ORIGINAL_INSTALL=0`. The commit deployed last is the git ref `refs/jarvis/deployed`.
The agent cannot run it. It never loads the engine's own `node_modules`, and runs with
a fixed `PATH`, no `.env` and no Docker — keep it that way: nothing it executes may
come from a path the agent can write.

**Showing a change**: prod serves the last deployed build, so a page cannot be
previewed by pointing at it. Instead `e2e/` starts a throwaway stack on demand —
the source on disk, its own `mktemp` database seeded with fixtures, a vite dev
server and a stub engine — and `e2e/shot.sh --out <dir> <route>…` screenshots
it. About ten seconds, and prod's data is never opened. It runs wherever the
suite does: in the deploy container, not in the agent's.

**Recovery strategy**: done with git on the host, in the repo. First discard
uncommitted changes (`git restore`, or `git clean` for new files). If the repo
is clean but still broken, revert the last commit (`git revert HEAD`). Either way the running code only changes after a
deploy — or, if the backend itself is down, after `docker compose up -d` on the
host.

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

Each service installs its dependencies into its own named volume
(`backend-node-modules`, `frontend-node-modules`, `engine-node-modules`) rather than
into the host tree, because `better-sqlite3` and `bcrypt` are compiled for this
container's OS and arch. The host tree has none, so from the host, typecheck in a
container that mounts them, e.g. `docker compose run --rm --entrypoint bash deploy -c
'npm --prefix backend run typecheck'`.
If typecheck reports hundreds of "cannot find module" errors for things like `fs`,
those mounts aren't live — recreate the containers (`docker compose up -d`) rather
than believing the errors.
