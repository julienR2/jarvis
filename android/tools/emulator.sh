#!/usr/bin/env bash
# The launcher on an emulator, pointed at a throwaway Jarvis — for checking a
# change without a phone. Host only: needs Docker and /dev/kvm.
#
#   android/tools/emulator.sh up            # stack + emulator + debug APK, signed in, set as home
#   android/tools/emulator.sh install       # reinstall the debug APK (after gradle.sh assembleDebug)
#   android/tools/emulator.sh adb <args>    # adb on the emulator
#   android/tools/emulator.sh js '<expr>'   # evaluate in the launcher's WebView (debug builds)
#   android/tools/emulator.sh shot <file>   # screenshot to a PNG on the host
#   android/tools/emulator.sh tap '<text or content-desc>'   # tap a view by its label
#   android/tools/emulator.sh down
#
# The stack is e2e/stack.sh's: the source on disk, a mktemp database with the
# fixtures, a stub engine. The emulator shares its network, and `adb reverse`
# makes it http://localhost:5273 on the phone (a secure context, so the
# microphone works). Nothing of prod is opened.
set -euo pipefail
REPO=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
STACK=jarvis-launcher-test-stack
EMU=jarvis-launcher-test-emu
IMAGE=jarvis-launcher-emu
APK_DIR="$REPO/android/app/build/outputs/apk/debug"
cmd=${1:-}; shift || true

adb_() { docker exec "$EMU" /opt/android/sdk/platform-tools/adb "$@"; }

cdp() {
  local pid
  pid=$(adb_ shell pidof app.jarvis.launcher | tr -d '\r')
  adb_ forward tcp:9222 "localabstract:webview_devtools_remote_$pid" >/dev/null
  docker exec "$STACK" node /tmp/cdp.mjs "$1"
}

case "$cmd" in
  up)
    [ -e /dev/kvm ] || { echo "no /dev/kvm: no emulator on this host" >&2; exit 3; }
    docker image inspect "$IMAGE" >/dev/null 2>&1 || {
      docker image inspect jarvis-android-toolchain >/dev/null 2>&1 || docker compose -f "$REPO/docker-compose.yml" build android-toolchain
      docker build -t "$IMAGE" "$REPO/android/tools/emulator"
    }
    [ -f "$APK_DIR/app-debug.apk" ] || "$REPO/android/tools/gradle.sh" assembleDebug
    docker rm -f "$STACK" "$EMU" >/dev/null 2>&1 || true
    (cd "$REPO" && docker compose run -d --name "$STACK" --entrypoint bash deploy -c \
      'source e2e/stack.sh && stack_up && cp "$E2E_CREDENTIALS" /tmp/creds.json && sleep infinity') >/dev/null 2>&1
    docker cp "$REPO/android/tools/cdp.mjs" "$STACK:/tmp/cdp.mjs"
    docker run -d --name "$EMU" --device /dev/kvm --network "container:$STACK" -v "$APK_DIR:/apk:ro" "$IMAGE" \
      bash -c '/opt/android/sdk/emulator/emulator -avd t -no-window -no-audio -no-boot-anim -gpu swiftshader_indirect -no-snapshot -memory 3072 -cores 4' >/dev/null
    for _ in $(seq 1 90); do
      [ "$(adb_ shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = 1 ] && break; sleep 2
    done
    for _ in $(seq 1 60); do docker exec "$STACK" test -f /tmp/creds.json && break; sleep 1; done
    "$0" install
    adb_ shell cmd package set-home-activity app.jarvis.launcher/.LauncherActivity >/dev/null
    adb_ shell pm grant app.jarvis.launcher android.permission.RECORD_AUDIO
    adb_ shell run-as app.jarvis.launcher sh -c "'mkdir -p shared_prefs && echo \"<?xml version=\\\"1.0\\\" encoding=\\\"utf-8\\\" standalone=\\\"yes\\\" ?><map><string name=\\\"instance\\\">http://localhost:5273</string></map>\" > shared_prefs/jarvis.xml'"
    adb_ shell input keyevent 3; sleep 6
    creds=$(docker exec "$STACK" cat /tmp/creds.json)
    cdp "fetch('/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify($creds)}).then(r=>r.json()).then(j=>{localStorage.setItem('token',j.token);location.href='/';return 'signed in'})"
    sleep 4
    adb_ shell am force-stop app.jarvis.launcher; adb_ shell input keyevent 3; sleep 4
    echo "emulator up: the launcher is home, signed in to the throwaway Jarvis"
    ;;
  install)
    adb_ install -r /apk/app-debug.apk | tail -1
    adb_ reverse tcp:5273 tcp:5273 >/dev/null; adb_ reverse tcp:3105 tcp:3105 >/dev/null
    ;;
  adb) adb_ "$@" ;;
  js) cdp "$1" ;;
  shot) adb_ exec-out screencap -p > "$1"; echo "$1" ;;
  tap)
    adb_ shell uiautomator dump /sdcard/u.xml >/dev/null
    xy=$(adb_ shell cat /sdcard/u.xml | grep -oE "(text|content-desc)=\"$1\"[^>]*bounds=\"[^\"]*\"" | head -1 | grep -oE '[0-9]+' | tail -4 | tr '\n' ' ' \
      | awk '{ if (NF==4) print int(($1+$3)/2), int(($2+$4)/2) }')
    [ -n "$xy" ] || { echo "nothing labelled \"$1\" on screen" >&2; exit 1; }
    adb_ shell input tap $xy
    ;;
  down) docker rm -f "$STACK" "$EMU" >/dev/null 2>&1 || true; echo down ;;
  *) sed -n '2,13p' "$0"; exit 2 ;;
esac
