#!/usr/bin/env bash
# Start, stop and remove an account's containers (accounts/compose.yml).
#
#   account.sh up <id>        start it; prints `ready` once it answers
#   account.sh down <id>      stop it, keep everything
#   account.sh status <id>    ready | starting | stopped | absent
#   account.sh list           every account and its status
#   account.sh destroy <id> --yes [--delete-data]
#
# Takes an id and nothing else: no Compose option can come from the caller.
# Settings are environment variables, for whoever installs it (docs/accounts.md).
set -euo pipefail

REPO=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
ROOT=${ACCOUNTS_ROOT:-$HOME/.local/state/jarvis-accounts}
PREFIX=${ACCOUNTS_PROJECT_PREFIX:-jarvis-acct-}
NETWORK=${ACCOUNTS_NETWORK:-jarvis-accounts}
# First two octets of the accounts' subnets: .0 is the shared network, .1 to
# .254 one account each.
SUBNETS=${ACCOUNTS_SUBNETS:-10.213}

die() { echo "error: $*" >&2; exit 1; }

# One command at a time per account. Released when the script exits.
lock() { exec 9>"$ROOT/.$1.lock"; flock -w 120 9 || die 'busy'; }

# --env-file: Compose would otherwise read a .env from the current directory.
compose() {
  JARVIS_REPO=$REPO ACCOUNT_ID=$ID ACCOUNT_DATA=$DATA ACCOUNTS_NETWORK=$NETWORK \
  ACCOUNT_SUBNET="$SUBNETS.$(cat "$DATA/subnet").0/24" \
    docker compose --env-file /dev/null --progress quiet \
      -p "$PREFIX$ID" -f "$REPO/accounts/compose.yml" "$@"
}

status() {
  local up
  [ -f "$DATA/subnet" ] || { echo absent; return; }
  up=$(docker ps --filter "label=com.docker.compose.project=$PREFIX$ID" \
    --format '{{.Label "com.docker.compose.service"}} {{.Status}}')
  if [ -z "$up" ]; then echo stopped
  elif grep -q '^backend .*(healthy)' <<< "$up" && grep -q '^engine .*(healthy)' <<< "$up"; then echo ready
  else echo starting; fi
}

# The account's directories, and a fresh copy of the skills and rules the repo
# ships. Only what git tracks: the checkout's agent/ also holds the owner's own.
prepare() {
  local name
  # Docker would create it, owned by root.
  [ -d "$REPO/frontend/dist" ] || die 'the frontend is not built yet'
  mkdir -p "$DATA"/{data/engine,state,workspace/apps,uploads,skills,rules,home}
  if [ ! -f "$DATA/subnet" ]; then
    (
      flock 8
      for n in $(seq 1 254); do
        grep -qxs "$n" "$ROOT"/*/subnet || { echo "$n" > "$DATA/subnet"; exit; }
      done
      die 'no subnet left'
    ) 8>"$ROOT/.subnets.lock"
  fi
  while read -r name; do rm -rf "${DATA:?}/skills/$name"; done \
    < <(git -C "$REPO/agent" ls-files skills | cut -d/ -f2 | sort -u)
  find "$DATA/rules" -mindepth 1 -delete
  git -C "$REPO/agent" ls-files -z skills rules \
    | tar -C "$REPO/agent" --null -T - -cf - | tar -C "$DATA" -xf -
  docker network inspect "$NETWORK" >/dev/null 2>&1 \
    || docker network create --subnet "$SUBNETS.0.0/24" "$NETWORK" >/dev/null
}

CMD=${1:-}
ID=${2:-}
case "$CMD" in
  list) [ $# = 1 ] || die 'list takes no argument' ;;
  up|down|status|destroy)
    [[ $ID =~ ^[a-z2-7]{12}$ ]] || die 'bad account id'
    [ "$CMD" = destroy ] || [ $# = 2 ] || die 'unexpected argument' ;;
  *) sed -n '2,8p' "$0" >&2; exit 2 ;;
esac
umask 077
mkdir -p "$ROOT"
DATA=$ROOT/$ID

case "$CMD" in
  up)
    lock "$ID"
    if [ "$(status)" != ready ]; then
      prepare
      # Waits for the health checks of backend and engine.
      if ! out=$(compose up -d --wait --wait-timeout 90 2>&1); then
        die "did not start: $(tail -n 1 <<< "$out")"
      fi
    fi
    echo ready ;;
  down)
    [ "$(status)" != absent ] || die 'no such account'
    lock "$ID"
    compose stop >/dev/null 2>&1 || die 'did not stop'
    echo stopped ;;
  status) status ;;
  list)
    for f in "$ROOT"/*/subnet; do
      [ -f "$f" ] || continue
      DATA=$(dirname "$f"); ID=$(basename "$DATA")
      echo "$ID $(status)"
    done ;;
  destroy)
    [ "${3:-}" = --yes ] && [ $# -le 4 ] && [[ ${4:---delete-data} = --delete-data ]] \
      || die 'usage: destroy <id> --yes [--delete-data]'
    [ "$(status)" != absent ] || die 'no such account'
    lock "$ID"
    compose down --volumes --remove-orphans >/dev/null 2>&1 || die 'could not remove the containers'
    if [ "${4:-}" = --delete-data ]; then rm -rf "$DATA"; fi
    echo destroyed ;;
esac
