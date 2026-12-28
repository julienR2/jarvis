# Home-screen shortcuts — what was tried, and what to do instead

The wrapper below was built, as a whole Android home screen, and removed in
December 2026: it is on the branch `archive/android-launcher`.

Status: **parked**, December 2026. Pick up again after the sandbox work
(`docs/multi-tenant-sandboxes.md`).

The wish: put a chat, an app, or both on an Android home screen as an icon of
their own, opening straight onto it, for the owner and for someone an app is
shared with. Everything below was built, deployed, tried on a phone and
reverted. Nothing of it is in the code now.

## Decision

1. **Shortcuts come from a small Android wrapper app**, not from the web app.
   The wrapper calls `ShortcutManager.requestPinShortcut()` — the one API
   that pins a real shortcut, with its own icon and label, opening a given
   URL in the wrapper's WebView, full screen. The web side only has to say
   *what* to pin (a `window.Android.pinShortcut(url, label, icon)` bridge, or
   an intent the page fires).
2. **Until then**, an app goes on a home screen by hand: copy its share link,
   open it in Chrome, ⋮ → Add to home screen. That is a plain shortcut: it
   opens in a Chrome tab.
3. **Apps on an origin of their own** is a separate question, about security
   rather than shortcuts. It is worth doing, during the sandbox work: see the
   last section.

## Why the web side can't do it

- **No web API pins a shortcut.** A page can offer one thing:
  `beforeinstallprompt`, which *installs* a PWA. Chrome's "Create shortcut" is
  in its menu only.
- **The installed Jarvis owns its whole origin.** Its manifest scope is `/`.
  On Android every link under it — `/api/apps/…` included — opens back inside
  the installed Jarvis: `target=_blank`, and even an `intent://` URL naming
  Chrome's package. So from inside the installed Jarvis there is no way to
  reach a Chrome tab on the same origin, and Chrome's add-to-home-screen sheet
  answers "This app is already installed".
- **The manifest's `shortcuts`** (a long-press on the installed icon, then
  drag one out) work, but: four at most, Chrome refreshes them about once a
  day, they open the chat inside Jarvis, and they show Jarvis's icon. Tried
  and removed twice.

## What was tried

| Attempt | What it did | Why it was dropped |
|---|---|---|
| Launcher shortcuts in the Jarvis manifest ("Add to shortcuts" in a chat's menu, a list in Settings) | Long-press the Jarvis icon, drag a chat out | Slow to update, max four, Jarvis's icon, little used |
| A manifest per shared app (name, generated letter icon, `start_url` carrying the share token) | Chrome offers to install the app as its own PWA | On the owner's phone it collides with the installed Jarvis ("already installed") |
| An "Install app" pill on share-link pages (`beforeinstallprompt`) | One tap to install | Chrome decides when to fire it; another install, when the wish was a shortcut |
| "Install on this phone" in the menu (`intent://…;package=com.android.chrome`) | Meant to open the app in Chrome | Android routed it back into the installed Jarvis |
| Apps on a host of their own (`VITE_APPS_ORIGIN`, an nginx site per instance) + "Open in new tab" as an intent to Chrome | Leaves Jarvis's scope, so Chrome gets the link | Works, but a lot of moving parts for a manual flow; parked with the security question below |
| Emoji icons: the emoji a chat's title starts with, as the app's manifest icon and favicon (Noto Emoji's 512px PNGs, cached) | Nice icons | Only matters once shortcuts exist; reusable by the wrapper |

Worth keeping from these, for the wrapper:

- The **emoji icon** idea. Chat titles almost all start with one; Noto
  publishes each as `https://fonts.gstatic.com/s/e/notoemoji/latest/<code
  points, hex, "_"-joined>/512.png` (try with U+FE0F, then without).
- The **share token in the shortcut's URL**: an app's cookie lasts a day, a
  shortcut months. Rotating the link breaks the shortcut — that is the revoke.
- The **name**: the chat's title without its emoji, not the app's `<title>`
  (the agent's, often long).

## The wrapper, sketched

- A Kotlin app with one full-screen WebView on Jarvis's origin. It can replace
  the PWA entirely, or sit beside it for shortcuts only.
- A JS bridge (`addJavascriptInterface`) exposing `pinShortcut(url, label,
  iconUrl)`. The app chat's menu calls it when present ("Add to home screen"),
  and nothing shows when absent (browser, iOS).
- Each pinned shortcut is an intent to the wrapper with the URL. The wrapper
  opens it: the chat at `/c/<id>`, or the app alone at its share link, full
  screen.
- For someone who has only a share link and not the wrapper: Chrome's menu,
  as today.

## Apps on an origin of their own — is it worth it?

**Yes, and for security, not for shortcuts.** Today an app is served from
Jarvis's own origin and framed with `sandbox="allow-scripts
allow-same-origin …"`. Same origin plus `allow-same-origin` means the app's
script is, to the browser, the Jarvis page:

- it can read `localStorage.token` — the owner's session, the whole account,
  for weeks;
- it can call any `/api/` route as the owner, from the preview pane or from
  a share link the owner opens in a signed-in browser.

App code is written by the agent, sometimes from web pages, emails or files it
was given. So an app is the shortest path around the agent isolation (the
engine sees no secrets and can't change Jarvis): a planted line in an app
reaches everything the owner's browser can. The apps skill tells the agent
never to read `token`; that is a convention, not a boundary.

What a host of its own costs, as tried:

- an nginx site (one rule can serve every instance:
  `jarvis[-<name>]-apps.<domain>` → that instance's backend, `/api/` only);
- `VITE_APPS_ORIGIN` set per instance. **It currently never reaches the
  build**: vite reads `frontend/.env` only, and the deploy runs without the
  root `.env`. Compose has to hand it to the `deploy` and `frontend` services
  (and the e2e stack must drop it, or tests load prod's apps);
- every app's `localStorage` starts empty once (it stays with the old origin);
- links built from `API_BASE` (the share link in `ChatView`) must use the apps
  origin too.

Caveats to settle then:

- A **subdomain is same-site**. The session cookie (`SameSite=Lax`) still
  rides requests from the apps host to Jarvis's. CORS today reflects any
  origin (`origin: true`) without credentials, which stops reading
  responses and most writes, but a separate registrable domain, or a strict
  CORS allowlist, is the cleaner boundary.
- With one stack serving several people (the sandbox plan), each tenant's
  apps need their own origin or path, or one tenant's app sits beside
  another's storage.
- Moving the session out of `localStorage` (an HttpOnly cookie only) would
  close the token-reading half on its own, whatever the origin.
