import { mkdirSync, rmSync, writeFileSync } from 'fs'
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
    rmSync(dir, { recursive: true, force: true })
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
      rmSync(dir, { recursive: true, force: true })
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
})
