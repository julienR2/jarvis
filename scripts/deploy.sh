#!/usr/bin/env bash
# deploy.sh — put the code on disk live, up to what only the host can do.
#
# Prod runs without file watchers, so a saved edit is inert until this runs.
# It works out what changed since the last deploy, installs the dependencies of
# backend and engine if they are out of date, typechecks, runs the e2e suite, then
# builds the frontend: hashed assets copied in, index.html swapped last. A `claude`
# CLI bump lands with the dependencies: it ships in the Agent SDK, pinned in
# engine/package.json. What is for the host to run is reported.
#
# It restarts nothing. Accounts (docs/accounts.md) take their code from a release, made
# on the host after this, and their dependencies from the volumes this fills.
#
# Run it FROM THE HOST, never from inside Jarvis, through the script that also does
# the host's part (images, accounts):
#
#   scripts/ship.sh [--fast] [--dry-run] [--allow-dirty] [--all]
#
# The `deploy` service mounts the whole checkout and is not running otherwise. The
# agent cannot start it: its container has no Docker, and it mounts neither this
# script nor the backend/engine source writably. That is the point — what gets
# deployed is reviewed and committed by a person first.
set -euo pipefail

REPO=/jarvis
# The commit deployed last. In .git: no install's data, and nothing the agent mounts.
MARKER=refs/jarvis/deployed
FAST=0 DRY=0 ALLOW_DIRTY=0 FORCE_ALL=0
for a in "$@"; do
  case "$a" in
    --fast) FAST=1 ;;            # skip the e2e run
    --dry-run) DRY=1 ;;          # decide and report, change nothing
    --allow-dirty) ALLOW_DIRTY=1 ;;  # deploy uncommitted work (records HEAD anyway)
    --all) FORCE_ALL=1 ;;        # ignore the marker, treat everything as changed, reinstall dependencies
    -h|--help) sed -n '2,22p' "$0"; exit 0 ;;
    *) echo "unknown flag: $a" >&2; exit 2 ;;
  esac
done

cd "$REPO"
trap 'rm -rf "$REPO/frontend/dist-build"' EXIT
HEAD=$(git rev-parse HEAD)
SHORT=$(git rev-parse --short HEAD)
DIRTY_FILES=$(git status --porcelain | awk '{print $NF}')
DIRTY=$(printf '%s' "$DIRTY_FILES" | grep -c . || true)

if [ "$DIRTY" -gt 0 ] && [ "$ALLOW_DIRTY" = 0 ]; then
  echo "✗ $DIRTY uncommitted change(s). Commit first, or pass --allow-dirty."
  printf '%s\n' "$DIRTY_FILES" | sed 's/^/    /'
  exit 1
fi

LAST=$(git rev-parse -q --verify "$MARKER" || true)

# ── dependencies ─────────────────────────────────────────────────────────────
# The backend's volume and this container's own engine one, which are also what
# accounts run on, read-only. Compared with the lockfile rather than with the last
# commit: a new or half-filled volume counts as out of date too. npm keeps the
# record of what it installed, and leaves out what is for another platform.
installed() {
  python3 - "$REPO/$1" <<'PY'
import json,sys
have,want=(json.load(open(f"{sys.argv[1]}/{f}"))["packages"] for f in ("node_modules/.package-lock.json","package-lock.json"))
for path,p in want.items():
    if path and (path in have or not p.get("optional")) and have.get(path,{}).get("version")!=p.get("version"): sys.exit(1)
PY
}
# Installed aside first: accounts are running on the volume, and a failed `npm ci`
# leaves it empty. The record goes out first and in last, so that an interrupted
# copy counts as out of date.
install() {
  local to="$REPO/$1/node_modules" new
  new=$(mktemp -d)
  cp "$REPO/$1/package.json" "$REPO/$1/package-lock.json" "$new/"
  npm --prefix "$new" ci --no-audit --no-fund --no-update-notifier --loglevel error >/dev/null || { echo "✗ $1 npm ci failed — the installed dependencies were not touched"; exit 1; }
  rm -f "$to/.package-lock.json"
  find "$to" -mindepth 1 -maxdepth 1 -exec rm -rf {} +
  mv "$new/node_modules/.package-lock.json" "$new/record"
  cp -a "$new/node_modules/." "$to/"
  cp -a "$new/record" "$to/.package-lock.json"
  rm -rf "$new"
}
STALE=()
for svc in backend engine; do
  { [ "$FORCE_ALL" = 0 ] && installed "$svc" 2>/dev/null; } || STALE+=("$svc")
