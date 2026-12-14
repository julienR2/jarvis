/**
 * `window.jarvis`, put at the top of every app page: how an app talks to the
 * chat it lives in, with no credential of its own.
 *
 * The app asks the page around it (postMessage); the Jarvis UI answers with
 * the owner's session, which never enters the frame. So the app link (the only
 * share), opened on its own in a tab, has no parent to ask and no bridge at all — nothing to
 * leak, which a webhook token written into the app's source could not say.
 *
 *   jarvis.available          inside Jarvis (false on the app link)
 *   jarvis.send(text)         post into the chat as the user; the chat answers
 *   jarvis.ask(prompt)        a one-off answer for the app, kept out of the chat
 *   jarvis.prefill({quote, text})  stage a message the user finishes and sends:
 *                             quote above the composer, text in it, the chat
 *                             brought into view and the input focused
 *   jarvis.run(name, payload, {sync})  fire a routine of this chat
 *   jarvis.openDoc(path)      open a document beside the chat, as a tab
 *   jarvis.openThread({quote, text, send})  a side chat of this chat, shown:
 *                             quote above its input, text in it; resolves
 *                             with its id once the person sends (null if
 *                             they close it) — or, with send, started at once
 *   jarvis.openConversation(id)  a side chat of this chat beside it, any
 *                             other chat in its place
 *   jarvis.context()          { conversationId, title, topic }
 *   jarvis.onMessage(fn)      each finished answer in the chat: { id, role, text }
 *   jarvis.setBadge(n)        the count shown on the chat (and in the app icon's
 *                             total); null or 0 clears it — see app-badge.ts
 *   jarvis.transcribe(audio)  the words in a recording (a Blob or File, any
 *                             format ffmpeg reads), by Jarvis's own speech-to-text
 *
 * Calls return promises; they reject when the bridge is unavailable.
 *
 * On an apps origin of its own, the first open of an app inside Jarvis also
 * takes over what the app kept in the interface's storage, then reloads.
 */
const SCRIPT = `(function () {
  if (window.jarvis) return
  var inside = window.parent !== window
  var pending = {}, seq = 0, listeners = []
  function call(method, args) {
    if (!inside) return Promise.reject(new Error('Not inside Jarvis: open this app from its chat'))
    return new Promise(function (resolve, reject) {
      var id = 'jarvis-' + (++seq) + '-' + Date.now()
      pending[id] = { resolve: resolve, reject: reject }
      window.parent.postMessage({ type: 'jarvis:call', id: id, method: method, args: args }, '*')
    })
  }
  window.addEventListener('message', function (e) {
    if (e.source !== window.parent || !e.data) return
    var d = e.data
    if (d.type === 'jarvis:result' && pending[d.id]) {
      var p = pending[d.id]
      delete pending[d.id]
      if (d.error) p.reject(new Error(d.error))
      else p.resolve(d.value)
    } else if (d.type === 'jarvis:message') {
      listeners.slice().forEach(function (fn) { try { fn(d.message) } catch (err) { console.error(err) } })
    }
  })
  window.jarvis = {
    available: inside,
    send: function (text) { return call('send', { text: String(text) }) },
    ask: function (prompt) { return call('ask', { prompt: String(prompt) }) },
    prefill: function (opts) {
      if (typeof opts === 'string') opts = { text: opts }
      opts = opts || {}
      return call('prefill', {
        quote: opts.quote == null ? undefined : String(opts.quote),
        text: opts.text == null ? undefined : String(opts.text),
      })
    },
    run: function (name, payload, opts) { return call('run', { name: String(name), payload: payload || {}, sync: !!(opts && opts.sync) }) },
    openDoc: function (path) { return call('openDoc', { path: String(path) }) },
    openThread: function (opts) {
      if (typeof opts === 'string') opts = { text: opts }
      opts = opts || {}
      return call('openThread', {
        quote: opts.quote == null ? undefined : String(opts.quote),
        text: opts.text == null ? undefined : String(opts.text),
        send: !!opts.send,
      })
    },
    openConversation: function (id) { return call('openConversation', { id: String(id) }) },
    context: function () { return call('context', {}) },
    setBadge: function (n) { return call('setBadge', { count: n == null ? null : Number(n) }) },
    transcribe: function (audio) {
      if (!(audio instanceof Blob)) return Promise.reject(new Error('transcribe takes a Blob or File'))
      return call('transcribe', { audio: audio })
    },
    onMessage: function (fn) {
      listeners.push(fn)
      return function () { listeners = listeners.filter(function (g) { return g !== fn }) }
    },
  }

  // First open on an origin of its own (VITE_APPS_ORIGIN): take over what this
  // app kept in the interface's storage when it ran there, before the app
  // starts (it reads its storage as it starts), then reload with it. Once per app and device; see the interface's
  // lib/appStorageHandover.ts.
  var MARK = 'jarvis:storage-handed'
  var sameOrigin = false
  try { sameOrigin = !inside || window.parent.location.origin === location.origin } catch (e) { sameOrigin = false }
  var marked = true
  try { marked = !!localStorage.getItem(MARK) } catch (e) { marked = true }
  // The preview asks for it (handover=1) only when it holds something to give.
  var asked = /[?&]handover=1(&|$)/.test(location.search)
  if (inside && asked && !sameOrigin && !marked) {
    // The rest of the page becomes inert, hidden text: none of the app's
    // scripts run against the empty storage (window.stop() alone doesn't stop
    // a page that has already arrived).
    document.write('<plaintext style="display:none">')
    var finished = false
    var finish = function (items) {
      if (finished) return
      finished = true
      try {
        if (items) Object.keys(items).forEach(function (k) { localStorage.setItem(k, String(items[k])) })
        localStorage.setItem(MARK, new Date().toISOString())
      } catch (e) { /* storage full or blocked: the app starts as it is */ }
      location.reload()
    }
    call('legacyStorage', {}).then(finish, function () { finish(null) })
    setTimeout(function () { finish(null) }, 4000)
  }
})()`

const TAG = `<script>${SCRIPT}</script>`

export function withJarvisBridge(html: string): string {
  const head = html.match(/<head[^>]*>/i)
  if (head) return html.replace(head[0], head[0] + TAG)
  return TAG + html
}
