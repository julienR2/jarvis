import { test, expect } from '../helpers'

/**
 * An app's saved state: one JSON value per app, kept by the backend so it
 * follows the person across devices. Read and written with the same
 * credential that opens the app's files.
 */
const API = process.env.E2E_API || 'http://127.0.0.1:3105'
// Refused by the backend itself: the router answers whoever it cannot place.
const BACKEND = process.env.E2E_DEFAULT_BACKEND || API
const APP = '00000000-0000-4000-8000-000000000008'

async function session(): Promise<string> {
  const res = await fetch(`${API}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: process.env.E2E_EMAIL, password: process.env.E2E_PASSWORD }),
  })
  expect(res.ok).toBe(true)
  return (await res.json()).token as string
}

test.describe("an app's saved state", () => {
  test('is refused without a credential', async () => {
    expect((await fetch(`${BACKEND}/api/apps/${APP}/state`)).status).toBe(404)
    const put = await fetch(`${BACKEND}/api/apps/${APP}/state`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ state: { score: 1 } }),
    })
    expect(put.status).toBe(404)
  })

  test('starts empty, keeps what is saved, and refuses too much', async () => {
    const auth = { Authorization: `Bearer ${await session()}` }
    const url = `${API}/api/apps/e2e-state-${Date.now()}/state`

    expect(await (await fetch(url, { headers: auth })).json()).toEqual({ at: null, state: null })

    const put = await fetch(url, {
      method: 'PUT',
      headers: { ...auth, 'Content-Type': 'application/json' },
      body: JSON.stringify({ state: { lesson: 4, scores: [3, 5] } }),
    })
    expect(put.ok).toBe(true)

    const saved = await (await fetch(url, { headers: auth })).json()
    expect(saved.state).toEqual({ lesson: 4, scores: [3, 5] })
    expect(typeof saved.at).toBe('string')

    const big = await fetch(url, {
      method: 'PUT',
      headers: { ...auth, 'Content-Type': 'application/json' },
      body: JSON.stringify({ state: 'x'.repeat(600 * 1024) }),
    })
    expect(big.status).toBe(413)
    expect((await (await fetch(url, { headers: auth })).json()).state).toEqual({ lesson: 4, scores: [3, 5] })
  })
})
