# The launcher's scheduled agent — playbook

A Paseo schedule starts a fresh agent in this repo every couple of hours with
one instruction: follow this file. One run = at most one task, taken from
start to finish: understood, built, checked, committed, deployed. Julien then
sees "Update available" on his phone within the hour (the launcher checks
every half hour).

Read first: [docs/launcher.md](../docs/launcher.md) (what the launcher is, and
every decision so far), [ROADMAP.md](ROADMAP.md) (the queue), the root
`CLAUDE.md` (deploy, typecheck, the engine/agent boundary).

## Where things are

| What | Where |
|---|---|
| Bug reports from the phone | `agent/data/launcher/reports/<id>/report.json` and `screenshot.png` (the owner's marks drawn on it in red) |
| Health, one line per day | `agent/data/launcher/health.jsonl` |
| The published APK | `agent/data/launcher/version.json` and `jarvis-launcher.apk` |
| Last deploy | `agent/data/deployed.json` |
| Build, tests | `android/tools/gradle.sh testDebugUnitTest assembleDebug` |
| Try it | `android/tools/emulator.sh up` (stack + emulator, signed in, launcher as home), `shot`, `tap`, `js`, `adb`, `down` |
| Battery check | `android/tools/idle-cpu.sh` (after `emulator.sh up`) |

`agent/data/` is private (gitignored, hidden from Jarvis's own agent). The
screenshots show Julien's real phone: **never** copy their content — names,
messages, mail, numbers — into code, fixtures, docs, commit messages or the
roadmap. Describe a bug by what the launcher does wrong, not by what was on
screen. The repo is public.

## A run

1. **Guard.** `cd` to the repo. Stop at once, saying why, if:
   - `agent/data/launcher/agent.lock` exists and is less than 3 hours old
     (another run is on it); otherwise write the lock (the date, and what you
     are about to take) and remove it at the end, whatever happens;
   - the branch isn't `main`, or `git status` isn't clean (someone is working
     here: leave it alone).
2. **Pick one task**, in this order:
   1. a report whose `status` is `"new"`, oldest first. Read its comment and
      `meta` (version, device, health), and look at the screenshot. Reports
      that describe the same thing are one task: take them together. A report
      made on an older version than the one published may already be fixed:
      check before building anything.
   2. a health regression: the last days of `health.jsonl` with
      `backgroundCpuSecPerHour` above 6, or `requestsPerHour` above 20.
   3. the first item under **Ready** in ROADMAP.md.

   Nothing to do: remove the lock and end, in one line.
3. **Mark it.** In each report taken: `"status": "doing"`, `"run": <date>`.
4. **Unclear, or a decision only Julien can make?** Don't guess. Set the
   report's status to `"needs-julien"` with a `"question"` field (one or two
   precise questions), add the item to **Needs a decision** in ROADMAP.md if it
   is a feature, commit the roadmap change alone, and end.
5. **Build it.** Mostly in `android/`. Jarvis's web and backend may change
   when the task needs it, under the doc's principle 1: the desktop and the
   plain PWA don't change (gate on the launcher, e.g. its user agent, see
   `IN_LAUNCHER` in frontend/src/api.ts). Keep it simple. Keep it light:
   - nothing that runs while the launcher sits in the background: no
     polling, timers, services or wake locks; work happens when the home
     screen shows, throttled (see `REFRESH_EVERY_MS`);
   - the WebView stays hidden (`WebHost.setShown(false)`) whenever Jarvis
     isn't on screen;
   - no new dependency without a reason worth writing down.
   Pure logic goes in `core/`, with unit tests.
6. **Check it.**
   - `android/tools/gradle.sh testDebugUnitTest assembleDebug`;
   - backend or frontend touched: their typecheck (`CLAUDE.md`);
   - on the emulator: `emulator.sh up`, reproduce the report's problem on the
     old build if you can, install the new one (`emulator.sh install`), and
     check it is gone — screenshots (`emulator.sh shot /tmp/x.png`, then look
     at them). For a feature, use it the way the item describes;
   - `android/tools/idle-cpu.sh` passes;
   - `emulator.sh down`.
   Not fixed after a real attempt: status `"needs-julien"` with what you
   found, and end without committing half-work (`git restore`, `git clean`).
7. **Commit** on `main`, a message in the repo's style (see `git log`),
   generic about the content, with a trailer naming what it closes:
   `Launcher-Agent: report <id>` or `Launcher-Agent: roadmap <item>`, then the
   co-author line. Move the roadmap item to **Done** (dated, with the commit)
   in the same commit. **Never push.**
8. **Deploy**, only when everything since the last deploy is the launcher
   agent's own: every commit in `<deployed.json commit>..HEAD` has a
   `Launcher-Agent:` trailer. Otherwise don't deploy — someone else's
   commits are waiting for Julien's review — and note `"deploy": "waiting"` in
   the report.
   - `docker compose run --rm deploy --android` (with `--android` when
     `android/` changed; it runs the typechecks, the e2e suite, builds and
     publishes the APK, and deploys web and backend changes).
   - It fails: don't retry blindly and don't revert someone's work. Report
     status `"failed"` with the reason (the end of the log); the commit stays.
9. **Close.** Each report taken: `"status": "done"`, `"commit"`,
   `"version"` (the versionName published, or `"not deployed"`), and a
   one-line `"note"` for Julien. Remove the lock. End with a short summary:
   what was taken, what changed, deployed or not.

## Never

- push, force-push, rewrite history, or touch another branch;
- deploy someone else's undeployed commits;
- change `docker-compose.yml`, `scripts/deploy.sh` or the toolchain to make
  a run pass;
- read or write prod data other than the files above;
- open more than one task in a run.
