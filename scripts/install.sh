#!/usr/bin/env bash
# Install Jarvis from a fresh clone, on a Linux host with Docker.
#
#   scripts/install.sh
#
# Then it prints the address to open and the setup code. After a failure, run it again:
# each step looks first, and does only what is missing. It deletes nothing. To update an
# install, use scripts/ship.sh.
#
# It sets up accounts (docs/accounts.md, "Turning it on") with their default settings. An
# install with settings of its own (ACCOUNTS_ROOT and the like) is done by hand.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

UNIT=jarvis-launcher
STATE=$HOME/.local/state/jarvis-accounts
die() { echo "✗ $*" >&2; exit 1; }
at_least() { [ "$(printf '%s\n' "$1" "$2" | sort -V | head -n 1)" = "$1" ]; }

# ── what it needs ────────────────────────────────────────────────────────────
missing=()
need() { missing+=("$1"); }
[ "$(id -u)" = 1000 ] || need 'to run as uid 1000, the user of the images'
for tool in git tar flock; do command -v "$tool" >/dev/null || need "$tool"; done
NODE=$(node -p 'process.execPath' 2>/dev/null || true)
at_least 22 "$(node -p 'process.versions.node' 2>/dev/null || echo 0)" || need 'Node 22 or later, on the host'
at_least 28 "$(docker version --format '{{.Server.Version}}' 2>/dev/null || echo 0)" || need 'Docker Engine 28 or later, running, that this user may use'
compose=$(docker compose version --short 2>/dev/null || echo 0)
at_least 2.24 "${compose#v}" || need 'Docker Compose 2.24 or later'
systemctl --user show-environment >/dev/null 2>&1 || need 'a systemd user session (log in as this user, not through su or sudo)'
[[ $PWD$NODE =~ ^[A-Za-z0-9_./@+-]+$ ]] || need 'a checkout, and a node, at a path without spaces or special characters'
[ "${#missing[@]}" = 0 ] || { printf '✗ needs %s\n' "${missing[@]}" >&2; exit 1; }

# ── what it must not touch ───────────────────────────────────────────────────
# The last line for a name wins, as for Compose. An empty one counts as none.
value() { sed -nE "s/^[[:space:]]*(export[[:space:]]+)?$1[[:space:]]*=[[:space:]]*[\"']?([^\"'[:space:]#]*).*/\2/p" .env 2>/dev/null | tail -n 1 || true; }
want() { local have; have=$(value "$1"); [ -z "$have" ] || [ "$have" = "$2" ] || die ".env says $1=$have, and this needs $1=$2. Nothing was changed"; }

unset COMPOSE_FILE COMPOSE_PROJECT_NAME
if compgen -e | grep -qE '^ACCOUNTS?_' || grep -qsE '^[[:space:]]*(export[[:space:]]+)?ACCOUNTS?_[A-Z_]+[[:space:]]*=[[:space:]]*[^[:space:]]' .env; then
  die 'accounts have settings of their own here (ACCOUNTS_…): install by hand, docs/accounts.md'
fi
# Data in the checkout, and accounts not on yet: from when Jarvis was a single install.
[ ! -e agent/data/jarvis.db ] || [[ $(value COMPOSE_FILE) == *:docker-compose.accounts.yml ]] \
  || die 'there is an older install here, with data. Install from another clone, and move it in: docs/accounts.md, "Moving an older install in"'

# Accounts use the images and volumes of a Compose project called jarvis.
projects=$(docker ps -a --filter label=com.docker.compose.project \
  --format '{{.Label "com.docker.compose.project"}}|{{.Label "com.docker.compose.project.working_dir"}}|{{.State}}') || die 'cannot list the containers'
while IFS='|' read -r project dir state; do
  [ "$project" != jarvis ] || [ "$dir" = "$PWD" ] || die "the Compose project jarvis is another checkout's: $dir"
  [ "$dir" != "$PWD" ] || [ "$state" != running ] || [ "$project" = jarvis ] || die "this checkout already runs as the Compose project $project, and this needs jarvis"
done <<< "$projects"