done

# ── what changed ─────────────────────────────────────────────────────────────
FE=0 BE=0 EN=0 FE_BLOCKED=0 HOST=()
if [ -z "$LAST" ] || [ "$FORCE_ALL" = 1 ]; then
  FE=1 BE=1 EN=1
  CHANGED="(all)"
else
  CHANGED=$( { git diff --name-only "$LAST" HEAD 2>/dev/null; printf '%s\n' "$DIRTY_FILES"; } | grep . | sort -u || true)
  while IFS= read -r f; do
    [ -z "$f" ] && continue
    case "$f" in
      frontend/package.json|frontend/package-lock.json) HOST+=("frontend dependencies changed — the frontend container installs them on start, and nothing in here can: on the host, docker compose up -d --force-recreate frontend") ;;
      # The preview server reads its proxy table once, at start — a build alone
      # does not carry a change here. Still built below, for the bundle side.
      frontend/vite.config.ts) FE=1; HOST+=("frontend/vite.config.ts changed — the preview proxy only reloads on \`docker compose up -d frontend\`") ;;
      frontend/*) FE=1 ;;
      # Their Dockerfiles included: scripts/ship.sh has built the images by now.
      backend/*) BE=1 ;;
      engine/*) EN=1 ;;
      */Dockerfile|docker-compose*.yml|*/docker-compose*.yml) HOST+=("$f — image/compose change: docker compose up -d (add --build for a Dockerfile change). It restarts the containers whose definition changed") ;;
      *) ;;  # agent/, docs, site, README: read at runtime or irrelevant
    esac
  done <<< "$CHANGED"
fi

# The frontend container builds dist/ as root; this deploys as uid 1000.
# The compose command chowns dist on start, but until that container has been
# recreated with it, nothing from here can write there — say so, don't half-copy.
if [ "$FE" = 1 ] && [ -d "$REPO/frontend/dist" ] && ! { [ -w "$REPO/frontend/dist" ] && [ -w "$REPO/frontend/dist/index.html" ]; }; then
  HOST+=("frontend/dist files are owned by $(stat -c %U "$REPO/frontend/dist/index.html") and not writable from here — on the host, recreate the frontend container once with the current compose: docker compose up -d frontend. Frontend NOT deployed.")
  FE=0; FE_BLOCKED=1
fi

echo "deploy $SHORT$( [ "$DIRTY" -gt 0 ] && echo " (+$DIRTY uncommitted)")"
[ -n "$LAST" ] && echo "· since $(git rev-parse --short "$LAST" 2>/dev/null || echo "$LAST"): $(printf '%s\n' "$CHANGED" | grep -c . || true) file(s)"
echo "· plan: frontend=$FE backend=$BE engine=$EN host=${#HOST[@]}"
[ "${#STALE[@]}" = 0 ] || echo "· dependencies to install: ${STALE[*]}"

if [ "$FE" = 0 ] && [ "$BE" = 0 ] && [ "$EN" = 0 ] && [ "${#HOST[@]}" = 0 ] && [ "${#STALE[@]}" = 0 ]; then
  echo "✓ nothing to deploy"
  [ "$DRY" = 1 ] || git update-ref "$MARKER" "$HEAD"
  exit 0
fi

# ── checks ───────────────────────────────────────────────────────────────────
if [ "$DRY" = 1 ] && [ "${#STALE[@]}" -gt 0 ]; then
  echo "· dry run — stopping here: the checks need those dependencies, and installing them would change what accounts run on"
  for h in "${HOST[@]:-}"; do [ -n "$h" ] && echo "  host: $h"; done
  exit 0
fi
for svc in "${STALE[@]}"; do echo "· installing $svc dependencies"; install "$svc"; done
[ "$BE" = 1 ] && { echo "· typecheck backend";  npm --prefix "$REPO/backend"  run -s typecheck >/dev/null || { echo "✗ backend typecheck failed"; npm --prefix "$REPO/backend" run -s typecheck 2>&1 | tail -15; exit 1; }; }
[ "$FE" = 1 ] && { echo "· typecheck frontend"; npm --prefix "$REPO/frontend" run -s typecheck >/dev/null || { echo "✗ frontend typecheck failed"; npm --prefix "$REPO/frontend" run -s typecheck 2>&1 | tail -15; exit 1; }; }
if [ "$EN" = 1 ]; then
  echo "· typecheck engine"; "$REPO/engine/node_modules/.bin/tsc" --noEmit -p "$REPO/engine" >/dev/null || { echo "✗ engine typecheck failed"; "$REPO/engine/node_modules/.bin/tsc" --noEmit -p "$REPO/engine" 2>&1 | tail -15; exit 1; }
