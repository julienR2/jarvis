#!/usr/bin/env bash
# Start, stop and remove an account's containers (accounts/compose.yml).
#
#   account.sh up <id>        start it; prints `ready` once it answers
#   account.sh down <id>      stop it, keep everything
#   account.sh status <id>    ready | starting | stopped | absent
#   account.sh list           every account and its status
#   account.sh destroy <id> --yes [--delete-data]
#   account.sh release        make the last commit what accounts start on
#   account.sh restart-all    restart every running account, onto that release
#
# Takes an id and nothing else: no Compose option can come from the caller.
# Settings are environment variables, for whoever installs it (docs/accounts.md).
set -euo pipefail

REPO=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
ROOT=${ACCOUNTS_ROOT:-$HOME/.local/state/jarvis-accounts}
PREFIX=${ACCOUNTS_PROJECT_PREFIX:-jarvis-acct-}
NETWORK=${ACCOUNTS_NETWORK:-jarvis-accounts}
STT_URL=${ACCOUNTS_STT_URL:-http://stt:9000}
# First two octets of the accounts' subnets: .0 is the shared network, .1 to
# .254 one account each, .255 the network their proxies go out through.
SUBNETS=${ACCOUNTS_SUBNETS:-10.213}
# Accounts run an export of a commit, never the checkout, where an edit may be
# half done. Resolved here, once: a running account keeps the release it started on.
RELEASES=$ROOT/releases
RELEASE=$(readlink -e "$RELEASES/current" || true)

die() { echo "error: $*" >&2; exit 1; }

# One command at a time per account. Released when the script exits.
lock() { exec 9>"$ROOT/.$1.lock"; flock -w 120 9 || die 'busy'; }

# The time zone of the install: TZ in the checkout's .env, where the main stack
# takes its own. The one thing read from there. Not from our environment first: the
# launcher's and a shell's differ, and routines would move with whoever started it.
timezone() {
  local tz
  tz=$(sed -nE "s/^[[:space:]]*(export[[:space:]]+)?TZ=[\"']?([A-Za-z0-9_+\/-]*).*/\2/p" "$REPO/.env" 2>/dev/null | tail -n 1) || true
  echo "${tz:-${TZ:-UTC}}"
}

# This account's own ceilings, over the defaults of compose.yml: $DATA/limits.env, a
# few KEY=value lines that the operator writes (no container mounts the file). Not
# sourced, and only these keys with only these values: the rest of what Compose is
# given says what gets mounted where.
limits() {
  local line key value ok n=0
  [ -e "$DATA/limits.env" ] || return 0
  while IFS= read -r line || [ -n "$line" ]; do
    n=$((n + 1))
    [[ $line =~ ^[[:space:]]*(#.*)?$ ]] && continue
    key=${line%%=*} value=${line#*=}
    case "$key" in
      ACCOUNT_ENGINE_MEM|ACCOUNT_BACKEND_MEM) ok='^[1-9][0-9]{0,5}[mg]$' ;;
      ACCOUNT_ENGINE_CPUS) ok='^([1-9][0-9]{0,2}(\.[0-9]{1,2})?|0\.[1-9][0-9]?)$' ;;
      ACCOUNT_ENGINE_PIDS|ACCOUNT_ENGINE_SESSIONS) ok='^[1-9][0-9]{0,5}$' ;;
      *) die "limits.env, line $n: not a setting it takes" ;;
    esac
    [[ $value =~ $ok ]] || die "limits.env, line $n: bad value for $key"
    export "$key=$value"
  done < "$DATA/limits.env"
}

# --env-file: Compose would otherwise read a .env from the current directory.
compose() {
  JARVIS_REPO=$REPO ACCOUNT_RELEASE=${RELEASE:-/none} ACCOUNT_RELEASE_NAME=$(basename "${RELEASE:-none}") \
  ACCOUNT_ID=$ID ACCOUNT_DATA=$DATA ACCOUNTS_NETWORK=$NETWORK \
  ACCOUNTS_STT_URL=$STT_URL ACCOUNT_STT_HOST=$(sed -E 's#^[a-z]+://([^:/]+).*#\1#' <<< "$STT_URL") \
  ACCOUNT_TZ=$(timezone) \
  ACCOUNT_BROWSER_PASSWORD=$(cat "$DATA/browser-password" 2>/dev/null || echo unset) \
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
  elif grep -q '^acct-backend .*(healthy)' <<< "$up" && grep -q '^engine .*(healthy)' <<< "$up" \
    && grep -q '^egress Up' <<< "$up"; then echo ready
  else echo starting; fi
}

accounts() {
  local f
  for f in "$ROOT"/*/subnet; do
    if [ -f "$f" ]; then basename "$(dirname "$f")"; fi
  done
}

# The two shared networks (compose.yml says what each is for).
network() {
  docker network inspect "$NETWORK" >/dev/null 2>&1 \
    || docker network create --subnet "$SUBNETS.0.0/24" --internal \
      -o com.docker.network.bridge.gateway_mode_ipv4=isolated "$NETWORK" >/dev/null
  docker network inspect "$NETWORK-out" >/dev/null 2>&1 \
    || docker network create --subnet "$SUBNETS.255.0/24" \
      -o com.docker.network.bridge.enable_icc=false "$NETWORK-out" >/dev/null
}

# The commit's files, plus the mount points Docker cannot create in a read-only
# mount. The build (frontend/dist) is not in git: accounts share the deployed one.
release() {
  local sha old used
  sha=$(git -C "$REPO" rev-parse --short HEAD)
  mkdir -p "$RELEASES"
  if [ ! -d "$RELEASES/$sha" ]; then
    rm -rf "$RELEASES/.new"
    mkdir "$RELEASES/.new"
    git -C "$REPO" archive HEAD | tar -xf - -C "$RELEASES/.new"
    mkdir "$RELEASES/.new"/{backend,engine}/node_modules
    mv -T "$RELEASES/.new" "$RELEASES/$sha"
  fi
  touch "$RELEASES/$sha"
  ln -sfn "$sha" "$RELEASES/.current"
  mv -T "$RELEASES/.current" "$RELEASES/current"
  # Keep the last three, and any older one an account is still running.
  while read -r old; do
    used=$(docker ps -q --filter "label=jarvis.release=$old")
    [ -n "$used" ] || rm -rf "${RELEASES:?}/$old"
  done < <(find "$RELEASES" -mindepth 1 -maxdepth 1 -type d -printf '%T@ %f\n' | sort -rn | tail -n +4 | cut -d' ' -f2)
  echo "$sha"
}

# The account's directories, and a fresh copy of the release's skills and rules.
prepare() {
  local dir
  [ -n "$RELEASE" ] || die 'no release yet: run account.sh release'
  # Docker would create it, owned by root.
  [ -d "$REPO/frontend/dist" ] || die 'the frontend is not built yet'
  mkdir -p "$DATA"/{data/{engine,gateway,swap},ca,trust/chromium,state,workspace/apps,uploads,skills,rules,home,browser}
  # Between the backend and the watchable browser; nobody types it.
  if [ ! -s "$DATA/browser-password" ]; then
    od -An -N16 -tx1 /dev/urandom | tr -d ' \n' > "$DATA/browser-password"
  fi
  if [ ! -f "$DATA/subnet" ]; then
    (
      flock 8
      for n in $(seq 1 254); do
        grep -qxs "$n" "$ROOT"/*/subnet || { echo "$n" > "$DATA/subnet"; exit; }
      done
      die 'no subnet left'
    ) 8>"$ROOT/.subnets.lock"
  fi
  for dir in "$RELEASE"/agent/skills/*; do rm -rf "${DATA:?}/skills/$(basename "$dir")"; done
  find "$DATA/rules" -mindepth 1 -delete
  cp -R "$RELEASE/agent/skills" "$RELEASE/agent/rules" "$DATA/"
  network
}

CMD=${1:-}
ID=${2:-}
case "$CMD" in
  list|release|restart-all) [ $# = 1 ] || die "$CMD takes no argument" ;;
  up|down|status|destroy)
    [[ $ID =~ ^[a-z2-7]{12}$ ]] || die 'bad account id'
    [ "$CMD" = destroy ] || [ $# = 2 ] || die 'unexpected argument' ;;
  *) sed -n '2,10p' "$0" >&2; exit 2 ;;
esac
umask 077
mkdir -p "$ROOT"
DATA=$ROOT/$ID

case "$CMD" in
  up)
    lock "$ID"
    if [ "$(status)" != ready ]; then
      limits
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
    for ID in $(accounts); do
      DATA=$ROOT/$ID
      echo "$ID $(status)"
    done ;;
  release)
    lock releases
    release
    network ;;
  restart-all)
    failed=0
    for ID in $(accounts); do
      DATA=$ROOT/$ID
      case "$(status)" in stopped|absent) continue ;; esac
      # Each its own run: one that fails must not leave the others down. The limits
      # first: a mistake there must not stop an account that runs.
      if out=$( (limits) 2>&1 && "$REPO/accounts/account.sh" down "$ID" 2>&1 && "$REPO/accounts/account.sh" up "$ID" 2>&1); then
        echo "$ID ready"
      else
        echo "$ID $(tail -n 1 <<< "$out")"; failed=1
      fi
    done
    exit "$failed" ;;
  destroy)
    [ "${3:-}" = --yes ] && [ $# -le 4 ] && [[ ${4:---delete-data} = --delete-data ]] \
      || die 'usage: destroy <id> --yes [--delete-data]'
    [ "$(status)" != absent ] || die 'no such account'
    lock "$ID"
    compose down --volumes --remove-orphans >/dev/null 2>&1 || die 'could not remove the containers'
    if [ "${4:-}" = --delete-data ]; then rm -rf "$DATA"; fi
    echo destroyed ;;
esac
