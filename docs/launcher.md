# Jarvis launcher — design

Status: **step 1 built**, December 2026 (`android/`). See *Built* below for
what exists and the decisions taken while building it.

An Android home screen with Jarvis built in. Phone apps and Jarvis apps sit
side by side, and Jarvis is one tap away from anywhere. It replaces the
"small Android wrapper for pinned shortcuts" planned in
[home-screen-shortcuts.md](home-screen-shortcuts.md): once the home screen
is ours, putting a Jarvis app on it is a launcher feature, not a separate
app. iOS is out of scope.

Wireframes: the Paseo artifact `jarvis-launcher-wireframes` on the dev host
(`~/.local/share/paseo-artifacts/jarvis-launcher-wireframes/index.html`). It
is not in this repo, because it uses real examples.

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
| Opening a Jarvis app | v1: Jarvis's existing chat page for it, in the launcher's WebView. Later: the **app view**, with the app full screen and its chat and threads in a pull-up sheet, as a separate page only the launcher uses |
| Offline | The grid, dock and drawer always work (native). Jarvis shows "unreachable". Queued messages come later |
| Jarvis bar | Sends to a **new chat** each time, like starting one in Jarvis. The Jarvis icon at its left opens the full Jarvis |
| Bar: typing, voice, files | **Exactly Jarvis's composer**: tap the mic to dictate; while recording, one button sends right away and one stops to edit the text first; attach files and photos. To get that without writing it twice, the bar on the home screen is a native placeholder. A tap opens Jarvis's own composer for a new chat, as a sheet in the warm WebView, with recording already started when the mic was tapped. The one web addition: a URL parameter that opens a new chat's composer, optionally recording |
| Gestures | Swipe up = drawer. Swipe down = Android's notification shade. Nothing else in v1; swipe left stays free for a later Today page |
| Jarvis app icons | The emoji from the chat's title on a plain tile, with **Jarvis's small icon in a corner** (it reads like an asterisk: app\*, a Jarvis kind of app), and the red unread badge |
| Name | **Jarvis Launcher** (the home screen). Its second entry, the full Jarvis, is called **Jarvis** |
| Full Jarvis | A **Jarvis entry** of its own in the APK (a second launcher activity): a Jarvis icon to place anywhere, the bar's icon, and the target for the phone's power-button double-press shortcut |
| Sharing | Unchanged: an app's link opens the app alone, without the bridge. Chat + app + threads are the owner's only |
| Cards / Today page | **A separate track**, not part of the launcher and not a replacement for Jarvis's home. A card would be a page in an app's folder, pinned at a size (2×1 … 4×2), reading data that is already there (it never calls the AI when shown). The launcher may draw them later |

## Build order

1. **Launcher APK, v1**: direction A with icons only, the dock, the curated
   grid, the drawer and search, the Jarvis bar and a WebView for Jarvis. Use it
   as a normal app first, then make it the default home.
2. **App view**: one launcher-only page in Jarvis.
3. As needed: notifications in the APK, an offline queue, Jarvis as a share
   target, cards on the home screen.

## What it needs from Jarvis

- The list of Jarvis apps: id, title, emoji, unread count and app badge. Either
  an existing endpoint called with the owner's login, or the page hands it to
  the native side over a JS bridge.
- Later, the app view route.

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
  through; grid of 4 columns, the bar, the 5-slot dock.
- *Jarvis* (`JarvisActivity`): the full Jarvis, its own task in Recents,
  selectable by the power-button double-press. Both show **the same WebView**
  (`web/WebHost.kt`), created once per process on a `MutableContextWrapper`
  re-pointed at whichever activity shows it.
- The overlay over the home screen is that WebView, full screen (an app's
  chat, ✳) or as a sheet (the bar). Hidden, it stays sized and is moved below
  the screen, so the page keeps its route, scroll and drafts. Home → the
  grid; back → the page's history down to where the overlay was opened, then
  the grid.

**Decisions**

