# Jarvis Launcher — roadmap

What the launcher's scheduled agent works from (android/AGENT.md), and where
Julien adds and orders work. The design and every decision taken so far are in
[docs/launcher.md](../docs/launcher.md); this file is only the queue.

- **Ready**: the agent takes the first item, top to bottom, when no bug report
  is waiting. Each item says what "done" looks like.
- **Needs a decision**: never taken by the agent. It may add an item here, with
  its questions, when a report or a task turns out to need one.
- **Done**: one dated line per item, with its commit.

Bug reports (from the phone, in `agent/data/launcher/reports/`) come before
anything here. No personal detail in this file: the repo is public.

## Ready

_(empty: move items here from below to have the agent build them)_

## Proposed (small; move to Ready to have them built)

- **folders**: drop an icon on another one (held still for a moment, instead
  of swapping) to make a folder; tap opens it over the grid, long-press renames
  or removes it. Folders hold phone and Jarvis apps alike, live in a grid cell
  or a dock slot, and are stored in the layout. Done: unit tests for the layout
  operations, checked on the emulator.
- **search-chats**: the drawer's search also lists Jarvis chats by title (the
  list the launcher already fetches), under the apps; tapping one opens it.
  Done: unit-tested ranking, emulator check.
- **bar-offline-queue**: offline, ➤ keeps the message (text and files, or the
  recording) in a queue on the phone and sends it when Jarvis answers again,
  with a small "1 waiting" mark on the bar. Done: emulator check with the stack
  stopped and restarted.
- **work-profile**: the drawer lists the work profile's apps too, with the
  system's briefcase badge. Done: emulator check with a work profile.

## Needs a decision

- **app-view** (step 2 of docs/launcher.md): opening a Jarvis app shows the
  app full screen with its chat and threads in a pull-up sheet, a page of
  Jarvis only the launcher uses. Open: how the sheet opens (handle, swipe from
  the bottom edge, button), its heights, threads as tabs or a list, where the
  full Jarvis stays reachable.
- **cards**: app pages pinned at a size on the home screen (backlog
  `cards-home`): web first, then the launcher draws them in its grid.
- **push**: notifications in the APK (Firebase) instead of the PWA's.
- **widgets**: host other apps' widgets on the home screen.

## Done

- 2026-12-09 · step 1: the APK, the "Jarvis" entry, the home screen, updates (a20b43f…2ecbf63)
- 2026-12-10 · first QA: native bar, pages, touches on top (0e82d83)
- 2026-12-11 · battery: Jarvis hidden for real behind the home screen; bug reporter; health log; this queue and its agent
