import { test, expect } from '../helpers'

/**
 * A shared app installs on a phone's home screen as itself
 * (backend/src/app-manifest.ts): opened from its share link, the page links a
 * manifest built for that app — its name, its icon, a start URL that still
 * opens it months later. Opened with the owner's session, it links none: an
 * icon must never carry the account.
 */
const API = process.env.E2E_API || 'http://127.0.0.1:3105'
const APP = '00000000-0000-4000-8000-000000000004' // '◫ Fixture app', in apps/fixture

async function shareToken(request: import('@playwright/test').APIRequestContext): Promise<string> {
  const res = await request.get(`${API}/api/conversations/${APP}/app-token`, {
    headers: { Authorization: `Bearer ${process.env.E2E_TOKEN}` },
  })
  expect(res.ok()).toBe(true)
  return ((await res.json()) as { token: string }).token
}

test.describe('installing a shared app', () => {
  test('its share link links a manifest that opens the app, named and iconed after it', async ({ page }) => {
    const token = await shareToken(page.request)
    await page.goto(`${API}/api/apps/fixture/?token=${encodeURIComponent(token)}`)
    await expect(page.getByTestId('fixture-app')).toBeVisible()

    const href = await page.locator('link[rel="manifest"]').getAttribute('href')
    const manifestUrl = new URL(href!, page.url())
    expect(manifestUrl.pathname).toBe('/api/apps/fixture/__jarvis/manifest.webmanifest')

    const res = await page.request.get(manifestUrl.href)
    expect(res.headers()['content-type']).toContain('application/manifest+json')
    const m = await res.json()
    // The chat's title (the fixture's has no emoji, so a letter icon).
    expect(m).toMatchObject({ name: '◫ Fixture app', display: 'standalone' })
    const at = (u: string) => new URL(u, manifestUrl)
    expect(at(m.scope).pathname).toBe('/api/apps/fixture/')
    expect(at(m.id).href).toBe(at(m.scope).href)

    // The start URL opens the app with no cookie at all, as a fresh launch would.
    const start = await page.request.get(at(m.start_url).href, { headers: { Cookie: '' } })
    expect(start.ok()).toBe(true)
    expect(await start.text()).toContain('Fixture app')

    // Chrome needs a 192 and a 512 to install; with no icon.png they are generated.
    for (const size of [192, 512]) {
      const icon = m.icons.find((i: { sizes: string }) => i.sizes === `${size}x${size}`)
      const png = await page.request.get(at(icon.src).href)
      expect(png.headers()['content-type']).toBe('image/png')
      const buf = await png.body()
      expect(buf.readUInt32BE(16)).toBe(size)
    }

    // The page's favicon too, which a plain shortcut takes its icon from.
    const favicon = await page.locator('link[rel="icon"]').getAttribute('href')
    const fav = await page.request.get(new URL(favicon!, page.url()).href)
    expect(fav.headers()['content-type']).toBe('image/png')

    // And Chromium itself agrees it can be installed — but for the test's
    // browser context being incognito, which no manifest can change.
    const cdp = await page.context().newCDPSession(page)
    const { installabilityErrors } = await cdp.send('Page.getInstallabilityErrors')
    expect(installabilityErrors.filter((e) => e.errorId !== 'in-incognito')).toEqual([])
  })

  test("the owner's session gets no manifest, and no way to one", async ({ page }) => {
    await page.goto(`${API}/api/apps/fixture/?token=${process.env.E2E_TOKEN}`)
    await expect(page.getByTestId('fixture-app')).toBeVisible()
    await expect(page.locator('link[rel="manifest"]')).toHaveCount(0)
    const res = await page.request.get(
      `${API}/api/apps/fixture/__jarvis/manifest.webmanifest?token=${process.env.E2E_TOKEN}`,
    )
    expect(res.status()).toBe(404)
  })
})
