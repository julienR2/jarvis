#!/usr/bin/env bash
# How much CPU the launcher uses when nobody is touching it — the battery
# check. Needs `emulator.sh up`. Three phases, 60 s each:
#
#   home        the home screen shown, Jarvis loaded but hidden behind it
#   background  another app in front (Settings)
#   screen-off  the screen off
#
# Prints the CPU of the launcher and its page, in ms per minute, for each,
# and the connections it keeps open on the home screen, and exits 1 when one is
# over its limit. The limits are in docs/launcher.md ("Bug reports and health").
set -euo pipefail
E="$(dirname "${BASH_SOURCE[0]}")/emulator.sh"
LIMIT_HOME=${LIMIT_HOME:-300}         # ms of CPU per minute, idle on the home screen
LIMIT_BACKGROUND=${LIMIT_BACKGROUND:-300}
LIMIT_OFF=${LIMIT_OFF:-300}
SECS=${SECS:-60}

# utime + stime, in clock ticks (100 Hz), of the launcher's process AND of the
# WebView's renderer: the page's JavaScript and drawing run there, in an
# isolated process of the WebView package, not in ours. On the emulator the
# launcher is the only app with a WebView, so every renderer is its own.
ticks() {
  "$E" adb shell 'for p in $(pidof app.jarvis.launcher) $(ps -A -o PID,NAME | grep "webview:sandboxed_process" | awk "{print \$1}"); do cat /proc/$p/stat 2>/dev/null; done' \
    | awk '{ t += $14 + $15 } END { print t + 0 }'
}
# Live streams the page keeps open to Jarvis, counted where they end: the
# throwaway backend (the emulator shares its network; port E2E_API_PORT). The
# phone's own idle keep-alive sockets carry nothing and aren't counted. Hidden,
# the page should hold none — a stream's heartbeat keeps a phone's radio awake.
connections() {
  local port; port=$(printf '%04X' "${E2E_API_PORT:-3105}")
  docker exec jarvis-launcher-test-stack sh -c 'cat /proc/net/tcp /proc/net/tcp6' \
    | awk -v p=":$port" '$4 == "01" && substr($2, length($2) - 4) == p { n++ } END { print n + 0 }'
}
measure() {
  local a b; a=$(ticks); sleep "$SECS"; b=$(ticks)
  echo $(( (b - a) * 10 * 60 / SECS ))   # ticks are 10 ms
}

"$E" adb shell input keyevent KEYCODE_WAKEUP; "$E" adb shell input keyevent 3; sleep 5
# Jarvis opened once (its own entry: the same WebView), so the page is loaded,
# then home, where it waits hidden behind the grid. Not through `emulator.sh
# tap`: uiautomator connects as an accessibility client, and the accessibility
# trees it makes Compose and the page build would be measured as idling.
# The test stack serves the page from vite's dev server, slow on a first load:
# a generous wait, so loading isn't counted either. Not by polling the page
# through `emulator.sh js`: DevTools attached to the WebView keeps it busy.
"$E" adb shell am start -n app.jarvis.launcher/.JarvisActivity >/dev/null
sleep "${LOAD_WAIT:-45}"; "$E" adb shell input keyevent 3; sleep 30
home=$(measure)
open=$(connections)
"$E" adb shell am start -a android.settings.SETTINGS >/dev/null; sleep 5
background=$(measure)
"$E" adb shell input keyevent KEYCODE_SLEEP; sleep 5
off=$(measure)
"$E" adb shell input keyevent KEYCODE_WAKEUP; "$E" adb shell input keyevent 3

status=0
LIMIT_CONNECTIONS=${LIMIT_CONNECTIONS:-0}
printf 'streams     %5s open to Jarvis on the home screen, Jarvis hidden (limit %s)\n' "$open" "$LIMIT_CONNECTIONS"; [ "$open" -le "$LIMIT_CONNECTIONS" ] || status=1
printf 'home        %5s ms/min (limit %s)\n' "$home" "$LIMIT_HOME"; [ "$home" -le "$LIMIT_HOME" ] || status=1
printf 'background  %5s ms/min (limit %s)\n' "$background" "$LIMIT_BACKGROUND"; [ "$background" -le "$LIMIT_BACKGROUND" ] || status=1
printf 'screen-off  %5s ms/min (limit %s)\n' "$off" "$LIMIT_OFF"; [ "$off" -le "$LIMIT_OFF" ] || status=1
exit $status
