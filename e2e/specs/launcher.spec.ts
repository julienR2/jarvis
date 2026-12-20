import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'fs'
import { dirname, join } from 'path'
import { test, expect, signIn } from '../helpers'

const SECOND_APP = '00000000-0000-4000-8000-000000000008'

/**
 * What the Jarvis Launcher (android/, docs/launcher.md) asks of the instance.
 * Nothing here changes the desktop or the plain PWA: a public APK route, and
 * a URL parameter that only the launcher asks for.
 */
test.describe('launcher', () => {
  test('the APK and its version file: absent until deploy --android, then served without a login', async ({ request }) => {
    // The throwaway backend keeps its data beside the credentials file; the
    // launcher's files go in a folder there, as in agent/data on an instance.
    const dir = join(dirname(process.env.E2E_CREDENTIALS!), 'launcher')
    // Its own two files only: the reports test writes in the same folder, in parallel.
    const own = () => ['version.json', 'jarvis-launcher.apk'].forEach((f) => rmSync(join(dir, f), { force: true }))
    own()
    expect((await request.get('api/launcher/version.json')).status()).toBe(404)
    expect((await request.get('api/launcher/jarvis-launcher.apk')).status()).toBe(404)

    mkdirSync(dir, { recursive: true })
    const apk = Buffer.from('PK\u0003\u0004 not really an apk')
    writeFileSync(join(dir, 'jarvis-launcher.apk'), apk)
    writeFileSync(join(dir, 'version.json'), JSON.stringify({ versionCode: 412, versionName: '1.0.412', commit: 'abc', sha256: 'f'.repeat(64), size: apk.length }))
    try {
      const v = await request.get('api/launcher/version.json')
      expect(v.status()).toBe(200)
      const served = await v.json()
      expect(served).toMatchObject({ versionCode: 412, versionName: '1.0.412', sha256: 'f'.repeat(64), size: apk.length, apk: 'jarvis-launcher.apk' })
      // The instance's apps origin (VITE_APPS_ORIGIN) when it has one, for app links.
      expect(served.apps_origin === null || typeof served.apps_origin === 'string').toBe(true)
      const a = await request.get('api/launcher/jarvis-launcher.apk')
      expect(a.status()).toBe(200)
      expect(a.headers()['content-type']).toBe('application/vnd.android.package-archive')
      expect(Buffer.from(await a.body())).toEqual(apk)
    } finally {
      own()
    }
  })

  test('?view= opens a chat with an app on its app or on its chat, once', async ({ page }) => {
    await signIn(page)
    await page.setViewportSize({ width: 390, height: 844 })
    const composer = page.getByPlaceholder('How can I help you today?')
    const app = page.locator('iframe[title="App preview"]')
    await page.goto(`c/${SECOND_APP}?view=chat`)
    await expect(composer).toBeVisible()
    await expect(app).toBeHidden()
    await expect(page).not.toHaveURL(/view=/)
    await page.goto(`c/${SECOND_APP}?view=app`)
    await expect(app).toBeVisible()
    await expect(composer).toBeHidden()
    await expect(page).not.toHaveURL(/view=/)
  })

  test('?view=launcher is the plain chat page outside the launcher', async ({ page }) => {
    await signIn(page)
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(`c/${SECOND_APP}?view=launcher`)
    await expect(page.getByTestId('phone-strip')).toBeVisible()
    await expect(page.getByTestId('app-view-jarvis')).toHaveCount(0)
  })

  test.describe('in the launcher', () => {
    test.use({ userAgent: 'Mozilla/5.0 (Linux; Android 15) Chrome/131.0 Mobile JarvisLauncher/1.0', viewport: { width: 390, height: 844 } })

    test('the app view: the app full screen, its chat and threads in a sheet the chat button opens; back closes it', async ({ page }) => {
      await signIn(page)
      const app = page.locator('iframe[title="App preview"]')
      const sheet = page.getByTestId('app-view-sheet')
      const button = page.getByTestId('app-view-jarvis')
      const composer = page.getByPlaceholder('How can I help you today?')
      await page.goto(`c/${SECOND_APP}?view=launcher`)
      await expect(app).toBeVisible()
      await expect(page.getByTestId('phone-strip')).toHaveCount(0)
      await expect(sheet).toBeHidden()
      // A discreet button in the app's bottom-right corner.
      const at = (await button.boundingBox())!
      expect(at.x + at.width).toBeGreaterThan(390 - 32)
      expect(at.y + at.height).toBeGreaterThan(844 - 32)

      await button.click()
      await expect(page).toHaveURL(/view=launcher&sheet=1/)
      await expect(sheet).toBeVisible()
      await expect(composer).toBeVisible()
      // 80% of the height, over the app.
      const box = (await sheet.boundingBox())!
      expect(Math.round(box.height)).toBe(Math.round(844 * 0.8))
      await expect(app).toBeVisible()

      // Threads are tabs of the sheet.
      await page.getByTestId('sheet-strip-new-thread').click()
      await expect(page.getByTestId('sheet-strip').getByText('New thread')).toBeVisible()
      await expect(page.getByTestId('thread-panel')).toBeVisible()

      // Back puts the sheet away; the app stays.
      await page.goBack()
      await expect(sheet).toBeHidden()
      await expect(page).not.toHaveURL(/sheet=/)
      await expect(page).toHaveURL(/view=launcher/)
      await expect(app).toBeVisible()

      // A tap outside it too, without leaving an entry behind.
      await button.click()
      await expect(sheet).toBeVisible()
      await page.mouse.click(195, 60)
      await expect(sheet).toBeHidden()
      await expect(page).not.toHaveURL(/sheet=/)
      await expect(button).toBeVisible()
    })

    test('the sheet: the chat page with its tabs and no composer, telling the launcher what it shows', async ({ page }) => {
      await signIn(page)
      const strip = page.getByTestId('phone-strip')
      const composer = page.getByPlaceholder('How can I help you today?')
      const app = page.locator('iframe[title="App preview"]')
      const shown = () => page.evaluate(() => (window as { jarvisSheet?: { chat: string; tab: string; target: string } }).jarvisSheet)

      await page.goto(`c/${SECOND_APP}?view=sheet&tab=chat`)
      await expect(strip).toBeVisible()
      await expect(page).not.toHaveURL(/tab=/)
      await expect(page).toHaveURL(/view=sheet/)
      // No sidebar toggle: the strip starts with the chat's tab.
      await expect(strip.locator('button').first()).not.toHaveAttribute('class', /md:hidden/)
      await expect(composer).toHaveCount(0)
      await expect.poll(shown).toMatchObject({ chat: SECOND_APP, tab: 'chat', target: SECOND_APP })

      // The app is a tab like the others.
      await page.goto(`c/${SECOND_APP}?view=sheet&tab=app`)
      await expect(app).toBeVisible()
      await expect.poll(shown).toMatchObject({ tab: 'app', target: SECOND_APP })

      // ＋: a new thread, its composer hidden too.
      await page.getByTestId('phone-strip-new-thread').click()
      await expect(page.getByTestId('thread-panel')).toBeVisible()
      await expect(page.getByPlaceholder('Write in the side chat…')).toHaveCount(0)
      await expect.poll(shown).toMatchObject({ tab: 'thread:new', newThread: true })
    })
  })

  test('?view=sheet is the plain chat page outside the launcher', async ({ page }) => {
    await signIn(page)
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(`c/${SECOND_APP}?view=sheet&tab=chat`)
    const strip = page.getByTestId('phone-strip')
    await expect(strip).toBeVisible()
    // The sidebar toggle leads the strip, as on any phone.
    await expect(strip.locator('button').first()).toHaveAttribute('class', /md:hidden/)
    await strip.getByRole('tab', { name: /Second app/ }).click()
    await expect(page.getByPlaceholder('How can I help you today?')).toBeVisible()
    expect(await page.evaluate(() => 'jarvisSheet' in window)).toBe(false)
  })

  test('bug reports and health lines from the phone: the owner only, kept beside the APK', async ({ request }) => {
    const dir = join(dirname(process.env.E2E_CREDENTIALS!), 'launcher')
    const creds = JSON.parse(readFileSync(process.env.E2E_CREDENTIALS!, 'utf8'))
    const { token } = await (await request.post('api/auth/login', { data: creds })).json()
    const auth = { Authorization: `Bearer ${token}` }
    // A 1×1 PNG.
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='

    expect((await request.post('api/launcher/reports', { data: { comment: 'x' } })).status()).toBe(401)
    expect((await request.post('api/launcher/reports', { headers: auth, data: {} })).status()).toBe(400)
    expect((await request.post('api/launcher/reports', { headers: auth, data: { comment: 'x', image: 'bm90IGEgcG5n' } })).status()).toBe(400)

    const sent = await request.post('api/launcher/reports', { headers: auth, data: { comment: ' The dock moved ', image: png, meta: { versionCode: 7 } } })
    expect(sent.status()).toBe(200)
    const { id } = await sent.json()
    const report = JSON.parse(readFileSync(join(dir, 'reports', id, 'report.json'), 'utf8'))
    expect(report).toMatchObject({ id, status: 'new', comment: 'The dock moved', screenshot: 'screenshot.png', meta: { versionCode: 7 } })
    expect(readFileSync(join(dir, 'reports', id, 'screenshot.png'))).toEqual(Buffer.from(png, 'base64'))

    expect((await request.post('api/launcher/health', { data: { day: '2026-12-10' } })).status()).toBe(401)
    expect((await request.post('api/launcher/health', { headers: auth, data: { day: '2026-12-10', backgroundCpuSecPerHour: 1.2 } })).status()).toBe(200)
    const lines = readFileSync(join(dir, 'health.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
    expect(lines.at(-1)).toMatchObject({ day: '2026-12-10', backgroundCpuSecPerHour: 1.2 })
    expect(existsSync(join(dir, 'reports'))).toBe(readdirSync(join(dir, 'reports')).length > 0)
  })

  test('app launches from the phone: the owner sends a day, Jarvis reads it, the off switch wipes it', async ({ request }) => {
    const run = dirname(process.env.E2E_CREDENTIALS!)
    const creds = JSON.parse(readFileSync(process.env.E2E_CREDENTIALS!, 'utf8'))
    const { token } = await (await request.post('api/auth/login', { data: creds })).json()
    const auth = { Authorization: `Bearer ${token}` }
    const internal = { 'X-Internal-Secret': JSON.parse(readFileSync(join(run, 'secrets.json'), 'utf8')).internal as string }
    const day = new Date().toISOString().slice(0, 10)
    const launches = [
      { package: 'org.example.mail', label: 'Mail', at: `${day}T08:01:00+01:00` },
      { package: 'org.example.maps', label: 'Maps', at: `${day}T08:30:00+01:00` },
      { package: 'org.example.mail', label: 'Mail', at: `${day}T12:00:00+01:00` },
    ]

    expect((await request.post('api/launcher/launches', { data: { day, launches } })).status()).toBe(401)
    expect((await request.post('api/launcher/launches', { headers: auth, data: { day: 'yesterday', launches } })).status()).toBe(400)
    // Sent twice (a retry): kept once.
    for (let i = 0; i < 2; i++) expect((await request.post('api/launcher/launches', { headers: auth, data: { day, launches } })).status()).toBe(200)

    // Jarvis's agent reads it on the backend directly, like the other /internal routes.
    const api = process.env.E2E_API || 'http://127.0.0.1:3105'
    expect((await request.get(`${api}/internal/launches`)).status()).toBe(403)
    const read = await request.get(`${api}/internal/launches?from=${day}&to=${day}`, { headers: internal })
    expect(read.status()).toBe(200)
    const { days } = await read.json()
    expect(days).toHaveLength(1)
    expect(days[0]).toMatchObject({ day, total: 3, apps: [{ package: 'org.example.mail', label: 'Mail', count: 2 }, { package: 'org.example.maps', count: 1 }] })

    expect((await request.delete('api/launcher/launches', { headers: auth })).status()).toBe(200)
    expect((await (await request.get(`${api}/internal/launches`, { headers: internal })).json()).days).toEqual([])
  })
})
