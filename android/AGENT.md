# Launcher work — notes for the dev agent

The dev agent's runs follow [docs/dev-agent.md](../docs/dev-agent.md): its
work comes from the ticket board, bug reports from the phone included. This
file adds what is specific to a `launcher` ticket. Read
[docs/launcher.md](../docs/launcher.md) first: what the launcher is, and every
decision so far. The agent's deploys publish the APK; the owner sees "Update
available" on his phone within the hour (the launcher checks every half hour).

## Where things are

| What | Where |
|---|---|
| Bug reports from the phone | `agent/data/launcher/reports/<id>/report.json` and `screenshot.png` (the owner's marks drawn on it in red) |
| Health, one line per day | `agent/data/launcher/health.jsonl` |
| The published APK | `agent/data/launcher/version.json` and `jarvis-launcher.apk` |
| Build, tests | `android/tools/gradle.sh testDebugUnitTest assembleDebug` |
| Try it | `android/tools/emulator.sh up` (stack + emulator, signed in, launcher as home), `shot`, `tap`, `js`, `adb`, `down` |
| Battery check | `android/tools/idle-cpu.sh` (after `emulator.sh up`) |
| The sheet in the launcher | In-process (`ui/Panel.kt`, under the home's bar): tap a Jarvis app's tile (the fixtures' apps are in the drawer), or aim the bar (tap its icon, pick one) and swipe up on the bar; what it shows: `emulator.sh js 'JSON.stringify(window.jarvisSheet)'`. Gestures: `emulator.sh adb shell input motionevent DOWN/MOVE/UP x y` (one process per event, ~0.3 s each: slow enough to follow the finger and hold a swipe mid-way for a screenshot, too slow for the icon's drag right, which then reads as a hold — use `input swipe x0 y0 x1 y1 200` for that). A touch made by `js` (an `element.click()`) is not a touch: the bar re-reads the page only after a real one |
| Open `SheetActivity` (outside the launcher, debug builds) | `emulator.sh adb shell am start -n app.jarvis.launcher/.SheetActivity --es chat <id> [--es tab app\|chat\|new\|thread:<id>]` |
| The widget on another launcher | `emulator.sh adb shell cmd package set-home-activity com.google.android.apps.nexuslauncher/com.google.android.apps.nexuslauncher.NexusLauncherActivity`, Home, hold an empty spot → *Widgets* → search "Jarvis" → tap the preview → *Add*. Its text, icon and ✳ open `SheetActivity`. Back to ours: `set-home-activity app.jarvis.launcher/.LauncherActivity` |

`agent/data/` is private (gitignored, hidden from Jarvis's own agent). The
screenshots show the owner's real phone: **never** copy their content —
names, messages, mail, numbers — into code, fixtures, docs, commit messages or
the board. Describe a bug by what the launcher does wrong, not by what was on
screen. The repo is public.

## Picking

- A health regression in the last days of `health.jsonl`
  (`backgroundCpuSecPerHour` above 6, or `requestsPerHour` above 20) is worth
  a ticket of its own in `next`, at the top, like a bug report.
- A report made on an older version than the one published may already be
  fixed: check before building anything.

## Building

Mostly in `android/`. Jarvis's web and backend may change when the ticket
needs it, under the doc's principle 1: the desktop and the plain PWA don't
change (gate on the launcher, e.g. its user agent, see `IN_LAUNCHER` in
frontend/src/api.ts). Keep it simple. Keep it light:

- nothing that runs while the launcher sits in the background: no polling,
  timers, services or wake locks; work happens when the home screen shows,
  throttled (see `REFRESH_EVERY_MS`);
- the WebView stays hidden (`WebHost.setShown(false)`) whenever Jarvis isn't
  on screen;
- no new dependency without a reason worth writing down.

Pure logic goes in `core/`, with unit tests.

## Checking

- `android/tools/gradle.sh testDebugUnitTest assembleDebug`;
- on the emulator: `emulator.sh up`, reproduce the report's problem on the
  old build if you can, install the new one (`emulator.sh install`), and check
  it is gone — screenshots (`emulator.sh shot /tmp/x.png`, then look at
  them). For a feature, use it the way the ticket describes;
- `android/tools/idle-cpu.sh` passes;
- known: loading the fixtures' *Bridge app* on ＋ (`?view=sheet&thread=new`) kills the emulator itself (qemu exits; seen 20 Dec, with or without that day's changes): use another app to check ＋;
- `emulator.sh down`.

Deploy with `--android` (docs/dev-agent.md, step 9).
