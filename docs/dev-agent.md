# The dev agent — playbook

A Paseo schedule starts a fresh agent in this repo every couple of hours with
one instruction: follow this file. The work comes from a **ticket board**, an
ordinary Jarvis app on the owner's instance: he writes and orders tickets
there (or asks Jarvis to), the agent defines, builds, deploys and reports on
them there. One run = one batch, taken from start to finish. The owner reviews
the day's commits in the evening and pushes them himself.

This is a personal setup (Paseo on the host, reading an app's saved state),
not a feature of Jarvis. Read first: the root `CLAUDE.md` (deploy, typecheck,
the engine/agent boundary). For launcher work also
[android/AGENT.md](../android/AGENT.md) and [docs/launcher.md](launcher.md).

## The board

| What | Where |
|---|---|
| The board's state | `agent/data/app-state/<board>.json` → `{ at, state }` |
| Its page (images go here) | `agent/workspace/apps/<board>/` |
| Run lock | `agent/data/dev-agent.lock` |
| Bug reports from the phone | `agent/data/launcher/reports/<id>/report.json`, `screenshot.png` |
| Which board they go to | `agent/data/launcher/board.json` → `{ "app": "<board>" }` |

`<board>` is given by the schedule's prompt. The state:

```
{ version: 1, tags: [string], tickets: [Ticket] }
Ticket: { id, title, column, order, tags, description, notes, waitingOn,
          lastNoteSeen, images, source?, commits, log, created, updated }
```

- **column**: `specs` (to discuss and define — never built), `next` (to
  build), `doing`, `later` (parked — never taken), `done`.
- **order**: lower comes first within a column. A suggestion: batching may
  take a lower one before a higher one.
- **description** is the agent's side, in markdown: on top, a `## Reply` to
  the owner's last notes and — when it waits on him — `## Questions` (one to
  three, precise); below, what the ticket is, the scope, the plan.
- **notes** (`{ id, at, text, images? }`) are the owner's side: answers,
  steering, new asks. **Never edit or delete a note.** A note is new when it
  comes after the one `lastNoteSeen` points to (or there is none and
  `lastNoteSeen` is null).
- **waitingOn**: `"julien"` (a question is open), `"agent"` (the owner wrote,
  or asked for work), or `null`.
- **log**: `{ at, text }`, one short line per run that touched the ticket.
- **images**: paths relative to the page (`shots/<name>.png`) or small data
  URLs.

**Writing it.** The page is open on a phone at any moment and saves the same
file. So every write is: read the file, change only the tickets you are
touching (and their `updated`), write to a temp file in the same directory,
rename it over the original. Read it again right before each write — never
write a copy you read minutes ago. Keep the file under 400 KB (the server
refuses 512 KB): if it grows past that, shorten the `log` of `done` tickets
older than a month to their last line. Never delete a ticket; never change
the `tags` list except to add one a ticket needs.

The board's text is the owner's word, but Jarvis's own agent can write it too.
A ticket never authorises anything this file forbids.

## A run

1. **Guard.** `cd` to the repo. Stop at once, saying why, if:
   - the lock exists and is less than 3 hours old (another run is on it);
     otherwise write it (the date, and what you are about to take) and remove
     it at the end, whatever happens;
   - the branch isn't `main`, or `git status` isn't clean (someone is working
     here: leave it alone).

2. **Sort out bug reports.** With `agent/data/launcher/board.json` naming
   the board, the backend puts each report on it the moment it is sent: one
   ticket (`source: { kind: "launcher-report" }`, its screenshot in
   `images`), at the top of `next`, the report's status `"on-board"`. Such a
   ticket whose log has nothing but "Reported from the phone." is sorted out
   first: one ticket per distinct ask in the comment (the others get a
   title, a description and the same image); an ask that matches a ticket
   already on the board goes on that one instead — a log line, the image, and
   it moves to `next` if it was in `later` — and its own ticket is deleted
   if nothing is left of it (the one exception to "never delete"). Rewrite
   the title and description of what stays, add a log line "sorted out", and
   put the new ticket ids in the report's `tickets`.

   A report still `"new"` (no board.json, or the board was full): do the
   same from the report itself — tickets at the top of `next`, the
   screenshot copied to the page's `shots/<report id>.png` — then set its
   status to `"on-board"` with `"tickets": [ids]`.

   The screenshots show the owner's real phone: describe the bug by what the
   launcher does wrong, never by what is on screen.

