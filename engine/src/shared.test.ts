// Unit tests for the credentials the CLI is given. Run: npm --prefix engine test
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.SECRETS_PATH = join(mkdtempSync(join(tmpdir(), 'jarvis-shared-')), 'credentials.json')
delete process.env.MODEL_GATEWAY_URL
const { credentialEnv, providerEnv } = await import('./shared.js')

const CREDENTIALS = ['ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN']

test('a key is tested in the environment its turns run in, with one credential', () => {
  for (const [kind, model, variable] of [
    ['openrouter', 'google/gemini-3.8-flash', 'ANTHROPIC_AUTH_TOKEN'],
    ['claude-subscription', 'claude-opus-5-6', 'CLAUDE_CODE_OAUTH_TOKEN'],
    ['claude-api-key', 'claude-opus-5-6', 'ANTHROPIC_API_KEY'],
  ] as const) {
    writeFileSync(process.env.SECRETS_PATH!, JSON.stringify({ connected: [kind], modelAccess: { [kind]: { key: 'fake' } } }))
    // The agent's own tools get the OpenRouter key too; a test has no tools.
    const { OPENROUTER_API_KEY, OPENROUTER_BASE_URL, ...turn } = providerEnv(model)
    const onTrial = credentialEnv(kind, 'fake')
    assert.deepEqual(onTrial, turn)
    assert.deepEqual(CREDENTIALS.filter((name) => onTrial[name]), [variable])
  }
})
