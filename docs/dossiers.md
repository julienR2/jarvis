# Dossiers

A dossier is a chat with a memory of its own. Most chats are short (an email, a
question) and nobody needs to remember them. Some subjects last for months, such as
a house sale, an estate or a project. Under topics, a subject like that ended up
split across a dozen chats. As a dossier it is one chat: its side chats (threads)
handle each event and get closed, its routines run under it, and all of them share
one memory.

The design borrows from Orca's bots (soul, memory, nightly tidy-up). In Jarvis the
"bot" is a chat that already has threads, routines and notifications. So the
memory is the only new piece.

## What a dossier has

- **A purpose.** A few lines written by the person: what the dossier is for and how
  to work in it. It lives in the database, in `dossiers.purpose`.
- **A memory.** `$WORKSPACE_DIR/dossiers/<chat id>/memory.md` holds one dated fact
  per line, newest first, under the sections *Open*, *Decided*, *Facts* and
  *How to work here*. It is kept to about 60 lines. Longer detail goes in other
  files in the same folder, each linked from a line.
- **A history.** Every change to `memory.md`, recorded in `dossier_history` with its
  source (`chat`, `routine:<name>`, `person`, `undo`). Any change can be undone.

## How the memory is read

`dossierContextFor` (`backend/src/dossiers.ts`) runs before every turn of the
dossier's chat and of every conversation under it:

- **A fresh session** gets the purpose, the first 200 lines of the memory and the
  rules for keeping it. A fresh session is a new one, an isolated routine run, or a
  session that just compacted (its context fell by more than half).
- **A warm session** gets only the lines added or removed since it last read the
  memory (`dossier_seen`), because another thread, a routine or the person may have
  written to it since.

## How the memory is written

- **During a turn.** Jarvis edits `memory.md` with its ordinary file tools, in the
  turn where something is decided or learned. There is no special tool.
- **At the end of each turn**, the backend compares the file with the last version it
  recorded (`memory_snapshot`) and records the difference. Lines added by a
  routine's run get `· from: <routine>` appended in the file. Routines read outside
  content (emails, webhooks), so a fact taken from an email never passes for one the
  person stated.
- **The person** edits the memory in its tab. Changes Jarvis made but that aren't
  recorded yet are recorded first, as Jarvis's, so they can be undone separately.
- **Undo** works one line at a time on the current file. The lines a change added
  are removed, and the lines it removed come back after the line they followed.
  Later changes stay.

The agent's container can't see the database, so the history and the snapshot are
out of its reach. A bad write (for example from an injected email) shows up in
History and can be undone.

## Interface

- **Making one.** In the chat's ⋯ menu, choose *Make it a dossier*, write the
  purpose, and save. *Dossier…* in the same menu edits the purpose or turns the
  dossier off. Turning it off keeps the folder on disk.
- **The sidebar** marks dossiers with a brain icon.
- **The Memory tab** in the side pane is always there and can't be closed. It shows
  the purpose, the rendered memory, *Edit* and *History* (the lines each change
  added and removed, its source, and *Undo*). Threads opened full screen show the
  same tab.

## Next

1. **Nightly tidy-up.** After a day with activity, a separate session with no tools
   rewrites the memory. It merges duplicates, retires stale or contradicted lines,
   and moves detail into topic files. It never rewords a line, removes at most a
   fifth of the lines and adds at most 6. If its result breaks these limits, nothing
   is written. Lines tagged `from:` stay only if the person confirmed them. The
   result is posted in the chat as a card, and the whole run can be undone.
2. **Topics become categories.** A category groups the sidebar and can keep an
   optional brief written by the person, without consolidation. Existing topic
   subjects that last become dossiers.