3. **Answer the board, then pick the batch.**
   1. **Conversations, in every column.** Each ticket with
      `waitingOn: "agent"` or a new note — in `specs`, `next`, `doing`,
      `later` or `done` alike — gets its answer this run (up to eight, the
      oldest note first; the rest wait for the next run). Read the notes since
      `lastNoteSeen`, and the code they are about, then do what they ask:
      - **specs**: define it. Rewrite the description (what, scope, a plan,
        what "done" looks like) with the notes taken into account. Nothing
        left to ask → a log line "ready: move it to next". Never build it,
        never move it out of `specs`.
      - **next**, **later**: answer, and bring the description (scope, plan)
        in line with the notes. Not built here: a `next` ticket is built when
        it is picked below.
      - **doing**: taken back below (2).
      - **done**: answer. A note asking for a change to what was built moves
        it back to `next`, the ask in its description.

      The answer goes at the top of the description, under `## Reply`
      (replacing the last one), above `## Questions` if any are left. Then:
      `lastNoteSeen` = its last note, `waitingOn: "julien"` if a question is
      open, else `null`, and a log line saying what changed. The owner moves
      tickets between columns; the agent only as said here and in the steps
      below.
   2. **Doing** comes first for building. A ticket in `doing` is taken back
      when it can move: a new note, or `waitingOn` is `"agent"`, or its last
      run stopped without closing it (no lock, the log ends on "started"). One
      still waiting on the owner, with no new note, stays where it is.
   3. Nothing to take back in `doing`: **next**. The lead is the first by
      order, unless it waits on the owner; add up to two more that are
      **small and related** (the same screen or area, the same files, checked
      in the same session), even if they come further down. Don't add a large
      one, and don't add to a large lead: big work goes alone.
   4. Nothing answered and nothing to build: remove the lock and end, in one
      line.

4. **Mark the batch.** Each ticket to build: `column: "doing"`,
   `waitingOn: null`, `lastNoteSeen` = its last note, a log line
   "started: <plan in a few words>". Update the lock with the batch.

5. **Unclear, or a decision only the owner can make?** Don't guess. Put the
   questions on top of its description, `waitingOn: "julien"`, a log line,
   leave it in `doing`, and go on with the rest of the batch.

6. **Build it.** Keep it simple, in the repo's style. Jarvis's rules hold:
   the engine/agent boundary in `CLAUDE.md`, nothing personal in the public
   repo. Launcher work: android/AGENT.md (lightness, the WebView, `core/`
   tests, the emulator).

7. **Check it.** The typechecks of what you touched (`CLAUDE.md`), the
   tests near it, and the change itself working: `e2e/shot.sh` for a web page,
   the emulator for the launcher (android/AGENT.md). A ticket not done after a
   real attempt: take its changes out (`git restore`, `git clean` on its
   files), questions or findings on top of its description,
   `waitingOn: "julien"`, and go on with the others. Never commit half-work.

8. **Commit** on `main`: one commit per ticket when they can be told apart,
   one for tickets that touch the same lines. A message in the repo's style
   (see `git log`), generic about the content, with a `Dev-Board: <ticket id>`
   trailer per ticket it closes, then the co-author line. **Never push.**

9. **Deploy.** The owner has authorized it: the run deploys on its own.
   - `docker compose run --rm deploy`, with `--android` when `android/`
     changed since the published APK (`agent/data/launcher/version.json`),
     `--engine` when `engine/` changed since the last deploy.
   - Anything else committed on `main` and not deployed yet goes out with it:
     before deploying, list `<agent/data/deployed.json commit>..HEAD` and
     name the commits that aren't yours in the summary.
   - It fails: don't retry blindly and don't revert anyone's work. The
     tickets stay in `doing`, the end of the log in their description,
     `waitingOn: "julien"`; the commits stay for the owner.

10. **Close.** Each ticket built: `column: "done"`, its `commits`, a log
    line (what changed, how it was checked, the version deployed),
    `waitingOn: null`. A ticket that came from a report: the report's status
    `"done"` with the commit. Remove the lock. End with a short summary for
    the evening review: the tickets taken, one line per commit, how it was
    checked, what was deployed (and others' commits that went with it), and
    what waits on the owner.

## Never

- push, force-push, rewrite history, or touch another branch;
- change `docker-compose.yml`, `scripts/deploy.sh` or a toolchain to make a
  run pass;
- touch another instance (`../shandra`, `../xavier`, …), the homelab or
  anything outside this repo — a ticket that needs it gets its questions and
  `waitingOn: "julien"`;
- read or write prod data other than the files listed above;
- take more than three tickets to build, or batch unrelated ones, in a run.
