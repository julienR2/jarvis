/**
 * The web app's manifest, for an install without a default backend: a browser
 * fetches it without cookies, so it names no account. The same as the backends'
 * (backend/src/routes/manifest.ts, which has the reasons); a test compares them.
 */
export const MANIFEST = {
  name: 'Jarvis',
  short_name: 'Jarvis',
  description: 'AI assistant powered by Claude',
  id: '/',
  start_url: '/',
  scope: '/',
  display: 'standalone',
  launch_handler: { client_mode: ['focus-existing', 'auto'] },
  handle_links: 'preferred',
  background_color: '#faf9f7',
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
