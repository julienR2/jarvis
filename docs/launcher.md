# Jarvis launcher — design

Status: **step 1 being built**, December 2026 (`android/`). See *Built* below for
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
| Long-press, phone app | App info · Uninstall · Ask Jarvis about it… |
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

## Open questions

- [ ] The bar offline: v1 says "Jarvis is unreachable". Later, a native fallback could keep the text or the recording and send it when Jarvis is back.

Kept current while shaping. Each one is answered here once decided.

- [ ] Notifications in the APK itself (Firebase push): when the PWA's second window gets in the way.