fi
if [ "$FAST" = 0 ]; then
  # UI checks against a throwaway stack run.sh starts for the occasion: the same
  # tree that is about to be deployed, on a database created and deleted for the
  # run. Exit 3 means that stack could not start — nothing was tested, say so
  # and go on rather than blocking a deploy on the harness.
  echo "· e2e"
  set +e
  bash "$REPO/e2e/run.sh" > /tmp/deploy-e2e.log 2>&1
  E2E_RC=$?
  set -e
  if [ "$E2E_RC" = 0 ]; then
    echo "✓ e2e: $(grep -oE '[0-9]+ passed[^\n]*' /tmp/deploy-e2e.log | tail -1)"
  elif [ "$E2E_RC" = 3 ]; then
    echo "! e2e not run — $(tail -1 /tmp/deploy-e2e.log)"
  else
    echo "✗ e2e failed — nothing deployed. Details:"
    grep -E "✘|Error:|expect\(|Timeout|passed|failed|flaky" /tmp/deploy-e2e.log | head -30
    echo "  full log: /tmp/deploy-e2e.log"
    exit 1
  fi
fi

# Accounts (docs/accounts.md) run an exported release, not this checkout. Their
# router answering is the sign they are on: nothing here reads .env.
if { [ "$BE" = 1 ] || [ "$EN" = 1 ]; } && curl -fsS -m 2 -o /dev/null http://accounts-router:3000/health 2>/dev/null; then
  HOST+=("accounts run the previous release until restarted on this one: scripts/ship.sh does it next. After a deploy run by hand: accounts/account.sh release && accounts/account.sh restart-all")
fi

[ "$DRY" = 1 ] && { echo "· dry run — stopping here"; for h in "${HOST[@]:-}"; do [ -n "$h" ] && echo "  host: $h"; done; exit 0; }

# ── frontend ─────────────────────────────────────────────────────────────────
if [ "$FE" = 1 ]; then
  echo "· building frontend"
  cd "$REPO/frontend"
  rm -rf dist-build
  # --configLoader native: vite otherwise bundles vite.config.ts into
  # node_modules/.vite-temp, which is read-only from this container.
  ./node_modules/.bin/vite build --outDir dist-build --emptyOutDir --configLoader native --logLevel error
  [ -f dist-build/index.html ] || { echo "✗ build produced no index.html"; exit 1; }
  mkdir -p dist
  # Additive first: new hashed assets land next to the old ones, so a tab on
  # the old bundle can still lazy-load its chunks. index.html goes last, by a
  # same-directory rename — preview never serves a torn page, and the backend's
  # dist watcher (which triggers the reload banner) sees exactly that file change.
  for item in dist-build/*; do
    n=$(basename "$item")
    [ "$n" = index.html ] && continue
    if [ -d "$item" ]; then mkdir -p "dist/$n" && cp -a "$item/." "dist/$n/"
    else cp -a "$item" "dist/.$n.tmp" && mv -f "dist/.$n.tmp" "dist/$n"; fi
  done
  cp dist-build/index.html dist/.index.html.tmp && mv -f dist/.index.html.tmp dist/index.html
  # Prune assets that are neither in this build nor recent — yesterday's tabs
  # have had their banner; keep today's chunks for anyone still on them.
  for f in dist/assets/*; do
    [ -e "dist-build/assets/$(basename "$f")" ] && continue
    find "$f" -mmin +1440 -delete 2>/dev/null || true
  done
  rm -rf dist-build
  cd "$REPO"
  echo "✓ frontend deployed — open tabs get the reload banner"
fi

for h in "${HOST[@]:-}"; do [ -n "$h" ] && echo "! host: $h"; done

if [ "$FE_BLOCKED" = 1 ]; then
  echo "· marker not updated — rerun deploy after the host step so the frontend catches up"
else
  git update-ref "$MARKER" "$HEAD"
  echo "· recorded $SHORT as deployed ($MARKER)"
fi
