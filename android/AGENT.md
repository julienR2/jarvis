# The launcher's scheduled agent — playbook

A Paseo schedule starts a fresh agent in this repo every couple of hours with
one instruction: follow this file. One run = one batch of work (one task, or a
few small related ones), taken from start to finish: understood, built,
checked, committed, deployed. Julien then sees "Update available" on his phone
within the hour (the launcher checks every half hour). He reviews the day's
commits in the evening and pushes them himself.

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
2. **Pick the batch.** First scan everything waiting: every report whose
   `status` is `"new"` (read its comment and `meta` — version, device,
   health — and look at the screenshot), the last days of `health.jsonl`, and
   the **Ready** items of ROADMAP.md. Then:
   1. The lead task, in this order: the oldest new report; else a health
      regression (`backgroundCpuSecPerHour` above 6, or `requestsPerHour`
      above 20); else the first Ready item.
   2. Add to it up to two more that are **small and related**: the same screen
      or area (the bar, the drawer, the grid, the WebView…), the same files,
      the kind of change you'd check in the same emulator session. Reports
      saying the same thing count as one. Don't add a large item, and don't
      add one to a large lead task: big work goes alone.
   3. A report made on an older version than the one published may already be
      fixed: check before building anything.

   Nothing to do: remove the lock and end, in one line.
3. **Mark the batch.** In each report taken: `"status": "doing"`, `"run": <date>`;
   update the lock with the whole batch.
4. **Unclear, or a decision only Julien can make?** Don't guess. Set that
   report's status to `"needs-julien"` with a `"question"` field (one or two
   precise questions), and add the item to **Needs a decision** in ROADMAP.md
   if it is a feature (that roadmap change is committed with the rest, or alone
   if nothing else is built). Go on with the rest of the batch.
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
   A task of the batch not fixed after a real attempt: take its changes out
   (`git restore`, `git clean` on its files), status `"needs-julien"` with what
   you found, and go on with the others. Never commit half-work.
7. **Commit** on `main`: one commit per task when they can be told apart,
   one for tasks that touch the same lines. A message in the repo's style (see
   `git log`), generic about the content, with a trailer per thing it closes
   (`Launcher-Agent: report <id>`, `Launcher-Agent: roadmap <item>`), then the
   co-author line. Move roadmap items to **Done** (dated, with the commit) in
   the same commit. **Never push**: Julien reviews and pushes.
8. **Deploy.** Julien has authorized it: the run deploys on its own, and the
   command is allowed in this repo's Claude Code settings.
   - `docker compose run --rm deploy --android` (with `--android` when
     `android/` changed since the published APK; it runs the typechecks and
     the e2e suite, builds and publishes the APK, and deploys web and backend
     changes).
   - Anything else committed on `main` and not deployed yet goes out with it:
     before deploying, list `<deployed.json commit>..HEAD`, and name the
     commits that aren't yours in the final summary, so Julien knows what went
     live.
   - It fails: don't retry blindly and don't revert anyone's work. Each report
     of the batch gets `"status": "failed"` with the reason (the end of the
     log); the commits stay for Julien.
9. **Close.** Each report taken: `"status": "done"`, `"commit"`,
   `"version"` (the versionName published, or `"not deployed"`), and a
   one-line `"note"` for Julien. Remove the lock. End with a short summary for
   Julien's evening review: what was taken, what changed (one line per
   commit), how it was checked, the version deployed (and any commits of
   others that went out with it), and what waits for him.

## Never

- push, force-push, rewrite history, or touch another branch;
- change `docker-compose.yml`, `scripts/deploy.sh` or the toolchain to make
  a run pass;
- read or write prod data other than the files above;
- take more than three tasks, or batch unrelated ones, in a run.
