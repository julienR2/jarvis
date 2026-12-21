# Jarvis launcher — design

Status: **step 1 built**, December 2026 (`android/`), and step 2, the app
view, since replaced. See *Built* below for what exists and the decisions
taken while building it. **Next: the bar and the sheet** (decided 20 Dec),
the section right below: being built; it replaced the app view (a Jarvis app
opens in the sheet) and changed what the bar does.

An Android home screen with Jarvis built in. Phone apps and Jarvis apps sit
side by side, and Jarvis is one tap away from anywhere. It replaces the
"small Android wrapper for pinned shortcuts" planned in
[home-screen-shortcuts.md](home-screen-shortcuts.md): once the home screen
is ours, putting a Jarvis app on it is a launcher feature, not a separate
app. iOS is out of scope.

Wireframes: the Paseo artifact `jarvis-launcher-wireframes` on the dev host
(`~/.local/share/paseo-artifacts/jarvis-launcher-wireframes/index.html`). It
is not in this repo, because it uses real examples.

## Next: the bar and the sheet (decided 20 Dec)

After a brainstorm on what an assistant-first home screen could be (13–20
Dec; wireframes and a working prototype in the Paseo artifact `jarvis-bar` on
the dev host, not in this repo), the launcher's core becomes **the bar and
what it is aimed at**, and **the sheet** that shows it. Explored and dropped
on the way: home pages as "spaces" (one per chat, then one per topic),
bubbles over other apps, a pill keeping a chat open across pages, a home
screen that rearranges itself.

