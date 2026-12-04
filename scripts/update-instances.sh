#!/usr/bin/env bash
# Bring other instances of Jarvis on this host to the code of this checkout.
#
#   scripts/update-instances.sh [--dry-run] <clone dir>...
#   scripts/update-instances.sh ../shandra ../xavier
#
# One person, one instance: each is a clone of this repo with its own agent/
# (data, workspace), its own docker-compose.override.yml and compose project.
# This checkout is where changes are made, reviewed and committed; the others
# only ever follow it. For each clone given:
#
#   1. refuse if it has local changes (an instance carries no code of its own);
#   2. fast-forward its branch to this checkout's HEAD — straight from here,
#      so nothing needs to be pushed anywhere first;
#   3. rebuild the images whose build context changed (engine, backend, stt);
#   4. run its own deploy (typecheck, e2e, build, restart), engine included.
#
# Run from the host. It stops at the first instance that fails, leaving the
# ones after it untouched.
set -euo pipefail

SRC=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
DRY=0
CLONES=()
for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY=1 ;;
    *) CLONES+=("$arg") ;;
  esac
done
[ "${#CLONES[@]}" -gt 0 ] || { sed -n '2,5p' "$0"; exit 2; }

BRANCH=$(git -C "$SRC" branch --show-current)
TARGET=$(git -C "$SRC" rev-parse HEAD)
[ -z "$(git -C "$SRC" status --porcelain)" ] || { echo "✗ $SRC has uncommitted changes — commit first."; exit 1; }

for clone in "${CLONES[@]}"; do
  dir=$(cd "$clone" && pwd)
  name=$(basename "$dir")
  echo "── $name"
  [ "$dir" != "$SRC" ] || { echo "✗ that is this checkout — deploy it with: docker compose run --rm deploy"; exit 1; }

  if [ -n "$(git -C "$dir" status --porcelain)" ]; then
    echo "✗ local changes in $dir — an instance carries no code of its own:"
    git -C "$dir" status --short | sed 's/^/    /'
    exit 1
  fi

  from=$(git -C "$dir" rev-parse HEAD)
  if [ "$from" = "$TARGET" ]; then echo "· already at $(git -C "$SRC" rev-parse --short HEAD)"; continue; fi
  # The clone's HEAD must be an ancestor of ours: only ever a fast-forward.
  git -C "$SRC" merge-base --is-ancestor "$from" "$TARGET" 2>/dev/null \
    || { echo "✗ $name is at $(git -C "$dir" rev-parse --short HEAD), which this checkout does not contain"; exit 1; }

  behind=$(git -C "$SRC" rev-list --count "$from..$TARGET")
  rebuild=()
  for svc in engine backend stt; do
    git -C "$SRC" diff --quiet "$from" "$TARGET" -- "$svc/Dockerfile" || rebuild+=("$svc")
  done
  echo "· $behind commit(s) behind${rebuild[*]:+ — rebuild: ${rebuild[*]}}"
  [ "$DRY" = 0 ] || continue

  git -C "$dir" pull --quiet --ff-only "$SRC" "$BRANCH"
  (
    cd "$dir"
    # A new image, new mounts or new volumes only take effect on a recreate.
    [ "${#rebuild[@]}" = 0 ] || docker compose build "${rebuild[@]}"
    docker compose up -d
    docker compose run --rm deploy --engine
  )
  echo "✓ $name at $(git -C "$dir" rev-parse --short HEAD)"
done
