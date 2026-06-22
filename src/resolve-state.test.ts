import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, test } from 'vitest'

import { resolveState } from './resolve-state.ts'

function tempConfig(contents: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-state-'))
  const configPath = path.join(dir, 'agentplan.jsonc')
  fs.writeFileSync(configPath, contents)
  return configPath
}

test('degrades to empty sections when nothing is generated', () => {
  const configPath = tempConfig('{}')

  const state = resolveState({ configPath })

  expect(state.config.path).toBe(path.resolve(configPath))
  expect(state.config.skills).toEqual([])
  expect(state.config.targets).toEqual([])
  expect(state.config.skillsets).toEqual([])
  expect(state.plan.skills).toBeNull()
  expect(state.disk.mcp).toBeNull()
  expect(state.environment.agents).toEqual([])
})

test('derives skillsets from config preference keys', () => {
  const configPath = tempConfig(
    '{\n  "skills": {\n    "skillset:product-web": "enabled",\n    "skillset:mobile": "disabled"\n  }\n}\n',
  )

  const { skillsets } = resolveState({ configPath }).config

  expect(skillsets).toEqual([
    { name: 'mobile', state: 'disabled' },
    { name: 'product-web', state: 'enabled' },
  ])
})