**Why.** The owner's loop is chat-centred: see what's new, go to a chat (a
dossier, an app's chat), read or answer a thread, start one, or ask
something new. Topics only file chats; nobody talks to a topic. So what
matters is reaching a chat or a thread fast and talking to it, not pages.

### The bar

| Topic | Decision |
|---|---|
| Its target | Always visible in the icon at its left: ✳ = a new chat, otherwise the target chat's emoji. The placeholder follows ("New chat…", "Tell <chat>…", "Reply in <thread>…") |
| Sending | ✳ → creates the chat (as today) and opens it **in the sheet**, not in full Jarvis. Aimed at a chat → posts to it, or to the thread whose tab the sheet shows |
| Drag the icon up/down | The **5 most recent entries** rise above the bar as a stack: **chats and threads listed separately, by last activity**, a dot on those with news. Release on one = aim at it (the card, if open, shows it) |
| Drag the icon right | Back to ✳ |
| Swipe on the bar (`card-polish`, 20 Dec) | A vertical swipe starting on the bar **outside the icon** (the icon's own vertical drag stays the stack) moves the card, following the finger and snapping like a drag of the card: up = closed → half → full, down = full → half → closed. Closed, only up does something: the card opens on the aim, or with ✳ on what it last showed (kept in memory, `Aimed.lastShown`), or nothing if it has shown nothing yet. A tap still types, a press on 📎/🎙/➤ still presses, a sideways drag still selects text: the swipe is watched before them and taken only once clearly vertical (`ui/Bar.kt`, `cardSwipe`). With the keyboard up the bar rides above it and the card stands on it as before |
| Hold the icon | Every chat, grouped by topic (topics are only for finding), ✳ first |
| Tap the icon | The recent list too (works without the gesture; the widget has only taps) |
| Gestures | Start **on the icon**, never at the screen edge (Android's back and home gestures) |
| Reset | **None automatic.** The target changes only when the owner changes it: drag right, or picking another (closing the card keeps it, since `card-polish`) |
| News | A dot on the icon when a recent entry other than the target has something unread |
| Built (`bar-target`, 20 Dec) | The aim is one for the app (`Aimed`, kept on the phone: it survives leaving home and a restart). The icon: Jarvis's mark for ✳, else the chat's emoji (its initial when it has none), a red dot for news. Placeholders: "New chat…", "Tell <chat>…", "Reply in 🧵 <thread>…", "Start a thread in <chat>…" (＋ shown), "Reply…" (a chat not titled yet). The icon's gestures: drag up/down past the touch slop = the stack (one entry per 44 dp, starting on the aim, most recent nearest the bar), drag right past 56 dp = ✳, hold (long-press time) = every chat by topic with a search field, ✳ New chat first and *Open Jarvis* last (the full Jarvis the icon used to open), tap = the recent list (tap one = aim). Lists are popups above the bar, as wide as it. Picking an entry aims the bar; with the sheet up, the sheet shows it (✳ while it is up closes the card and goes back to ✳). The aim follows what the sheet shows (its tab, read from `window.jarvisSheet` when it rests and after each touch on it). Sending: ✳ makes the chat, the bar is aimed at it and the sheet opens; aimed → to what the sheet shows (read at send time), else to the aim; ＋ → the new thread opens in its tab, the bar aimed at it. Pure logic in `core/Aim.kt` (`Aim`, `ChatRef`, `Aiming`) |
| Its data (decided while building) | **No backend change**: `GET /api/conversations`, already loaded each time home shows (throttled, cached for offline), carries threads (`parent_id`), `updated_at`, `unread_count` and `section_id`; the bar keeps every chat and the 30 most recent threads from it (`Store.refsCache`). Topic names come from `GET /api/sections`, asked only when the list of every chat opens, cached too. After the sheet, home asks for the list again at once (things were read and sent) |

### The sheet

| Topic | Decision |
|---|---|
| What | **Changed while building `bar-target` (owner, 20 Dec): in the launcher it is a panel in its own screen's process, under the home's bar; `SheetActivity` only for opening from outside the launcher** (the `bar-widget` test). There is **one bar**, the home's: it stays the composer while the sheet is up, never duplicated inside it. The sheet is **a card standing on the bar** — inset like the bar, rounded on all four corners, its bottom edge just above the bar (8 dp), the dim on the home behind it down to the bar; the dock below the bar stays free and usable |
| States | **Changed (`card-polish`, owner, 20 Dec): closed · half · full.** **Half** (opened: the card grows up from the bar to mid-screen) · **full** (drag up: up to the status bar, still ending above the bar) · **closed** (dragged down from half: the card is gone, the home is whole, nothing shifts). The strip (one line above the bar) is gone: it took room and shifted the home, and the bar's icon and placeholder already say what it is aimed at |
| Closing | **The aim stays when the card closes**: dragged down from half (on its tab strip, on a chat at half, or a swipe down on the bar), Back (full → half → closed), a tap on the dimmed home, Home. ✳ picked while it is up closes it and puts the bar on ✳. No ✕ |
| Its top (`card-polish`) | **No handle and no ✕**: the page's tab strip is the card's top edge, and it drags the card (marked `data-sheet-edge`; PanelFrame takes any vertical drag starting on it, in every state). Before the tabs, a list button opens the list of chats (below); a dot on it when another chat has news |
| Content | The chat page in the launcher's WebView, in a compact mode (`?view=sheet`): its tabs — the chat, each thread, the app, documents, ＋ for a new thread — and the tab shown. **No web composer**: the native bar is the composer, also in full screen |
| Native vs web | The frame, its drag and snapping, the bar and the motion are native (Compose); the content stays the web page. The WebView keeps its size while the card moves (the card clips it); it is fitted to what shows once the card rests, never during a drag. No native rewrite of the chat unless living with it says so |
| Scrolling inside it (owner, 20 Dec) | The usual nested-scroll rules of a sheet, the page being the inner scroller (`ui/PanelFrame`, intercepting before the WebView): **at half a chat never scrolls** — a vertical drag on it moves the card (up → full, down → closed); an app and the list of chats do scroll at half (below). **At full**, up scrolls the page (no blank past its end); down scrolls it back, and once the page is at its top the same gesture becomes a drag of the card (full → half → closed, the same snap and flick thresholds) — handed over mid-gesture. "At its top" is asked of the scroller under the finger (`elementFromPoint`, the chat's own list, not the document) when the finger lands and every 60 ms while it moves down; only during a touch (since `card-polish` one question, `WHERE_JS`, answers `strip`, `top`, or `own…` for what scrolls on its own). **A drag that starts sideways stays the page's to its end** (the tabs pager, a carousel): PanelFrame never takes it over |
| Swiping between tabs (`card-polish`) | The tabs are pages, in the strip's order: a sideways swipe on the content goes to the next tab (left) or the previous (right). The page follows the finger; let go past a quarter of the width or flicked, it slides out and the next tab slides in from the other side (a snap of the content, not a live view of the neighbour); with nothing that way it gives a little and comes back (`frontend/src/hooks/useSheetPager.ts`). **What would use the swipe keeps it**: a horizontal scroller under the finger that can still move that way (a code block, a table, the tab strip). Inside an app's frame (another origin, its touches never reach the page) the swipe bridge every app page already carries (`backend/src/app-swipe-bridge.ts`, written for the sidebar's swipe) forwards the touch with what the app wants of it — a scroller of its own that can move that way, a `touch-action` without `pan-x`, a `preventDefault` — and the pager claims the rest (`jarvis:swipe-claim`: the app stops scrolling along). So there is no swipe to the sidebar in the sheet, and no sidebar at all there |
| The list of chats (`card-polish`) | **The leftmost page**: swiping right on the first tab, or the list button before the tabs, shows every chat by topic with its threads and unread marks — the web sidebar's own list (`ChatList`, taken out of `Sidebar.tsx`), a topic's name folding it instead of opening its page. It scrolls at half too (`data-sheet-own`). Tapping a chat or a thread shows it in the card (`/c/<id>?view=sheet[&thread=…]`) and the bar is aimed at it: the page publishes it in `window.jarvisSheet` as for any tab, and the launcher now takes a chat the page went to by itself once the one it asked for has shown (`expected` only guards the load). Holding the bar's icon still lists every chat too |
| Keyboard | The bar rides above the keyboard; the card's bottom follows it and, once the bar rests, the card re-rests on it (half keeps at least 220 dp) |
| Jarvis apps | A Jarvis app's tile opens **the sheet on the app's tab** (drag up for full screen), replacing the app view of 12 Dec. *Open its chat* = the chat tab, *New thread…* = ＋ |
| Built (`app-in-sheet`, 20 Dec) | **Every** way of opening a Jarvis app — its tile on home, in the dock, a folder or the drawer, the drawer's search (Enter or a tap), long-press *Open app* — aims the bar at the app's chat on its app tab (`Aiming.openApp`) and opens the card at half; *Open its chat* and *New thread…* the same on the chat tab and on ＋. A chat found by the drawer's search opens the card on that chat, aimed at it (`Aiming.openChat`), no longer full Jarvis. Opening one closes the drawer or folder (and full Jarvis if it was up); with the card already up, it shows the app and goes back to half. The aim remembers the app tab (`Aim.onApp`): reopened, the card is on the app again. The web app view (`?view=launcher`) and `?view=app\|chat` are gone |
| Apps in the card | **Changed (`card-polish`): an app scrolls at half like at full** (its frame is marked `data-sheet-own`): over an app the card never takes a vertical drag at half, and at full never a downward one — an app comes from another origin (the apps origin), so the page can't tell whether it is scrolled. The card moves by its tab strip or the bar. An app the page can look into (same origin) is asked like any scroller at full. (Built first, `app-in-sheet`: at half an app couldn't scroll and showed only its top) |
| Built (`sheet-screen`, 20 Dec) | `SheetActivity`: translucent, its own task (`.sheet` affinity, `singleTask`, out of Recents), opened by `SheetActivity.open(context, chat, tab)` — `tab`: null (what the chat was last left on), `chat`, `app`, `new` (＋), `thread:<id>` — which loads `/c/<id>?view=sheet[&tab=…\|&thread=…]` in the warm WebView. The frame (handle, ✕) is Compose; drag on the handle, snap with a spring (past a quarter of the way or a flick; a long drag can skip a state); the WebView is fitted to what shows once the sheet rests, never while it moves. A tap on the dimmed screen = strip. The bar's send (✳) now opens the new chat in the sheet. Pure logic in `core/Sheet.kt` |
| The strip and the home screen (decided while building) | For `SheetActivity`: Android doesn't pass a touch through a see-through screen to another task's window, so the home screen around its strip can't stay live; **a tap beside the strip puts it aside** (`moveTaskToBack`). That is why the launcher's own sheet is now the in-process panel (`ui/Panel.kt` in `LauncherActivity`, drawn between the home and the bar). Its strip (`ui/Strip.kt`, above the bar) was removed by `card-polish`: the launcher's card closes instead. `SheetActivity` kept its own strip until `bar-widget`, which replaced it with the bar (see *`SheetActivity` now*) |
| The page's side (`?view=sheet`) | Inside the launcher only (`IN_LAUNCHER`, phone width): the phone's tab strip with the list button instead of the sidebar toggle (no sidebar, no swipe to it), the tabs as swiped pages, the tab's content, **no composer** — not the chat's, not a thread's, not ＋'s first message. `&tab=app\|chat` opens on that pane once. It publishes `window.jarvisSheet` = `{ chat, title, tab, thread, threadTitle, newThread, target, last, unread }`, read by the activity (`core/SheetInfo`) for what the bar is aimed at, `SheetActivity`'s strip, and where the bar sends: `SheetInfo.destination` → `Composer.send(…, to)` posts to the thread or chat shown, or makes a new thread (`POST /api/conversations/:id/threads`) when ＋ is shown |
| `SheetActivity` now (`bar-widget`, 21 Dec) | **The launcher's card and bar, outside the launcher**, opened by the home-screen widget: the same `Panel` and `Bar` as the home screen, over another launcher's home — the bar at the bottom riding above the keyboard, the card standing on it, the same aim (`Aimed`). Its own strip, handle and ✕ are gone (`ui/SheetScreen.kt` removed). Since the screen sits over another app's, **closing the card ends it** (a tap beside it, dragged down, Back from half); before the card has been opened (✳), a tap beside the bar ends it too. Picking a chat in the bar's lists opens the card on it; ✳ closes the card and keeps the bar with the keyboard. *Open Jarvis* in the list of every chat opens the full Jarvis. It loads the list of chats itself when it opens (the launcher's home didn't), and marks the home's list stale for when the launcher next shows. Still openable on debug builds with `am start … --es chat <id>` |

### Home

The home screen stays **the owner's own layout**: predictable, nothing moves
on its own; Jarvis may propose, never apply. What it can hold, step by step:
phone apps, Jarvis app shortcuts (→ the sheet on the app), chat shortcuts
(→ the sheet; long-press → its latest threads), chat cards (last reply,
unread threads), app cards (an app's page live at a size: the cards track,
now part of the launcher). **No built-in "Today"/what's-new page**: the owner
builds it as an ordinary Jarvis app shown as an app card, which needs the app
bridge to read recent and unread chats and a chat's messages.

### Launcher or just an app

Tested, not decided: an Android app can't be the bar on another launcher's
home screen, but a widget comes close (target, last reply, tap to type; no
swipes, and widgets can't show a web page). The sheet being its own screen
makes the test cheap. If a widget plus the sheet cover the owner's days, the
launcher-only code (grid, drawer, folders) can stop growing, and anyone could
use Jarvis without replacing their launcher. Widgets for Jarvis apps (a small
format the APK draws natively, plus a skill) are parked until then: they
would be a second, strict way to build things beside HTML apps.

**Built (`bar-widget`, 21 Dec): the Jarvis bar widget** (`BarWidget`, a
4×1 `AppWidgetProvider` in the same APK, resizable sideways). It shows the
bar's aim — Jarvis's mark for ✳, else the chat's emoji (its initial, 💬
untitled) and name, a thread's title after it — and the last reply seen
there (the line the page publishes, `window.jarvisSheet.last`, without its
note markers), else the bar's placeholder; a red dot when another recent
entry has news. Taps only: the text = `SheetActivity` with the card on the
aim and the keyboard up (✳: just the bar), the icon = the bar's recent
list, ✳ = a new chat. **Nothing polls**: it is redrawn when the app learns
something — the aim changes, the list of chats is loaded, the card shows a
reply (`Aimed.set` / `keep` / `saw` → `BarWidget.update`); no
`updatePeriodMillis`. So its last reply is the one the phone last saw, not
the server's latest: a reply that arrives while nothing of Jarvis is open
shows only once the card or the home screen has been opened. Pure part in
`core/BarLine.kt`. The test itself (the phone's own launcher for a few days)
is the owner's; its outcome goes on the board's ticket.

### Order (Dev board tickets)

1. `sheet-screen` — the sheet as its own screen. **Built 20 Dec** (see *The sheet*).
2. `bar-target` — the bar's target, the recent stack, the gestures; the sheet as a card on the bar, in-process. **Built 20 Dec** (see *The bar*, *The sheet*).
3. `app-in-sheet` — Jarvis app tiles open in the sheet. **Built 20 Dec** (see *The sheet*).
3b. `card-polish` — the owner's feedback on 1.0.451: no strip, closed/half/full, swipe on the bar, no handle or ✕, tabs as swiped pages, the list of chats in the card, apps scroll at half. **Built 20 Dec** (see *The bar*, *The sheet*).
4. `bar-widget` — the parallel test on the phone's own launcher. **Widget built 21 Dec** (see *Launcher or just an app*); the days on the stock launcher are the owner's.

Then: `home-chat-items`, `home-app-cards`, `app-api-chats`,
`launcher-motion`; `widgets-for-apps` parked.

## Principles

1. **Touch Jarvis as little as possible.** The web app stays the product.
   The desktop and the plain PWA must not change for the launcher, because the
   owner may keep using them alone. Whatever the launcher needs from Jarvis is
   small, and lives on its own route or endpoint.
2. **The home screen is native.** It is pressed dozens of times a day, so it
   has to be instant and work with the server down. Only Jarvis itself (chat,
   threads, apps) runs in a WebView.
3. **Jarvis owns the content; the phone owns the layout.** Which Jarvis apps
   exist, their names, icons and unread counts come from Jarvis. Where they
   sit on the home screen is stored on the phone.
4. **One APK, two uses.** Installed, it is a normal app. Set as the default
   home, it is the launcher. The same APK works for any instance (the URL is
   asked on first run).

## Decisions so far

| Topic | Decision |
|---|---|
| Layout | **Direction A**: a grid of icons, an "Ask Jarvis" bar above the dock. No "Today" strip in v1 |
| Dock | Five slots, any app: phone or Jarvis (e.g. a Jarvis mail app in place of the phone's mail) |
| Home grid | Curated: only what the owner adds. New phone apps go to the drawer only |
| Adding / removing | Long-press in the drawer → *Add to home*, or drag up. Long-press on home → *Remove from home* |
| Drawer | Swipe up. All phone apps, plus every Jarvis app, listed automatically. One search over both; nothing found → Enter asks Jarvis |
| Long-press, Jarvis app | Open app · Open its chat · New thread… · Copy app link · Remove from home |
| Long-press, phone app | App info · Uninstall · Ask Jarvis about it… · Remove from home |
| Opening a Jarvis app | **The sheet on its app tab** since 20 Dec (`app-in-sheet`, see *Next: the bar and the sheet*); before, the app view (*Built: step 2*) |
| Offline | The grid, dock and drawer always work (native). Jarvis shows "unreachable". Queued messages come later |
| Jarvis bar | ~~Sends to a new chat each time; its icon opens the full Jarvis~~ **Changed 20 Dec** (built in `bar-target`): the bar has a target, ✳ (a new chat) or a chat/thread, and its icon aims it (tap = recent, drag up/down = the stack, drag right = ✳, hold = all chats). The full Jarvis is the hold list's *Open Jarvis* and the Jarvis entry in the apps. See *Next: the bar and the sheet* |
| Bar: typing, voice, files | **Native, on the home screen itself** (changed after the first QA, 10 Dec: opening Jarvis's composer in a sheet felt like a shortcut, not a bar). It behaves like Jarvis's composer: type, 📎 opens the picker directly, 🎙 records with ✕ cancel · ✎ edit first (the transcript lands in the field) · ➤ send once transcribed. Send shows a loader on ➤, creates the chat, uploads, posts, then opens Jarvis on the new chat. The draft is the phone's own, not shared with Jarvis's Today draft |
| Gestures | Swipe up = drawer. Swipe down = Android's notification shade. Left and right move between home pages. No swipe-to-Today page: a Today page is made by placing an app's card on a home page (later) |
| Jarvis app icons | The emoji from the chat's title on a plain tile, with **Jarvis's small icon in a corner** (it reads like an asterisk: app\*, a Jarvis kind of app), and the red unread badge |
| Name | **Jarvis Launcher** (the home screen). Its second entry, the full Jarvis, is called **Jarvis** |
| Full Jarvis | A **Jarvis entry** of its own in the APK (a second launcher activity): a Jarvis icon to place anywhere, the bar's icon, and the target for the phone's power-button double-press shortcut |
| Sharing | Unchanged: an app's link opens the app alone, without the bridge. Chat + app + threads are the owner's only |
| Cards / Today page | **A separate track**, not part of the launcher and not a replacement for Jarvis's home. A card would be a page in an app's folder, pinned at a size (2×1 … 4×2), reading data that is already there (it never calls the AI when shown). The launcher may draw them later **Changed 20 Dec**: see *Next: the bar and the sheet* |

## Build order

1. **Launcher APK, v1**: direction A with icons only, the dock, the curated
   grid, the drawer and search, the Jarvis bar and a WebView for Jarvis. Use it
   as a normal app first, then make it the default home.
2. **App view**: one launcher-only page in Jarvis.
3. As needed: notifications in the APK, an offline queue, Jarvis as a share
   target, cards on the home screen.
4. **The bar and the sheet** (20 Dec): see *Next: the bar and the sheet*.

## What it needs from Jarvis

- The list of Jarvis apps: id, title, emoji, unread count and app badge. Either
  an existing endpoint called with the owner's login, or the page hands it to
  the native side over a JS bridge.

## Architecture

| Piece | Where |
|---|---|
| Home grid, dock, drawer, search, long-press menus, layout storage | Native (Kotlin, Jetpack Compose) |
| List of Jarvis apps and their icons | Cached on the phone; source: Jarvis |
| Jarvis bar | Native text field + mic; sends into Jarvis |
| Chat, threads, apps | One WebView on the instance's origin, kept warm |
| Notifications | v1: the installed PWA keeps receiving them (see below) |

Known constraints:
- **A WebView can't receive web push.** Jarvis's notifications use web push
  (`backend/src/push.ts`). Chrome holds the subscription and wakes the PWA's
  service worker, even when the PWA is closed. An app's WebView has no push
  service, so it can't subscribe. v1 keeps the PWA installed just for
  notifications. The cost: tapping a notification opens the PWA, a second
  Jarvis window, not the launcher's. Firebase push in the APK fixes that later.
- The drawer needs the list of installed apps. That means the
  `QUERY_ALL_PACKAGES` permission, or `<queries>` for launcher intents, which
  is enough.
- On some phones, gesture navigation animates less smoothly with a
  third-party launcher.

## Code, builds and updates

- The Android project lives in this repo, in `android/`.
- The APK is built in Docker by the deploy script, but **only when asked**
  (`--android`, like `--engine`). The deploy warns when `android/` changed since
  the last APK, so an ordinary deploy never rebuilds it.
- The instance serves the APK and a small version file. The launcher checks the
  file when it starts and once a day. When there's a newer version, it shows
  *Update available*. A tap downloads the APK and hands it to Android's
  installer, which asks "Update this app?". It needs the "install unknown
  apps" permission, granted once. Layout and login are kept.
- Downloading the APK by hand and installing it over the old one is the same
  update; it's how the first install happens. It only works if every APK is
  signed with **the same key**. The key stays on the host, out of the agent's
  reach like the other deploy secrets. Losing it means uninstalling and losing
  the layout.
- How it is built, concretely:
  - The toolchain (JDK 17, Android SDK 35, Gradle) is the image
    `android/toolchain/Dockerfile`. The deploy container has no Docker, so the
    image's only job is to copy itself into the `android-toolchain` volume,
    which `deploy` mounts read-only. Once, and again when that Dockerfile
    changes (deploy says so): `docker compose build android-toolchain &&
    docker compose run --rm android-toolchain`. Gradle's downloads go to the
    `android-gradle` volume, which only `deploy` mounts. x86_64 hosts only
    (Google ships aapt2 for linux-x86_64).
  - `docker compose run --rm deploy --android` runs the unit tests, builds a
    signed release APK, and publishes it with `version.json` into
    `agent/data/launcher/` (hidden from the agent like the rest of
    `agent/data`). An ordinary deploy never builds; it only notes when
    `android/` changed since the published APK.
  - The **versionCode** is the commit count of the last commit that touched
    `android/`: it only grows on `main`, and rebuilding the same native code
    gives the same number, so phones aren't offered a non-update. The
    versionName is `1.0.<versionCode>`.
  - **The signing key** lives on the host, outside the repo:
    `~/.config/jarvis-launcher/release.p12` and its `keystore.properties`
    (override the directory with `JARVIS_ANDROID_SIGNING`). Only the `setup`
    step (to create it for uid 1000) and `deploy` mount it. The first
    `--android` build creates it and says so. **Back it up.**
  - The instance serves, without a login (the APK holds no secret):
    `<instance>/api/launcher/jarvis-launcher.apk` and
    `<instance>/api/launcher/version.json` (`versionCode`, `versionName`,
    `sha256`, `size`, plus `apps_origin`, the one thing the native side needs
    that only the build knows: where app links point). First install: open
    the APK's address in the phone's browser.
- Most changes don't need a new APK at all: the chat, threads, apps and the
  later app view are web pages, and they update with a normal deploy. An APK
  update is only for the native part (home, drawer, bar).

## Built: step 1 (December 2026)

What `android/` does now, and what was decided while building it that the
table above didn't say.

**Pieces**

- *Jarvis Launcher* (`LauncherActivity`): MAIN + LAUNCHER and HOME + DEFAULT,
  so it is an app until chosen as the default home. The wallpaper shows
  through; grid of 5 columns lined up with the 5-slot dock, the bar between them.
- *Jarvis* (`JarvisActivity`): the full Jarvis, its own task in Recents,
  selectable by the power-button double-press. Both show **the same WebView**
  (`web/WebHost.kt`), created once per process on a `MutableContextWrapper`
  re-pointed at whichever activity shows it.
- The overlay over the home screen is that WebView, full screen. Hidden, it stays sized and is moved below
  the screen, so the page keeps its route, scroll and drafts. Home → the
  grid; back → the page's history down to where the overlay was opened, then
  the grid.

**Decisions**

| Topic | Decision |
|---|---|
| The list of Jarvis apps | Native code calls the **existing** `GET /api/conversations` (what the sidebar loads), keeps the top-level, unarchived chats with an `app_path`, and caches the result. Chosen over a JS bridge because the home screen must refresh each time it is shown and work offline, without the page being loaded or awake; a bridge would only know what the page last saw. No backend change |
| Its login | The owner's session token, read from the WebView's `localStorage` after each page load and route change (no web change). A 401 shows "Sign in to Jarvis" on the home screen, which opens the login page |
| Web additions | One, inert without the parameter: a chat's `?view=app\|chat` ("Open app", "Open its chat"), since replaced by the sheet's `?view=sheet&tab=app\|chat` (20 Dec). "New thread…" uses the existing `?thread=new`, so it is **not** simplified. The first build's Today `?compose=` went with the sheet |
| Route changes | On the already-loaded app shell the launcher pushes a history entry and fires `popstate`, the way the app's own links move, so opening an app never reloads Jarvis |
| The bar's requests | The same endpoints the web composer uses, with the owner's login: `POST /api/conversations`, `POST /api/uploads?conversationId=`, `POST /api/conversations/:id/messages`; dictation streams PCM16 at 16 kHz to `PUT /api/dictation/:id` a second at a time and finishes with `POST /api/dictation/:id/finish` (resuming from what the service says it holds). No backend change. Leaving the home screen mid-dictation keeps the words in the field. Offline, send says Jarvis is unreachable and keeps the draft |
| ✳ in the bar | Opens Jarvis on **Today**, a fresh start: back closes it rather than walking the earlier history. A Jarvis app's tile still lands on that app |
| Home pages | Each page is a grid of 5 × 5 cells; an icon stays in the cell it is dropped on, and dropping on another icon swaps them. Long-press on the wallpaper → *Add page* (to the right of the one shown) or *Delete this page* (its icons leave the home screen, the apps stay in the drawer; asked first when it has any). Dragging an icon to a side of the screen turns the page |
| Touches | Whatever is on top (Jarvis, the drawer) takes every touch in its bounds; nothing reaches the home screen under it (the first QA opened apps through Jarvis) |
| Closing the drawer | A swipe down closes it from anywhere when its list is at the top; scrolled, the swipe scrolls up first |
| Search, Enter | Opens the first match (an app, else a chat); with none, puts what was typed in the bar (one tap to send: what goes to Jarvis is seen first) |
| Search over chats | Once something is typed, Jarvis's other chats (top-level, not archived, without an app) are listed under the apps by title, at most 8, the best match then the most recent first; a tap opens the chat (in the sheet since 20 Dec). They come from the same `GET /api/conversations` the apps do, cached with them (the 300 most recent), so it works offline too. Not the messages inside them, nor items inside apps |
| Long-press, phone app | App info · Uninstall · Ask Jarvis about it… (the bar, pre-filled) · Remove from home. In the drawer, *Add to home* and *Add to dock* instead of *Remove* |
| Folders | Hold a dragged icon still over another one (about half a second: the cell gets a ring, the phone ticks) and drop: the two make a folder in that cell or dock slot; over a folder, it joins it. Dropped at once, it swaps as before. Tap opens it over the home screen (its name on top: tap to rename); its icons open, long-press and drag out like anywhere else. Long-press on the folder: *Rename…*, *Remove folder* (its apps go back on the page). One app left in it: the folder gives way to that app. Folders hold phone and Jarvis apps, never another folder; stored in the layout (`folders`, keys `f:<n>`) |
| Pinned shortcuts | An app's *Add to Home screen* (a browser's site, a contact, a place…) lands on the page shown, in its first free cell, with no dialog of ours (the app already asked): `PinShortcutActivity` answers Android's `CONFIRM_PIN_SHORTCUT`, which only the default home app gets. Drawn with the shortcut's icon and the app's small badge; tap opens it; long-press: *App info* (of the app that made it), *Remove from home*. It sits in a cell, the dock or a folder like any item (key `s:<package>/<id>`), and goes when its app is uninstalled or disables it. Home screen only, not in the drawer |
| Long-press on the wallpaper | Add page · Delete this page · Wallpaper · Default home app · Jarvis address… · Check for updates · the version |
| First-run dock | The phone's own dialer, messages, mail, browser and camera, when it has defaults for them |
| Jarvis app tile | The emoji on a cream tile (dark in dark mode), the white Jarvis silhouette (`badge-96.png`) tinted with the accent in a small circle bottom-right, a red badge with unread replies or, when there are none, the amber count the app set |
| Copy app link | The token from `/api/conversations/:id/app-token`, on the apps origin `version.json` reports (`apps_origin`), else on the instance |
| Update available | Checked at each start of the launcher and, after that, at most every half hour when the home screen shows (or *Check for updates*), so what the scheduled agent deploys reaches the phone within the hour. A banner above the grid; a tap downloads the APK into the app's cache, checks it against `version.json`'s `sha256`, and hands it to Android's installer. The first time it opens *Install unknown apps* for the launcher and carries on by itself once allowed |
| Debug builds | Allow plain http and WebView inspection, for a local test stack; release builds don't |

**Left for after**

- Search inside chats' messages and items inside apps (the wireframe's
  "Jarvis" results); the search finds chats by title only.
- The bar offline keeps the draft but doesn't queue it (open question below).
- Work-profile apps are not listed in the drawer (main profile only).
- No edit mode beyond long-press and drag.

## Built: step 2, the app view (12 Dec)

*Replaced on 20 Dec by the sheet (`app-in-sheet`, see* Next: the bar and the sheet*).*
It opened a Jarvis app as `/c/<id>?view=launcher`: the app full screen, a
round chat button in its corner opening the chat and its threads in a web
sheet (80% high, `&sheet=1` in the history). Its web code (`appView` in
ChatView) and the `?view=app|chat` parameters were removed with it.

**Bug reports and health** (11 Dec)

- *Reporting:* the system's **accessibility button** (navigation bar, or
  floating with gesture navigation), from any app. A tap takes a screenshot
  and opens the report page: draw on it with a finger (red), one comment,
  Send. Also *Report a bug…* in the wallpaper menu, and *Share → Jarvis
  Launcher* from any screenshot (no setup at all). The service
  (`report/BugReportService.kt`) asks for nothing but the button and the
  screenshot: no window content, no other app's events. Turning it on: Settings
  → Accessibility → *Report a launcher bug*; on a sideloaded APK Android first
  wants App info → ⋮ → *Allow restricted settings*.
- *Where reports go:* `POST /api/launcher/reports` (owner's login) →
  `agent/data/launcher/reports/<id>/` (`report.json`, `screenshot.png` with the
  marks burnt in). On the host only: Jarvis's own agent can't see `agent/data`.
  Not sent (offline): kept on the phone, sent when the home screen next shows.
  Each report carries the version, device, and the last days of health.
  With `agent/data/launcher/board.json` (`{ "app": "<slug>" }`) the backend
  also puts it straight onto that app's ticket board (`report-board.ts`,
  docs/dev-agent.md): a ticket at the top of *next*, the screenshot copied
  into the app's folder — where, unlike `agent/data`, Jarvis's agent can see
  it.
- *Health:* the launcher samples its CPU time when it comes to the front and
  when it leaves, split into in front / in the background, and counts its
  requests; nothing runs in between. One line per finished day goes to
  `POST /api/launcher/health` → `agent/data/launcher/health.jsonl`. Today's
  figure shows under the version in the wallpaper menu. Expected: background
  CPU well under 6 s per hour, under 20 requests per hour.
- *What keeps it light* (checked by `android/tools/idle-cpu.sh` on the
  emulator: CPU of the launcher and its WebView renderer at rest on the home
  screen, in the background and screen off, and the streams left open):
  - Jarvis hidden behind the home screen is really hidden (`INVISIBLE`, which
    the page sees as `visibilityState === 'hidden'`): it stops drawing.
  - The page, inside the launcher only (its user agent), closes its live
    streams when hidden and opens them again when shown; their heartbeat would
    otherwise wake the radio every 15 seconds all day. The one web addition
    besides `?view=` (`IN_LAUNCHER` in frontend/src/api.ts).
  - With no activity of ours started, the WebView's timers are paused.
  - The Jarvis app list is refreshed when the home screen shows, at most every
    30 seconds; updates at most every half hour; nothing runs in the
    background.

**App launches** (14 Dec). So that Jarvis can answer questions about the
owner's habits ("what do I open in the morning?"), the launcher writes down
each phone app it opens itself — home, dock, folders, drawer, search — as
`{ package, label, at }`, `at` in the phone's local time. Only those: no
*Usage access* permission, no time spent in the app, nothing in the
background; an app opened from a notification or the recents isn't seen.
When the home screen shows, each finished day goes in one request to
`POST /api/launcher/launches` and leaves the phone once accepted (sent again,
it replaces the first). The backend keeps one line per day in
`agent/data/launcher/launches.jsonl`, the last 90 days (`launches.ts`).
Jarvis's agent, which can't see `agent/data`, reads it through
`GET /internal/launches?from=&to=` (each day with a count per app). *Record
app launches* in the wallpaper menu, on by default: off stops it and deletes
what the phone holds, and what the instance holds
(`DELETE /api/launcher/launches`, retried when the home screen next shows if
it was offline).

**The dev agent** (11 Dec). A Paseo schedule runs an agent in this repo every
two hours, working from a ticket board (an ordinary Jarvis app): bug reports
from the phone land there as tickets, it sorts them out, and it builds the next ones, a few
related at a time, checks them on the emulator, commits on `main` and deploys
on its own. It never pushes: Julien reviews the day's commits and pushes.
Its playbook: [docs/dev-agent.md](dev-agent.md), with
[android/AGENT.md](../android/AGENT.md) for launcher work.

**Testing it without a phone.** `/dev/kvm` and an emulator image
(`system-images;android-35;google_apis;x86_64`) run fine in Docker on the
host: the APK, pointed at `e2e/stack.sh`'s throwaway Jarvis through
`adb reverse` (so it is `http://localhost:5273`, a secure context for the
microphone).

## Open questions

- [ ] The bar offline: v1 says "Jarvis is unreachable". Later, a native fallback could keep the text or the recording and send it when Jarvis is back.

Kept current while shaping. Each one is answered here once decided.

- [ ] Notifications in the APK itself (Firebase push): when the PWA's second window gets in the way.
