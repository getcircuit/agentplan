import { expect, test } from 'vitest'

import { scanManagedEntryForSecrets } from './owned-entry-secrets.ts'
import { OWNED_ENTRY_MCP_TARGET_BY_ID } from './owned-entry-targets.ts'

/** The production per-surface env-reference patterns the doctor gate uses. */
function envReference(surfaceId: string): RegExp {
  const surface = OWNED_ENTRY_MCP_TARGET_BY_ID.get(surfaceId)
  if (!surface?.secretReference) {
    throw new Error(`surface has no env reference pattern: ${surfaceId}`)
  }
  return surface.secretReference.pattern
}

const opencodeEnv = envReference('opencode')
const geminiEnv = envReference('gemini')

test('without a reference syntax even a reference-shaped credential is literal', () => {
  expect(
    scanManagedEntryForSecrets(
      { headers: { Authorization: 'Bearer ${TOKEN}' } },
      undefined,
    ),
  ).toEqual([{ valuePath: 'headers.Authorization', reason: 'key-name' }])
})

test('flags a literal under a credential-named key', () => {
  const findings = scanManagedEntryForSecrets(
    {
      type: 'remote',
      url: 'https://x',
      headers: { Authorization: 'Bearer abc123' },
    },
    opencodeEnv,
  )
  expect(findings).toEqual([
    { valuePath: 'headers.Authorization', reason: 'key-name' },
  ])
})

test('matches hyphenated and snake_case credential keys via normalization', () => {
  // `api-key` normalizes to `apikey`; `access_token` to `accesstoken` (matches
  // `token`); both are secret slots regardless of separator style.
  expect(
    scanManagedEntryForSecrets(
      { headers: { 'api-key': 'literal' } },
      opencodeEnv,
    ),
  ).toEqual([{ valuePath: 'headers.api-key', reason: 'key-name' }])
  expect(
    scanManagedEntryForSecrets({ env: { access_token: 'literal' } }, geminiEnv),
  ).toEqual([{ valuePath: 'env.access_token', reason: 'key-name' }])
})

test('flags a high-entropy literal even under an innocuous key', () => {
  const findings = scanManagedEntryForSecrets(
    { env: { CONFIG: 'sk-9f3aB7xQ2mZ8kL1pR4tV6wY0nD5uH' } },
    geminiEnv,
  )
  expect(findings).toEqual([
    { valuePath: 'env.CONFIG', reason: 'high-entropy' },
  ])
})

test('opencode: only {env:VAR} counts as indirection; $VAR is a literal there', () => {
  // The documented opencode reference form passes, even under a secret key.
  expect(
    scanManagedEntryForSecrets(
      { headers: { 'X-Api-Key': '{env:MY_KEY}' } },
      opencodeEnv,
    ),
  ).toEqual([])
  // Gemini's syntax is NOT substitution for opencode: it ships the literal
  // string "$TOKEN", so the gate must flag it.
  expect(
    scanManagedEntryForSecrets(
      { headers: { 'X-Api-Key': '$TOKEN' } },
      opencodeEnv,
    ),
  ).toEqual([{ valuePath: 'headers.X-Api-Key', reason: 'key-name' }])
})

test('gemini: only $VAR/${VAR} counts as indirection; {env:VAR} is a literal there', () => {
  expect(
    scanManagedEntryForSecrets({ env: { API_TOKEN: '$MY_TOKEN' } }, geminiEnv),
  ).toEqual([])
  expect(
    scanManagedEntryForSecrets(
      { env: { API_TOKEN: '${MY_TOKEN}' } },
      geminiEnv,
    ),
  ).toEqual([])
  // opencode's syntax carries no `$`, so Gemini ships it as a literal: flagged.
  expect(
    scanManagedEntryForSecrets(
      { env: { API_TOKEN: '{env:MY_TOKEN}' } },
      geminiEnv,
    ),
  ).toEqual([{ valuePath: 'env.API_TOKEN', reason: 'key-name' }])
})

test('does not flag ordinary short values or URLs under non-credential keys', () => {
  expect(
    scanManagedEntryForSecrets(
      {
        type: 'local',
        command: ['node', 'server.js'],
        url: 'https://example.com/some/reasonably/long/path',
      },
      opencodeEnv,
    ),
  ).toEqual([])
})

test('does not entropy-flag long filesystem paths or command args (path/command shape, not a token)', () => {
  // These are the two common long non-secret MCP values a naive entropy check
  // would false-positive on; the opaque-token shape gate rules them out.
  expect(
    scanManagedEntryForSecrets(
      {
        type: 'local',
        command: ['node', '/Users/me/projects/some-mcp-server/dist/index.js'],
      },
      opencodeEnv,
    ),
  ).toEqual([])
  expect(
    scanManagedEntryForSecrets(
      { env: { HOME_DIR: '/Users/someone/workspace' } },
      geminiEnv,
    ),
  ).toEqual([])
})

