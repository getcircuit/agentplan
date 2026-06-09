import fs from 'node:fs'
import path from 'node:path'
import { vol } from 'memfs'
import { beforeEach, expect, test, vi } from 'vitest'

vi.mock('node:fs', async () => {
  const { fs: memfs } = await import('memfs')
  return {
    default: memfs,
    ...memfs,
  }
})

import { setSkillPreference } from './set-skill-preference.ts'

const repoRoot = '/workspace'
const configPath = path.join(repoRoot, 'agentplan.jsonc')

beforeEach(() => {
  vol.reset()
  fs.mkdirSync(repoRoot, { recursive: true })
})

function writeUserConfig(text: string): void {
  fs.writeFileSync(configPath, text)
}

function readUserConfig(): string {
  return fs.readFileSync(configPath, 'utf8')
}

test('sets an existing skill preference', () => {
  writeUserConfig(`{
  "skills": {
    "frontend:*": "enabled"
  }
}
`)

  const result = setSkillPreference({
    configText: readUserConfig(),
    key: 'frontend:*',
    state: 'disabled',
  })

  expect(result).toEqual({
    ok: true,
    updatedText: expect.stringContaining('"frontend:*": "disabled"'),
    conflictWarnings: [],
  })
})

test('inserts a missing skill preference while preserving comments', () => {
  writeUserConfig(`{
  "skills": {
    // keep me
  }
}
`)

  const result = setSkillPreference({
    configText: readUserConfig(),
    key: 'skillset:product-web',
    state: 'enabled',
  })

  expect(result.ok).toBe(true)
  if (!result.ok) {
    throw new Error('Expected success result')
  }

  expect(result.updatedText).toContain('// keep me')
  expect(result.updatedText).toContain('"skillset:product-web": "enabled"')
  expect(result.conflictWarnings).toEqual([])
})

test('rejects invalid preference keys', () => {
  writeUserConfig('{ "skills": {} }\n')

  expect(
    setSkillPreference({
      configText: readUserConfig(),
      key: 'bad key',
      state: 'enabled',
    }),
  ).toEqual({ ok: false, error: 'Invalid skill preference key: bad key' })
})

test('returns warnings when broader opposite-state preferences still match the key', () => {
  writeUserConfig(`{
  "skills": {
    "frontend:*": "disabled"
  }
}
`)

  const result = setSkillPreference({
    configText: readUserConfig(),
    key: 'frontend:pr',
    state: 'enabled',
  })

  expect(result.ok).toBe(true)
  if (!result.ok) {
    throw new Error('Expected success result')
  }

  expect(result.conflictWarnings[0]).toContain(
    'frontend:*: disabled (less specific; frontend:pr wins)',
  )
  expect(result.conflictWarnings[1]).toContain(
    'when specificity ties, the last matching entry wins',
  )
})

test('returns warnings when an existing more specific preference still wins', () => {
  writeUserConfig(`{
  "skills": {
    "frontend:pr": "disabled"
  }
}
`)

  const result = setSkillPreference({
    configText: readUserConfig(),
    key: 'frontend:*',
    state: 'enabled',
  })

  expect(result.ok).toBe(true)
  if (!result.ok) {
    throw new Error('Expected success result')
  }

  expect(result.conflictWarnings[0]).toContain(
    'frontend:pr: disabled (more specific; it still wins)',
  )
})

test('returns an error when the skills object is missing', () => {
  writeUserConfig('{ "sources": {} }\n')

  expect(
    setSkillPreference({
      configText: readUserConfig(),
      key: 'frontend:*',
      state: 'enabled',
    }),
  ).toEqual({
    ok: false,
    error: 'Could not find "skills" object in workspace skill config.',
  })
})
