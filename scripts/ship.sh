#!/usr/bin/env bash
# Put the last commit live: the deploy, and around it what only the host can do.
#
#   scripts/ship.sh [--dry-run] [--fast] [--engine] [--all] [--allow-dirty]
#
#   1. rebuild the images whose Dockerfile changed;
#   2. run the deploy tool, with the same flags (scripts/deploy.sh);
#   3. where there are accounts (docs/accounts.md), move them to this commit and
#      restart the running ones, if it changes anything they run. That ends the
#      conversations running in them, as --engine does on the original install.
#
# Accounts' settings (ACCOUNTS_ROOT and the like), if any, go in the environment,
# as for accounts/account.sh.
#
# A script on the host, because the deploy container has no Docker, on purpose, and
# asking the launcher would give the router, which faces the internet, the same power.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

DRY=0 ALL=0
for a in "$@"; do
  case "$a" in
    --dry-run) DRY=1 ;;
    --all) ALL=1 ;;
    -h|--help) sed -n '2,14p' "$0"; exit 0 ;;
  esac
done
# Whether any of these files changed since that commit. Yes, if it is unknown.
changed() { local since=$1; shift; ! git diff --quiet "$since" HEAD -- "$@" 2>/dev/null; }

if changed refs/jarvis/deployed backend/Dockerfile engine/Dockerfile; then
  echo "· images to build: backend engine deploy"
  [ -z "$(git status --porcelain -- backend/Dockerfile engine/Dockerfile)" ] || { echo "✗ uncommitted change to a Dockerfile"; exit 1; }
  [ "$DRY" = 1 ] || docker compose build backend engine deploy
fi

docker compose run --rm deploy "$@"

# Accounts are on where this checkout's Compose has the router. The root it uses must be
# account.sh's: another install's, on the same host, may be the one at the default place.
HERE=$(docker compose config accounts-router 2>/dev/null | sed -nE 's#^ *source: (.*)/launcher$#\1#p' || true)
[ -n "$HERE" ] || exit 0
ROOT=${ACCOUNTS_ROOT:-$HOME/.local/state/jarvis-accounts}
[ "$HERE" = "$ROOT" ] || { echo "✗ deployed, but accounts not moved: theirs are in $HERE, not $ROOT. Set the variables their launcher runs with, and run this again"; exit 1; }
RELEASE=$(readlink "$ROOT/releases/current" || true)

ROUTER=0 ACCOUNTS=$ALL
if changed "$RELEASE" router; then ROUTER=1; fi
# What accounts/compose.yml mounts or builds on, from the release or from here.
if changed "$RELEASE" accounts backend engine agent .gitignore scripts/browser-mcp-watchdog.mjs; then ACCOUNTS=1; fi
if changed "$RELEASE" accounts/launcher.mjs; then echo "! the launcher changed: systemctl --user restart jarvis-launcher"; fi
if [ "$DRY" = 1 ]; then echo "· dry run — router restart=$ROUTER accounts restart=$ACCOUNTS"; exit 0; fi

if [ "$ROUTER" = 1 ]; then docker compose restart accounts-router; fi
echo "· accounts start on release $(accounts/account.sh release)"
if [ "$ACCOUNTS" = 1 ]; then
  accounts/account.sh restart-all || { echo "✗ start the ones above that failed again with: accounts/account.sh up <id>"; exit 1; }
fi
