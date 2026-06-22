import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, test } from 'vitest'

import { regenerateSkillRuntime } from './regenerate-runtime.ts'

function tempConfig(contents: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-regen-'))
  const configPath = path.join(dir, 'agentplan.jsonc')
  fs.writeFileSync(configPath, contents)
  return configPath
}

test('regenerates skills for a workspace and returns diagnostics', () => {
  const configPath = tempConfig(
    '{\n  "skills": {\n    "*": "enabled"\n  }\n}\n',
  )

  const result = regenerateSkillRuntime({ configPath })

  expect(Array.isArray(result.diagnostics)).toBe(true)
})

test('runs repeatedly without error', () => {
  const configPath = tempConfig('{\n  "skills": {}\n}\n')

  expect(() => {
    regenerateSkillRuntime({ configPath })
    regenerateSkillRuntime({ configPath })
  }).not.toThrow()
})

test('throws a clear error when the config is missing', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-regen-'))
  const configPath = path.join(dir, 'agentplan.jsonc')

  expect(() => regenerateSkillRuntime({ configPath })).toThrow(
    /Config not found/,
  )
})
