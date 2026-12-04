// Puppeteer (or any script driving Chromium) from inside the agent's sandbox.
//
// In the sandbox, every request leaves through a proxy that needs credentials
// and terminates TLS with a per-session CA. curl, Python and Node pick both up
// from the environment; Chromium picks up neither: it ignores credentials in a
// proxy URL, and it doesn't read the CA bundle. This module bridges that.
// Outside the sandbox (no proxy in the environment) both functions are no-ops,
// so a script using them runs the same anywhere.
//
//   const { launchOptions, authenticate } = require('/jarvis/agent/skills/browser/sandbox-chrome.cjs')
//   const browser = await puppeteer.launch(launchOptions({ executablePath, args: ['--no-sandbox'] }))
//   await authenticate(browser)                 // every page it opens, popups included
//   const page = await browser.newPage()
//   await authenticate(page)                    // before this page's first goto()

'use strict'

const fs = require('fs')
const { X509Certificate, createHash } = require('crypto')

const PEM = /-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g

function proxy() {
  const raw = process.env.HTTPS_PROXY || process.env.https_proxy
  if (!raw) return null
  try {
    const u = new URL(raw)
    return {
      server: `${u.protocol}//${u.hostname}:${u.port}`,
      username: decodeURIComponent(u.username),
      password: decodeURIComponent(u.password),
    }
  } catch {
    return null
  }
}

/**
 * SPKI hashes of the sandbox's own CA: the certificates in the session's
 * bundle that aren't in the system store. Only those are trusted on top of
 * Chromium's usual checks — never "ignore every certificate error".
 */
function sandboxCaSpki() {
  const bundle = process.env.CURL_CA_BUNDLE || process.env.SSL_CERT_FILE
  if (!bundle || !fs.existsSync(bundle)) return []
  let system = ''
  try {
    system = fs.readFileSync('/etc/ssl/certs/ca-certificates.crt', 'utf8')
  } catch {
    /* no system store: every cert in the bundle counts as the sandbox's */
  }
  const known = new Set(system.match(PEM) || [])
  return (fs.readFileSync(bundle, 'utf8').match(PEM) || [])
    .filter((pem) => !known.has(pem))
    .map((pem) => {
      const spki = new X509Certificate(pem).publicKey.export({ type: 'spki', format: 'der' })
      return createHash('sha256').update(spki).digest('base64')
    })
}

/** Puppeteer launch options, with the sandbox's proxy and CA added when there is one. */
function launchOptions(options = {}) {
  const p = proxy()
  if (!p) return options
  const spki = sandboxCaSpki()
  return {
    ...options,
    args: [
      ...(options.args || []),
      `--proxy-server=${p.server}`,
      ...(spki.length ? [`--ignore-certificate-errors-spki-list=${spki.join(',')}`] : []),
    ],
  }
}

/**
 * Answer the proxy's credential challenge. Pass the browser to cover every
 * page it opens (popups included), and await it on a page before its first
 * goto() — a page created just now may navigate before the browser-wide
 * handler has reached it.
 */
async function authenticate(browserOrPage) {
  const p = proxy()
  if (!p || !p.username) return
  const creds = { username: p.username, password: p.password }
  if (typeof browserOrPage.authenticate === 'function') {
    await browserOrPage.authenticate(creds)
    return
  }
  const apply = async (target) => {
    if (target.type() !== 'page') return
    const page = await target.page()
    if (page) await page.authenticate(creds)
  }
  browserOrPage.on('targetcreated', (t) => apply(t).catch(() => {}))
  await Promise.all(browserOrPage.targets().map((t) => apply(t).catch(() => {})))
}

module.exports = { launchOptions, authenticate }
