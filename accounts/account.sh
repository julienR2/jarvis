#!/usr/bin/env bash
# Start, stop and remove an account's containers (accounts/compose.yml).
#
#   account.sh up <id>        start it; prints `ready` once it answers
#   account.sh down <id>      stop it, keep everything
#   account.sh status <id>    ready | starting | stopped | absent
#   account.sh list           every account and its status
#   account.sh running        the ids of those with a container running
#   account.sh destroy <id> --yes [--delete-data]
#   account.sh release        make the last commit what accounts start on
#   account.sh restart-all    restart every running account, onto that release
#   account.sh import-original [--from <checkout>] [--dry-run] [--email <email>]
#                             copy an original install's data into a new account:
#                             this checkout's, or another one's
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
# Only limits.env sets it, for one account.
unset ACCOUNT_TZ
# Accounts run an export of a commit, never the checkout, where an edit may be
# half done. Resolved here, once: a running account keeps the release it started on.
RELEASES=$ROOT/releases
RELEASE=$(readlink -e "$RELEASES/current" || true)

die() { echo "error: $*" >&2; exit 1; }

# One command at a time per account. Released when the script exits.
lock() { exec 9>"$ROOT/.$1.lock"; flock -w 120 9 || die 'busy'; }

# The time zone of the install: TZ in the checkout's .env, where the main stack
# takes its own. The one thing this script reads from there. Not from our environment
# first: the launcher's and a shell's differ, and routines would move with whoever
# started it.
timezone() {
  local tz
  tz=$(sed -nE "s/^[[:space:]]*(export[[:space:]]+)?TZ=[\"']?([A-Za-z0-9_+\/-]*).*/\2/p" "$REPO/.env" 2>/dev/null | tail -n 1) || true
  echo "${tz:-${TZ:-UTC}}"
}

# This account's own ceilings, over the defaults of compose.yml, and its time zone, over
# the install's: $DATA/limits.env, a few KEY=value lines that the operator writes (no
# container mounts the file). Not sourced, and only these keys with only these values:
# the rest of what Compose is given says what gets mounted where.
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
      ACCOUNT_TZ) ok='^[A-Za-z][A-Za-z0-9_+-]*(/[A-Za-z0-9_+-]+)*$' ;;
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
  ACCOUNT_TZ=${ACCOUNT_TZ:-$(timezone)} \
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