test('walks arrays and nested objects to any depth', () => {
  const findings = scanManagedEntryForSecrets(
    { oauth: { nested: [{ clientSecret: 'literal-secret-value' }] } },
    opencodeEnv,
  )
  expect(findings).toEqual([
    { valuePath: 'oauth.nested[0].clientSecret', reason: 'key-name' },
  ])
})

test('a literal mixed with a reference still flags, for every surface syntax', () => {
  // The false-accept this guards against: a reference ANYWHERE in the value
  // must not exempt a literal credential sitting beside it — the literal ships
  // verbatim. One mixed Authorization header per surface, each written in that
  // surface's OWN reference syntax.
  const mixedBySurface: Array<[string, string]> = [
    ['claude-code', 'Bearer sk-verysecretliteral123 ${LINEAR_TOKEN}'],
    ['cursor', 'Bearer sk-verysecretliteral123 ${env:LINEAR_TOKEN}'],
    ['copilot', 'Bearer sk-verysecretliteral123 ${input:linear-token}'],
    ['gemini', 'Bearer sk-verysecretliteral123 $LINEAR_TOKEN'],
    ['opencode', 'Bearer sk-verysecretliteral123 {env:LINEAR_TOKEN}'],
    ['junie', 'Bearer sk-verysecretliteral123 ${env:LINEAR_TOKEN}'],
  ]

  for (const [surfaceId, mixed] of mixedBySurface) {
    const findings = scanManagedEntryForSecrets(
      { headers: { Authorization: mixed } },
      envReference(surfaceId),
    )
    expect(findings, `${surfaceId} mixed value must flag`).toEqual([
      { valuePath: 'headers.Authorization', reason: 'key-name' },
    ])
  }
})

test('a mixed high-entropy literal beside a reference flags even under a non-credential key', () => {
  const findings = scanManagedEntryForSecrets(
    { env: { CONFIG: 'sk-9f3aB7xQ2mZ8kL1pR4tV6wY0nD5uH ${env:EXTRA}' } },
    envReference('cursor'),
  )
  expect(findings).toEqual([
    { valuePath: 'env.CONFIG', reason: 'high-entropy' },
  ])
})

test('pure references, including scheme glue and punctuation joins, pass under credential keys', () => {
  // "Bearer ${TOKEN}" is THE documented header shape: reference + scheme word.
  expect(
    scanManagedEntryForSecrets(
      { headers: { Authorization: 'Bearer ${LINEAR_TOKEN}' } },
      envReference('claude-code'),
    ),
  ).toEqual([])
  // Multiple references joined by punctuation only: nothing literal remains.
  expect(
    scanManagedEntryForSecrets(
      { env: { API_TOKEN: '${env:USER}:${env:PASS}' } },
      envReference('cursor'),
    ),
  ).toEqual([])
  // Basic scheme word with a trailing comma still reads as glue.
  expect(
    scanManagedEntryForSecrets(
      { headers: { Authorization: 'Basic, ${input:cred}' } },
      envReference('copilot'),
    ),
  ).toEqual([])
})

test('a foreign-syntax reference beside a real one is a literal and flags', () => {
  // For Cursor, `{env:X}` is opencode syntax — a literal string. Sitting next
  // to a real Cursor reference must not save it: it ships verbatim. It is not
  // a scheme word and not punctuation, so the residual flags under the
  // credential-named key.
  expect(
    scanManagedEntryForSecrets(
      { headers: { 'X-Api-Key': '{env:REAL_KEY} ${env:OTHER}' } },
      envReference('cursor'),
    ),
  ).toEqual([{ valuePath: 'headers.X-Api-Key', reason: 'key-name' }])
})

test("junie's bare $VAR form requires an identifier: $5 and US$100 are not references", () => {
  const junieEnv = envReference('junie')
  // Money-looking values carry no reference, so they are judged whole. Under a
  // credential-named key any literal flags; these must NOT slip through as
  // "references".
  expect(
    scanManagedEntryForSecrets({ env: { PRICE_TOKEN: '$5' } }, junieEnv),
  ).toEqual([{ valuePath: 'env.PRICE_TOKEN', reason: 'key-name' }])
  expect(
    scanManagedEntryForSecrets({ env: { COST_SECRET: 'US$100' } }, junieEnv),
  ).toEqual([{ valuePath: 'env.COST_SECRET', reason: 'key-name' }])
  // A real bare-identifier reference still passes.
  expect(
    scanManagedEntryForSecrets(
      { env: { API_TOKEN: '$BRAVE_API_KEY' } },
      junieEnv,
    ),
  ).toEqual([])
})
