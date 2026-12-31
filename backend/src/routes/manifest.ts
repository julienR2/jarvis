import type { FastifyInstance } from 'fastify'

export async function manifestRoutes(app: FastifyInstance) {
  app.get('/manifest.webmanifest', async (_req, reply) => {
    // No `shortcuts` member: launcher shortcuts (chats offered on a long-press
    // of the installed icon) were tried twice and removed both times.
    const manifest = {
      name: 'Jarvis',
      short_name: 'Jarvis',
      description: 'AI assistant powered by Claude',
      // `id` spelled out at what it already defaulted to (start_url), so the
      // installed app keeps its identity if start_url ever changes. `scope`
      // is the whole origin: /c/<id> — the link other apps open — has to be
      // inside it for the installed app to capture it at all.
      id: '/',
      start_url: '/',
      scope: '/',
      display: 'standalone',
      // Chromium (desktop, Android): a link into the app opens in the app,
      // and reuses its open window rather than stacking new ones. Focused, not
      // navigated: `navigate-existing` reloads the window from scratch, while
      // `focus-existing` hands the URL to the page's launchQueue and the
      // router switches chat in place (frontend/src/hooks/useLaunchQueue.ts).
      // `auto` is for browsers that know neither. Safari and Firefox ignore
      // both members. No custom URL scheme: https links are the contract.
      launch_handler: { client_mode: ['focus-existing', 'auto'] },
      handle_links: 'preferred',
      // No `orientation` member on purpose: any value (even 'any') locks the PWA
      // and overrides the device rotation lock. Omitting it lets Android decide —
      // rotation lock is respected, with the usual manual rotate button.
      // The splash screen. One colour for both themes: a dark flash before the
      // light app is milder than a white one at night. `color_scheme_dark`, still
      // a proposal, will allow one per theme once Chrome on Android reads it.
      background_color: '#211f1c',
      // Dark on purpose, even though the app defaults to the light palette.
      // Android bakes this colour into the WebAPK at install time and paints the
      // status bar with it; since Android 15 made `setStatusBarColor` a no-op,
      // Chrome can no longer recolor that bar when the in-app theme changes.
      // Only the icon tint still follows the runtime `<meta name="theme-color">`,
      // so a light bar under a dark theme rendered white icons on beige. Pinning
      // both to the dark value keeps the bar legible in either theme (see the
      // matching pin in frontend/index.html and useTheme.tsx).
      theme_color: '#211f1c',
      icons: [
        { src: '/icons/icon-48.png', sizes: '48x48', type: 'image/png' },
        { src: '/icons/icon-72.png', sizes: '72x72', type: 'image/png' },
        { src: '/icons/icon-96.png', sizes: '96x96', type: 'image/png' },
        { src: '/icons/icon-144.png', sizes: '144x144', type: 'image/png' },
        { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
        { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
        { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'maskable' },
        { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
      ],
      share_target: {
        action: '/share',
        method: 'POST',
        enctype: 'multipart/form-data',
        params: {
          title: 'title',
          text: 'text',
          url: 'url',
          files: [
            {
              name: 'files',
              accept: ['*/*'],
            },
          ],
        },
      },
    }

    return reply
      .header('Content-Type', 'application/manifest+json')
      .header('Cache-Control', 'no-cache')
      .send(manifest)
  })
}
