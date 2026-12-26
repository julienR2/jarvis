#!/usr/bin/env bash
# deploy.sh — put the code on disk into the running Jarvis.
#
# Prod runs without file watchers, so a saved edit is inert until this runs.
# It works out which services changed since the last deploy, typechecks them,
# runs the e2e suite, and applies each the cheapest safe way:
#
#   frontend  build, copy hashed assets in, swap index.html last
#   backend   POST /internal/restart, wait for /health
#   engine    POST /restart to the engine (only with --engine: it ends every
#             running conversation's Claude process; --resume brings the context
#             back). This is also how a `claude` CLI bump lands — it ships in the
#             Agent SDK, pinned in engine/package.json, installed on the engine's start.
#   Dockerfile / compose / frontend deps   reported for the host to run
#   android   the Jarvis Launcher APK (docs/launcher.md), only with --android:
#             unit tests, a signed release build, then the APK and its version
#             file into agent/data/launcher, which the instance serves. Without
#             the flag a deploy only says when android/ changed since that APK.
#
# Run it FROM THE HOST, never from inside Jarvis:
#
#   docker compose run --rm deploy [--fast] [--dry-run] [--allow-dirty] [--engine] [--android] [--all]
#
# The `deploy` service mounts the whole repo, data included, and is not running
# otherwise. The agent cannot start it: its container has no Docker, and it
# mounts neither this script nor the backend/engine source writably. That is the
# point — what gets deployed is reviewed and committed by a person first.
set -euo pipefail

REPO=/jarvis
MARKER="$REPO/agent/data/deployed.json"
FAST=0 DRY=0 ALLOW_DIRTY=0 ENGINE_OK=0 ANDROID=0 FORCE_ALL=0
for a in "$@"; do
  case "$a" in
    --fast) FAST=1 ;;            # skip the e2e run
    --dry-run) DRY=1 ;;          # decide and report, change nothing
    --allow-dirty) ALLOW_DIRTY=1 ;;  # deploy uncommitted work (records HEAD anyway)
    --engine) ENGINE_OK=1 ;;     # allowed to restart the engine
    --android) ANDROID=1 ;;      # build and publish the launcher APK
    --all) FORCE_ALL=1 ;;        # ignore the marker, treat everything as changed
    -h|--help) sed -n '2,24p' "$0"; exit 0 ;;
    *) echo "unknown flag: $a" >&2; exit 2 ;;
  esac
done

# The backend's secret, for its /internal/restart and the engine's /restart.
# From .env when pinned there, else the file the backend generated.
: "${INTERNAL_SECRET:=$(python3 -c "import json;print(json.load(open('$REPO/agent/data/secrets.json'))['internal'])" 2>/dev/null || true)}"
: "${BACKEND_URL:=http://backend:3005}"
: "${ENGINE_URL:=http://engine:3010}"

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

LAST=$(python3 -c "import json;print(json.load(open('$MARKER'))['commit'])" 2>/dev/null || true)

# ── what changed ─────────────────────────────────────────────────────────────
FE=0 BE=0 EN=0 FE_BLOCKED=0 HOST=() NOTES=()
if [ -z "$LAST" ] || [ "$FORCE_ALL" = 1 ]; then
  FE=1 BE=1 EN=1
  CHANGED="(all)"
  if [ -z "$LAST" ]; then
    # First run: nothing to diff against. Bring frontend and backend in line
    # with disk; leave the engine alone unless asked — it is what you are
    # talking through, and there is no evidence it changed.
    echo "· no deploy marker yet — frontend and backend treated as changed, engine only with --engine"
    [ "$ENGINE_OK" = 1 ] || EN=0
  fi