# From Docker, not from the directories: a deleted account leaves its own behind. Only
# this install's: another one on this host has another prefix.
running() {
  local projects project
  projects=$(docker ps --filter label=com.docker.compose.project --format '{{.Label "com.docker.compose.project"}}') \
    || die 'cannot tell which accounts run'
  for project in $(sort -u <<< "$projects"); do
    if [[ $project == "$PREFIX"* && ${project#"$PREFIX"} =~ ^[a-z2-7]{12}$ ]]; then echo "${project#"$PREFIX"}"; fi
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
  local skill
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
  # What the last start copied goes too: a skill that no longer ships would stay, as if
  # it were the person's own. No container mounts the list. Written before the copy, so
  # that it names whatever an interrupted one leaves.
  ls "$RELEASE/agent/skills" > "$DATA/shipped-skills.new"
  while IFS= read -r skill; do
    [ -z "$skill" ] || rm -rf "${DATA:?}/skills/$skill"
  done < <(cat "$DATA/shipped-skills" "$DATA/shipped-skills.new" 2>/dev/null)
  mv -T "$DATA/shipped-skills.new" "$DATA/shipped-skills"
  find "$DATA/rules" -mindepth 1 -delete
  cp -R "$RELEASE/agent/skills" "$RELEASE/agent/rules" "$DATA/"
  network
}

# The checkout of the original install: this one, or the one import-original --from names.
FROM=$REPO

# Compose and git as that checkout has them, without writing to it. Our environment is
# about this install.
original_compose() (
  cd "$FROM"
  [ "$FROM" = "$REPO" ] || unset COMPOSE_FILE COMPOSE_PROJECT_NAME COMPOSE_PROFILES COMPOSE_ENV_FILES TZ
  docker compose "$@"
)
original_git() { git --no-optional-locks -c core.fsmonitor=false -C "$FROM" "$@"; }

# The services of a Compose project that run, and those among them that write the data.
services() {
  docker ps --filter "label=com.docker.compose.project=$1" --format '{{.Label "com.docker.compose.service"}}' \
    | sort -u | tr '\n' ' '
}
stop_it() {
  if [ "$FROM" = "$REPO" ]; then echo "docker compose stop $1"; else echo "(cd $(printf %q "$FROM") && docker compose stop ${1% })"; fi
}
writers() { services "$1" | tr ' ' '\n' | grep -xE 'backend|engine|playwright|chromium|browser-mcp' | tr '\n' ' ' || true; }

# The names the original backend and engine can resolve: its services, and every
# container on their Docker networks, by name and alias. The importer has no
# network to ask. The networks are read from those two containers, which a stopped
# install still has; once they are gone, from the Compose config.
reachable() {
  local project=$1 config=$2 networks network ids
  original_compose config --services || return 1
  ids=$(docker ps -aq --filter "label=com.docker.compose.project=$project" --filter label=com.docker.compose.service=backend
    docker ps -aq --filter "label=com.docker.compose.project=$project" --filter label=com.docker.compose.service=engine) || return 1
  if [ -n "$ids" ]; then
    networks=$(docker inspect -f '{{range $name, $_ := .NetworkSettings.Networks}}{{println $name}}{{end}}' $ids) || return 1
  else
    networks=$(sed -n '/^  "networks": {/,/^  }/s/^      "name": "\(.*\)",\{0,1\}$/\1/p' <<< "$config")
  fi
  for network in $(sort -u <<< "$networks"); do
    ids=$(docker ps -aq --filter "network=$network") || return 1
    [ -n "$ids" ] || continue
    docker inspect -f "{{println .Name}}{{with index .NetworkSettings.Networks \"$network\"}}{{range .Aliases}}{{println .}}{{end}}{{range .DNSNames}}{{println .}}{{end}}{{end}}" $ids \
      | sed 's#^/##' || return 1
  done
}

# A container over the original data, read-only: import-original.mjs has the map.
shipped() { original_git ls-tree --name-only HEAD "agent/$1/" | sed 's#.*/##'; }
importer() {
  local home=$1 cmd=$2; shift 2
  docker run --rm -i --init --pull never --network none \
    -e SHIPPED_SKILLS="$(shipped skills)" -e SHIPPED_RULES="$(shipped rules)" \
    -e EDITED="$(original_git status --porcelain -- agent | cut -c4-)" \
    -v "$REPO/accounts/import-original.mjs:/repo/accounts/import-original.mjs:ro" \
    -v "$REPO/backend/src/connector-hosts.ts:/repo/backend/src/connector-hosts.ts:ro" \
    -v "$FROM/agent:/from/agent:ro" ${home:+-v "$home:/from/home:ro"} "$@" \
    node:25 node /repo/accounts/import-original.mjs "$cmd"
}

register() { docker compose --progress quiet run --rm --no-deps -T accounts-router node src/register.ts "$@" < /dev/null; }

# What an import that did not finish leaves: nothing. In a container, since part of
# it may still be root's.
undo_import() {
  docker run --rm --pull never --network none -v "$DATA:/to" node:25 find /to -mindepth 1 -delete || true
  rmdir "$DATA" 2>/dev/null || echo "left behind, to delete: $DATA" >&2
}

import_original() {
  local dry='' email='' other=() config project home running root names
  while [ $# -gt 0 ]; do
    case "$1" in
      --dry-run) dry=1 ;;
      --email) email=${2:-}; [ -n "$email" ] || die '--email takes an email'; shift ;;
      --from)
        [ -n "${2:-}" ] && FROM=$(readlink -e -- "$2") && [ -d "$FROM/agent" ] && [ -f "$FROM/docker-compose.yml" ] \
          && [ "$(original_git rev-parse --show-toplevel)" = "$FROM" ] || die '--from takes the checkout of an install'
        [ ! "$FROM" -ef "$REPO" ] || FROM=$REPO
        shift ;;
      *) die 'usage: import-original [--from <checkout>] [--dry-run] [--email <email>]' ;;
    esac
    shift
  done
  cd "$REPO"
  if [ "$FROM" != "$REPO" ]; then
    other=(-e FROM_OTHER=1 -e INSTALL_TZ="$(timezone)" -e ACCOUNT_SKILLS="$(git ls-tree --name-only HEAD agent/skills/ | sed 's#.*/##')")
  fi
  config=$(original_compose config --format json) || die 'cannot read the Compose files'
  project=$(sed -nE 's/^  "name": "(.*)",?$/\1/p' <<< "$config")
  [ -n "$project" ] || die 'cannot tell the Compose project'
  home=$(docker volume ls -q --filter "label=com.docker.compose.project=$project" --filter 'label=com.docker.compose.volume=engine-home')

  root=$(docker compose config accounts-router 2>/dev/null | sed -nE 's#^ *source: (.*)/launcher$#\1#p' || true)
  running=$(writers "$project")
  names=$(reachable "$project" "$config") || die 'cannot tell which names the original install reaches'
  if [ -z "$dry" ]; then
    [ -n "$RELEASE" ] || die 'no release yet: run account.sh release'
    [ -n "$root" ] || die 'accounts are not turned on here (docs/accounts.md, "Turning it on")'
    [ "$root" = "$ROOT" ] || die "the accounts of this install are in $root, not $ROOT: set the variables its launcher runs with"
    [ -z "$running" ] || die "the original install is running, stop it first: $(stop_it "$running")"
  fi

  ID=$(head -c 400 /dev/urandom | LC_ALL=C tr -dc 'a-z2-7' | cut -c1-12)
  DATA=$ROOT/$ID
  # Also without --dry-run: it refuses what cannot be moved, and shows what will change.
  email=$(importer "$home" plan -e EMAIL="$email" -e ACCOUNT_ID="$([ -n "$dry" ] || echo "$ID")" \
    -e REACHABLE="$names" "${other[@]}" \
    -e FREE_BYTES="$(df -B1 --output=avail "$ROOT" | tail -n 1 | tr -d ' ')" <<< "$config") || exit 1
  if [ -n "$root" ]; then register --check "$email" || exit 1; fi
  if [ -n "$dry" ]; then
    [ -n "$root" ] || echo 'To do first: turn accounts on (docs/accounts.md, "Turning it on").'
    [ -z "$running" ] || echo "To do first: $(stop_it "$running")"
    echo 'Dry run: nothing was copied.'
    return
  fi

  mkdir "$DATA"
  trap undo_import EXIT
  echo 'Copying...' >&2
  importer "$home" copy -v "$DATA:/to" < /dev/null || die 'the copy failed'
  [ -z "$(writers "$project")" ] || die 'the original install was started during the copy'
  register "$ID" "$email" >&2 || die 'the router did not take the account'
  trap - EXIT
  if [ "$FROM" != "$REPO" ]; then
    running=$(services "$project")
    cat <<END
Copied into account $ID. The original data is as it was. What is left, in this order:

  1. Its ceilings, if the defaults are too low, and its time zone, if the list above gives
     one (docs/accounts.md, "Limits"): $DATA/limits.env
  2. Stop that install, and never start it again: its routines would run twice.
       $(if [ -n "$running" ]; then stop_it "$running"; else echo 'Nothing of it runs now.'; fi)
  3. accounts/account.sh up $ID
  4. docker compose restart accounts-router

Then the checks of docs/accounts.md, "Moving an original install into an account".
END
    return
  fi
  cat <<END
Copied into account $ID. The original data is as it was. What is left, in this order:

  1. Its ceilings, if the defaults are too low (docs/accounts.md, "Limits"): $DATA/limits.env
  2. In $REPO/.env, so that nothing starts the original again, its routines with it:
       ORIGINAL_INSTALL=0
  3. accounts/account.sh up $ID
  4. docker compose up -d        # removes the original containers
  5. docker compose restart accounts-router

Then the checks of docs/accounts.md, "Moving an original install into an account".
END
}

CMD=${1:-}
ID=${2:-}
case "$CMD" in
  list|running|release|restart-all) [ $# = 1 ] || die "$CMD takes no argument" ;;
  import-original) ID= ;;
  up|down|status|destroy)
    [[ $ID =~ ^[a-z2-7]{12}$ ]] || die 'bad account id'
    [ "$CMD" = destroy ] || [ $# = 2 ] || die 'unexpected argument' ;;
  *) sed -n '2,14p' "$0" >&2; exit 2 ;;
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
  running) running ;;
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
  import-original)
    lock import
    shift
    import_original "$@" ;;
  destroy)
    [ "${3:-}" = --yes ] && [ $# -le 4 ] && [[ ${4:---delete-data} = --delete-data ]] \
      || die 'usage: destroy <id> --yes [--delete-data]'
    [ "$(status)" != absent ] || die 'no such account'
    lock "$ID"
    compose down --volumes --remove-orphans >/dev/null 2>&1 || die 'could not remove the containers'
    if [ "${4:-}" = --delete-data ]; then rm -rf "$DATA"; fi
    echo destroyed ;;
esac
