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
  the purpose, the rendered memory, *Edit*, *Tidy* and *History* (the lines each
  change added and removed, its source, and *Undo*). Threads opened full screen show the
  same tab.

## Nightly tidy-up

During the day the memory only grows. Every night at 03:30 (the instance's time
zone), `dossier-tidy.ts` goes over each dossier that had activity since its last
tidy-up and has no turn running. The **Tidy** button in the Memory tab runs it on
demand.

It makes one call with no tools. The call gets the memory with a ref on each bullet
line (`L12`) and what the person and Jarvis said in the dossier since the last
tidy-up. Routine runs are left out, and so are old private threads (`backend/src/private.ts`). It answers with operations,
never a rewritten file:

| Op | Does |
|---|---|
| `retire` | Moves a line that is done, stale or wrong to `archive.md` |
| `merge` | Removes lines that say the same as the one kept |
| `confirm` | Drops the `· from: <routine>` tag from a line the person has since confirmed |
| `add` | Adds a dated fact, decision or correction the person stated, at the top of its section |

The backend applies these operations under limits:

- At most a fifth of the lines are removed, though a short memory can always lose two.
- At most six lines are added. Each must be dated, and none may carry a `from:` tag.
- Undated lines and lines with "always", "never" or "from now on" (the person's
  own rules) are never removed.
- If the memory changes while the call runs, nothing is written.

If a limit would be broken, nothing is written. Otherwise the result is a single
change in the history and a quiet card in the chat (no badge, no push). The card
lists what was retired, merged, confirmed and added, and has one **Undo** for all
of it.

## Categories

Topics are now **categories**. A category groups chats in the sidebar and can carry
an optional brief written by the person, which every chat filed under it starts
from. Jarvis changes the brief only when asked: the "Generate" consolidation is
gone. A subject that needs a memory kept for it is a dossier. Pinned documents
stay on categories. The API and the database still call them topics and sections.