| Topic | Decision |
|---|---|
| The list of Jarvis apps | Native code calls the **existing** `GET /api/conversations` (what the sidebar loads), keeps the top-level, unarchived chats with an `app_path`, and caches the result. Chosen over a JS bridge because the home screen must refresh each time it is shown and work offline, without the page being loaded or awake; a bridge would only know what the page last saw. No backend change |
| Its login | The owner's session token, read from the WebView's `localStorage` after each page load and route change (no web change). A 401 shows "Sign in to Jarvis" on the home screen, which opens the login page |
| Web additions | Three, all inert without the parameter: Today `?compose=text\|voice\|files[&text=]` (the bar), a chat's `?view=app\|chat` ("Open app", "Open its chat"). "New thread…" uses the existing `?thread=new`, so it is **not** simplified |
| Route changes | On the already-loaded app shell the launcher pushes a history entry and fires `popstate`, the way the app's own links move, so opening an app or the composer never reloads Jarvis |
| 📎 in the bar | A page can't open its file picker without a tap of its own, so the launcher taps Jarvis's own *Attach* button for the owner (a real touch event on the WebView) once the composer is there. The picker is Android's, with the camera offered |
| 🎙 in the bar | `?compose=voice` starts Jarvis's recorder; send-now and edit-first are Jarvis's own buttons. Closing the sheet mid-recording presses *Transcribe to text*: the words stay, as text in the draft |
| Typing in the bar | The keyboard is brought up by the launcher once the page has focused its composer (a page can't do that alone) |
| Search, Enter | Opens the first match; with none, opens the composer with what was typed (one tap to send: what goes to Jarvis is seen first). The search covers app names only in v1, not chats or items in them |
| Long-press, phone app | App info · Uninstall · Ask Jarvis about it… (the composer, pre-filled) · Remove from home. In the drawer, *Add to home* and *Add to dock* instead of *Remove* |
| Long-press on the wallpaper | Wallpaper · Default home app · Jarvis address… · Check for updates · the version |
| First-run dock | The phone's own dialer, messages, mail, browser and camera, when it has defaults for them |
| Jarvis app tile | The emoji on a cream tile (dark in dark mode), the white Jarvis silhouette (`badge-96.png`) tinted with the accent in a small circle bottom-right, a red badge with unread replies or, when there are none, the amber count the app set |
| Copy app link | The token from `/api/conversations/:id/app-token`, on the apps origin `version.json` reports (`apps_origin`), else on the instance |
| Update available | Checked at each start of the launcher and, after that, at most once a day when the home screen shows (or *Check for updates*). A banner above the grid; a tap downloads the APK into the app's cache, checks it against `version.json`'s `sha256`, and hands it to Android's installer. The first time it opens *Install unknown apps* for the launcher and carries on by itself once allowed |
| Debug builds | Allow plain http and WebView inspection, for a local test stack; release builds don't |

**Left for step 2 and after**

- The app view (step 2): opening a Jarvis app still lands on its chat page,
  and "Open app" / "Open its chat" pick the pane with `?view=`.
- Search over chats and items inside apps (the wireframe's "Chats" and
  "Jarvis" results); v1 searches app names.
- The bar offline keeps nothing (open question below).
- Work-profile apps are not listed in the drawer (main profile only).
- Reordering is by drag only; there is no edit mode, folders or pages.

**Testing it without a phone.** `/dev/kvm` and an emulator image
(`system-images;android-35;google_apis;x86_64`) run fine in Docker on the
host: the APK, pointed at `e2e/stack.sh`'s throwaway Jarvis through
`adb reverse` (so it is `http://localhost:5273`, a secure context for the
microphone).

## Open questions

- [ ] The bar offline: v1 says "Jarvis is unreachable". Later, a native fallback could keep the text or the recording and send it when Jarvis is back.

Kept current while shaping. Each one is answered here once decided.

- [ ] Notifications in the APK itself (Firebase push): when the PWA's second window gets in the way.