else
  CHANGED=$( { git diff --name-only "$LAST" HEAD 2>/dev/null; printf '%s\n' "$DIRTY_FILES"; } | grep . | sort -u || true)
  while IFS= read -r f; do
    [ -z "$f" ] && continue
    case "$f" in
      frontend/package.json|frontend/package-lock.json) HOST+=("frontend dependencies changed — the frontend container installs them on start, and nothing in here can: on the host, docker compose up -d --force-recreate frontend") ;;
      # Backend and engine install their dependencies on start too, but the
      # typecheck below runs against the modules already installed — so a new
      # dependency fails it until the service has restarted once. Say so.
      backend/package.json|backend/package-lock.json) BE=1; NOTES+=("backend dependencies changed — they install on its restart; if the typecheck fails on a missing module, restart it first (docker compose restart backend) and rerun deploy") ;;
      # The `claude` CLI ships in one of these (the Agent SDK), so a version bump takes
      # this same path: an engine restart, no image rebuild, no Docker.
      engine/package.json|engine/package-lock.json) EN=1; NOTES+=("engine dependencies changed (the claude CLI ships in the Agent SDK) — they install on its restart; if the engine typecheck fails on a missing module, deploy with --engine (it restarts) and rerun deploy afterwards") ;;
      # The preview server reads its proxy table once, at start — a build alone
      # does not carry a change here. Still built below, for the bundle side.
      frontend/vite.config.ts) FE=1; HOST+=("frontend/vite.config.ts changed — the preview proxy only reloads on \`docker compose up -d frontend\`") ;;
      frontend/*) FE=1 ;;
      backend/*) BE=1 ;;
      engine/*) EN=1 ;;
      # The launcher's toolchain is not a service: deploy --android checks it itself.
      android/toolchain/Dockerfile) [ "$ANDROID" = 1 ] || NOTES+=("android/toolchain/Dockerfile changed — before the next --android: docker compose build android-toolchain && docker compose run --rm android-toolchain") ;;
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

# ── the launcher APK ────────────────────────────────────────────────────────
# Built only when asked: it takes minutes, and most changes are web pages the
# APK just shows. The last commit that touched android/ is what an APK is "of":
# its commit count is the versionCode, so a rebuild of the same native code is
# not offered to phones as an update.
APK_DIR="$REPO/agent/data/launcher"
ANDROID_HEAD=$(git log -1 --format=%H -- android/ 2>/dev/null || true)
APK_COMMIT=$(python3 -c "import json;print(json.load(open('$APK_DIR/version.json'))['commit'])" 2>/dev/null || true)
ANDROID_DIRTY=$(printf '%s\n' "$DIRTY_FILES" | grep -c '^android/' || true)
if [ "$ANDROID" = 0 ] && [ -n "$APK_COMMIT" ] && { [ "$ANDROID_HEAD" != "$APK_COMMIT" ] || [ "$ANDROID_DIRTY" -gt 0 ]; }; then
  NOTES+=("android/ changed since the launcher APK was built ($(git rev-parse --short "$APK_COMMIT" 2>/dev/null || echo "$APK_COMMIT")) — deploy --android builds a new one")
fi

echo "deploy $SHORT$( [ "$DIRTY" -gt 0 ] && echo " (+$DIRTY uncommitted)")"
[ -n "$LAST" ] && echo "· since $(git rev-parse --short "$LAST" 2>/dev/null || echo "$LAST"): $(printf '%s\n' "$CHANGED" | grep -c . || echo 0) file(s)"
echo "· plan: frontend=$FE backend=$BE engine=$EN android=$ANDROID host=${#HOST[@]}"
for n in "${NOTES[@]:-}"; do [ -n "$n" ] && echo "! note: $n"; done

if [ "$FE" = 0 ] && [ "$BE" = 0 ] && [ "$EN" = 0 ] && [ "$ANDROID" = 0 ] && [ "${#HOST[@]}" = 0 ]; then
  echo "✓ nothing to deploy"
  [ "$DRY" = 1 ] || python3 - "$MARKER" "$HEAD" "$DIRTY" <<'PY'
import json,sys,time
json.dump({"commit":sys.argv[2],"at":int(time.time()),"services":[],"dirty":int(sys.argv[3])},open(sys.argv[1],'w'))
PY
  exit 0
fi

# ── checks ───────────────────────────────────────────────────────────────────
[ "$BE" = 1 ] && { echo "· typecheck backend";  npm --prefix "$REPO/backend"  run -s typecheck >/dev/null || { echo "✗ backend typecheck failed"; npm --prefix "$REPO/backend" run -s typecheck 2>&1 | tail -15; exit 1; }; }
[ "$FE" = 1 ] && { echo "· typecheck frontend"; npm --prefix "$REPO/frontend" run -s typecheck >/dev/null || { echo "✗ frontend typecheck failed"; npm --prefix "$REPO/frontend" run -s typecheck 2>&1 | tail -15; exit 1; }; }
if [ "$EN" = 1 ]; then
  # Into this container's own volume, from the lockfile: never the engine's
  # node_modules, which the agent can write.
  echo "· installing engine dependencies"
  npm --prefix "$REPO/engine" ci --no-audit --no-fund --silent >/dev/null || { echo "✗ engine npm ci failed"; exit 1; }
fi
if [ "$EN" = 1 ] && [ -x "$REPO/engine/node_modules/.bin/tsc" ]; then
  echo "· typecheck engine"; "$REPO/engine/node_modules/.bin/tsc" --noEmit -p "$REPO/engine" >/dev/null || { echo "✗ engine typecheck failed"; "$REPO/engine/node_modules/.bin/tsc" --noEmit -p "$REPO/engine" 2>&1 | tail -15; exit 1; }
fi
if [ "$ANDROID" = 1 ]; then
  # Everything it runs comes from the android-toolchain volume (read-only here,
  # filled by its own image) and the gradle cache volume, which only this
  # container mounts — never from a path the agent can write. Signed with the
  # one release key, kept on the host outside the repo (ANDROID_SIGNING_HOST_DIR):
  # every APK must carry the same key, or a phone refuses it as an update.
  TC=/opt/android
  if [ ! -x "$TC/jdk/bin/java" ] || ! cmp -s "$REPO/android/toolchain/Dockerfile" "$TC/Dockerfile"; then
    echo "✗ the Android toolchain is $([ -x "$TC/jdk/bin/java" ] && echo "out of date" || echo "not installed") — on the host:"
    echo "    docker compose build android-toolchain && docker compose run --rm android-toolchain"
    echo "  then rerun with --android"
    exit 1
  fi
  [ -n "$ANDROID_HEAD" ] || { echo "✗ android/ has no commit yet — commit it first"; exit 1; }
  SIGN=/android-signing
  [ -d "$SIGN" ] && [ -w "$SIGN" ] || { echo "✗ $SIGN is not writable — on the host: docker compose up -d (its setup step creates ${ANDROID_SIGNING_HOST_DIR:-the signing dir} for uid 1000)"; exit 1; }
  if [ ! -f "$SIGN/release.p12" ]; then
    # Made once, then kept: losing it means uninstalling the launcher (and its
    # layout) before a new key's APK will install.
    PASS=$(python3 -c "import secrets;print(secrets.token_urlsafe(32))")
    "$TC/jdk/bin/keytool" -genkeypair -keystore "$SIGN/release.p12" -storetype PKCS12 \
      -storepass "$PASS" -keypass "$PASS" -alias jarvis-launcher -keyalg RSA -keysize 4096 \
      -validity 36500 -dname "CN=Jarvis Launcher" >/dev/null 2>&1 || { echo "✗ keytool failed"; exit 1; }
    printf 'storeFile=%s\npassword=%s\nalias=jarvis-launcher\n' "$SIGN/release.p12" "$PASS" > "$SIGN/keystore.properties"
    chmod 600 "$SIGN/release.p12" "$SIGN/keystore.properties"
    echo "! made the launcher's signing key: ${ANDROID_SIGNING_HOST_DIR:-$SIGN}/release.p12 on the host — back it up; every future APK must be signed with it"
  fi
  VCODE=$(git rev-list --count "$ANDROID_HEAD")
  VNAME="1.0.$VCODE"
  if [ "$ANDROID_DIRTY" -gt 0 ]; then VNAME="$VNAME-dirty"; fi
  echo "· building the launcher APK $VNAME (android/ at $(git rev-parse --short "$ANDROID_HEAD"))"
  set +e
  env -i PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin \
    JAVA_HOME="$TC/jdk" ANDROID_HOME="$TC/sdk" GRADLE_USER_HOME=/opt/android-gradle HOME=/opt/android-gradle \
    "$TC/gradle/bin/gradle" -p "$REPO/android" --no-daemon --console=plain -q \
      -Pjarvis.versionCode="$VCODE" -Pjarvis.versionName="$VNAME" -Pjarvis.signing="$SIGN/keystore.properties" \
      testReleaseUnitTest assembleRelease > /tmp/deploy-android.log 2>&1
  GRADLE_RC=$?
  set -e
  if [ "$GRADLE_RC" != 0 ]; then
    echo "✗ launcher build failed — nothing deployed. Details:"
    grep -E "^e: |FAILED|error:|What went wrong" -A3 /tmp/deploy-android.log | head -30
    echo "  full log: /tmp/deploy-android.log"
    exit 1
  fi
  APK="$REPO/android/app/build/outputs/apk/release/app-release.apk"
  [ -f "$APK" ] || { echo "✗ the build produced no APK"; exit 1; }
  echo "✓ launcher APK built and unit-tested ($(( $(stat -c %s "$APK") / 1024 )) KB)"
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
  HOST+=("accounts keep running the previous release until: accounts/account.sh release && accounts/account.sh restart-all (above all after an engine change: running accounts share the engine dependencies deploy reinstalls)")
fi

[ "$DRY" = 1 ] && { echo "· dry run — stopping here"; for h in "${HOST[@]:-}"; do [ -n "$h" ] && echo "  host: $h"; done; exit 0; }

DONE=()
if [ "$ANDROID" = 1 ]; then
  # The APK first, the version file last, each by a same-directory rename: a
  # phone never reads a version that points at an APK not yet in place.
  mkdir -p "$APK_DIR"
  cp "$APK" "$APK_DIR/.jarvis-launcher.apk.tmp" && mv -f "$APK_DIR/.jarvis-launcher.apk.tmp" "$APK_DIR/jarvis-launcher.apk"
  python3 - "$APK_DIR" "$VCODE" "$VNAME" "$ANDROID_HEAD" <<'PY'
import hashlib,json,os,sys,time
d,code,name,commit=sys.argv[1:]
apk=os.path.join(d,'jarvis-launcher.apk')
sha=hashlib.sha256(open(apk,'rb').read()).hexdigest()
tmp=os.path.join(d,'.version.json.tmp')
json.dump({"versionCode":int(code),"versionName":name,"commit":commit,"sha256":sha,"size":os.path.getsize(apk),"built_at":int(time.time())},open(tmp,'w'))
os.replace(tmp,os.path.join(d,'version.json'))
PY
  DONE+=(android)
  echo "✓ launcher $VNAME published — <instance>/api/launcher/jarvis-launcher.apk; phones offer the update on their next check"
fi
if [ "$BE" = 1 ] || [ "$EN" = 1 ]; then
  [ -n "$INTERNAL_SECRET" ] || { echo "✗ no internal secret (agent/data/secrets.json unreadable?)"; exit 1; }
fi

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
  DONE+=(frontend)
  echo "✓ frontend deployed — open tabs get the reload banner"
fi

# ── backend ──────────────────────────────────────────────────────────────────
if [ "$BE" = 1 ]; then
  echo "· restarting backend"
  H="X-Internal-Secret: $INTERNAL_SECRET"
  # /health reports uptime; a real restart brings it back near zero. That is
  # the proof — the first few hundred ms after the POST the old process would
  # still answer, so "it responded" alone proves nothing.
  U0=$(curl -fsS -m 2 "$BACKEND_URL/health" 2>/dev/null | python3 -c "import sys,json;print(json.load(sys.stdin).get('uptime',-1))" 2>/dev/null || echo -1)
  MODE=$(curl -fsS -m 5 -X POST -H "$H" "$BACKEND_URL/internal/restart" | python3 -c "import sys,json;print(json.load(sys.stdin).get('mode','?'))" 2>/dev/null || echo '?')
  echo "  · restart requested (mode: $MODE)"
  T0=$(date +%s%3N); UP=0
  for i in $(seq 1 60); do
    sleep 0.5
    curl -fsS -m 1 "$BACKEND_URL/health" >/dev/null 2>&1 && { UP=1; break; }
    # Safety net for a `tsx watch` supervisor left waiting on a dead child:
    # a byte-identical rewrite of the entry file is a change event to it.
    if [ "$i" = 20 ]; then
      echo "  · still down after 10s — nudging the file watcher"
      python3 -c "p='$REPO/backend/src/index.ts'; d=open(p,'rb').read(); open(p,'wb').write(d)"
    fi
  done
  if [ "$UP" = 1 ]; then
    MS=$(( $(date +%s%3N) - T0 ))
    U1=$(curl -fsS -m 2 "$BACKEND_URL/health" 2>/dev/null | python3 -c "import sys,json;print(json.load(sys.stdin).get('uptime',-1))" 2>/dev/null || echo -1)
    if [ "$U0" -ge 0 ] && [ "$U1" -ge 0 ] && [ "$U1" -gt "$U0" ]; then
      echo "✗ backend answered but never restarted (uptime ${U0}s → ${U1}s) — old code still running"; exit 1
    fi
    DONE+=(backend)
    echo "✓ backend back in $((MS/1000)).$(( (MS%1000)/100 ))s (uptime now ${U1}s)"
  else
    echo "✗ backend did not answer /health within 30s — see docker compose logs backend"; exit 1
  fi
fi

# ── engine ───────────────────────────────────────────────────────────────────
if [ "$EN" = 1 ]; then
  if [ "$ENGINE_OK" = 1 ]; then
    # The engine exits and its restart policy brings it back on the new code,
    # reinstalling its dependencies on the way.
    if curl -fsS -m 5 -X POST -H "Authorization: Bearer $INTERNAL_SECRET" "$ENGINE_URL/restart" >/dev/null; then
      DONE+=(engine)
      echo "✓ engine restarting — running conversations' Claude processes end; their next message resumes them"
    else
      echo "✗ engine did not accept the restart — docker compose restart engine"; exit 1
    fi
  else
    echo "! engine changed but not restarted — rerun with --engine (it ends running conversations for a few seconds)"
  fi
fi

for h in "${HOST[@]:-}"; do [ -n "$h" ] && echo "! host: $h"; done

if [ "$FE_BLOCKED" = 1 ]; then
  echo "· marker not updated — rerun deploy after the host step so the frontend catches up"
else
  python3 - "$MARKER" "$HEAD" "$DIRTY" "${DONE[@]:-}" <<'PY'
import json,sys,time
m,commit,dirty,*services=sys.argv[1:]
json.dump({"commit":commit,"at":int(time.time()),"services":[s for s in services if s],"dirty":int(dirty)},open(m,'w'))
PY
  echo "· recorded $SHORT in agent/data/deployed.json"
fi