unit=$(systemctl --user cat "$UNIT" 2>/dev/null || true)
start=$(grep '^ExecStart=' <<< "${unit//%h/$HOME}" || true)
[ -z "$unit" ] || [[ $start == *[\ \"]"$PWD/accounts/launcher.mjs"* ]] || die "$UNIT.service belongs to another checkout: $start"
! grep -qE '^Environment.*(ACCOUNTS?_|LAUNCHER_)' <<< "$unit" || die "$UNIT.service has settings of its own: install by hand, docs/accounts.md"

# With the accounts file last. A list that already ends with it is fine, whatever else it has.
files=docker-compose.yml:$([ ! -f docker-compose.override.yml ] || echo docker-compose.override.yml:)docker-compose.accounts.yml
[[ $(value COMPOSE_FILE) == *:docker-compose.accounts.yml ]] || want COMPOSE_FILE "$files"
want COMPOSE_PROJECT_NAME jarvis

deployed() { git rev-parse -q --verify refs/jarvis/deployed >/dev/null; }
deployed || [ -z "$(git status --porcelain)" ] || die 'there are uncommitted changes, and only a commit can be installed'

# ── the steps ────────────────────────────────────────────────────────────────
# The release makes the network that the accounts file names, and the launcher the
# directory it mounts: both come before that file is listed in .env.
if [ ! -e "$STATE/releases/current" ] || ! docker network inspect jarvis-accounts jarvis-accounts-out >/dev/null 2>&1; then
  release=$(accounts/account.sh release)
  echo "· release $release"
fi

if [ -z "$unit" ]; then
  echo "· launcher: ~/.config/systemd/user/$UNIT.service"
  mkdir -p "$HOME/.config/systemd/user"
  cat > "$HOME/.config/systemd/user/$UNIT.service" <<END
[Unit]
Description=Starts Jarvis accounts for the router

[Service]
ExecStart=$NODE $PWD/accounts/launcher.mjs
# always: stopped with SIGTERM (a memory watchdog) it exits cleanly, which is no failure
Restart=always

[Install]
WantedBy=default.target
END
  systemctl --user daemon-reload
fi
if ! systemctl --user -q is-enabled "$UNIT" || ! systemctl --user -q is-active "$UNIT"; then systemctl --user enable --now "$UNIT"; fi
for _ in $(seq 20); do [ -e "$STATE/launcher/launcher.sock" ] && break; sleep 0.5; done
[ -e "$STATE/launcher/launcher.sock" ] || die "the launcher did not start: journalctl --user -u $UNIT"
# So that it runs without anyone logged in, and after a reboot.
me=$(id -un)
if [ "$(loginctl show-user "$me" -p Linger --value 2>/dev/null || true)" != yes ]; then
  loginctl enable-linger "$me" || die "run this, then this script again: sudo loginctl enable-linger $me"
fi

put() { [ -n "$(value "$1")" ] || { echo "· .env: $1=$2"; echo "$1=$2" >> .env; }; }
if [ -s .env ] && [ -n "$(tail -c 1 .env)" ]; then echo >> .env; fi
put COMPOSE_PROJECT_NAME jarvis
put COMPOSE_FILE "$files"

running=$(docker compose ps --status running --services)
for service in accounts-router frontend stt; do
  grep -qx "$service" <<< "$running" || { echo '· starting the shared services'; docker compose up -d; break; }
done
# The first start installs the frontend's dependencies and builds it, which the deploy
# needs. This goes through the frontend to the router, so it says that both are up.
ask() { docker compose exec -T frontend curl -fsS -m 3 "http://127.0.0.1:5173$1" 2>/dev/null; }
echo '· waiting for the frontend (the first time, a few minutes)'
for _ in $(seq 300); do ask /health >/dev/null && break; sleep 2; done
ask /health >/dev/null || die 'no answer: docker compose logs frontend accounts-router'

# Builds the images and fills the volumes that accounts run on. Without the e2e suite.
if ! deployed; then
  scripts/ship.sh --fast
  deployed || die 'the deploy did not finish: see above, then run this again'
fi
# The images accounts use and do not build: they never pull one themselves.
for image in $(sed -nE 's/^ +image: ([^$ ]+)$/\1/p' accounts/compose.yml | sort -u); do
  docker image inspect "$image" >/dev/null 2>&1 || docker pull "$image"
done

address=$(docker compose port frontend 5173 2>/dev/null || true)
address=${address/#0.0.0.0/localhost}
echo
echo "✓ Jarvis runs. Open ${address:+http://}${address:-it at the address your proxy gives it}"
if ask /api/auth/setup-status | grep -q '"needsSetup":true'; then
  code=$(docker compose logs --no-log-prefix accounts-router | sed -nE 's/.*First-run setup code: ([0-9a-f]+).*/\1/p' | tail -n 1)
  echo "  Setup code, for the first account: ${code:-see docker compose logs accounts-router}"
else
  echo '  The first account exists already: sign in.'
fi
