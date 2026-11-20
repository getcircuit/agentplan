import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, test } from 'vitest'

import { applyConfigEdit } from './config-pipeline.ts'

function tempConfig(contents: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-pipe-'))
  const configPath = path.join(dir, 'agentplan.jsonc')

  fs.writeFileSync(configPath, contents)

  return configPath
}

const config = '{\n  "skills": {\n    "*": "enabled"\n  }\n}\n'

test('a real run writes the config and regenerates', () => {
  const configPath = tempConfig(config)

  const result = applyConfigEdit({
    configPath,
    op: { kind: 'skill.set', key: 'frontend:demo', state: 'disabled' },
  })

  expect(result.ok).toBe(true)
  if (!result.ok || result.dryRun) return
  expect(result.changed).toBe(true)
  expect(result.runtimeStale).toBe(false)
  expect(fs.readFileSync(configPath, 'utf8')).toContain(
    '"frontend:demo": "disabled"',
  )
})

test('a dry run previews without writing', () => {
  const configPath = tempConfig(config)

  const result = applyConfigEdit({
    configPath,
    op: { kind: 'skill.set', key: 'frontend:demo', state: 'disabled' },
    dryRun: true,
  })

  expect(result.ok).toBe(true)
  if (!result.ok || !result.dryRun) return
  expect(result.preview).toContain('"frontend:demo": "disabled"')
  expect(fs.readFileSync(configPath, 'utf8')).not.toContain('frontend:demo')
})

test('an invalid op fails before any write', () => {
  const configPath = tempConfig(config)
  const before = fs.readFileSync(configPath, 'utf8')

  const result = applyConfigEdit({
    configPath,
    op: { kind: 'skill.set', key: 'has spaces', state: 'enabled' },
  })

  expect(result.ok).toBe(false)
  expect(fs.readFileSync(configPath, 'utf8')).toBe(before)
})

test('a skill op regenerates skills only, leaving AGENTS.md untouched', () => {
  const configPath = tempConfig(config)
  const agentsPath = path.join(path.dirname(configPath), 'AGENTS.md')

  const result = applyConfigEdit({
    configPath,
    op: { kind: 'skill.set', key: 'frontend:demo', state: 'disabled' },
  })

  expect(result.ok).toBe(true)
  // Scoped regen never produces the instruction surface for a skill toggle.
  expect(fs.existsSync(agentsPath)).toBe(false)
})

test('an edit is refused before writing when an extends base is missing', () => {
  const contents =
    '{\n  "extends": "./missing.json",\n  "skills": {\n    "*": "enabled"\n  }\n}\n'
  const configPath = tempConfig(contents)

  const result = applyConfigEdit({
    configPath,
    op: { kind: 'skill.set', key: 'frontend:demo', state: 'disabled' },
  })

  expect(result).toMatchObject({ ok: false, status: 400 })
  if (!result.ok) expect(result.error).toContain('./missing.json')
  expect(fs.readFileSync(configPath, 'utf8')).toBe(contents)
})

test('a missing config is reported, not thrown', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-pipe-'))
  const result = applyConfigEdit({
    configPath: path.join(dir, 'agentplan.jsonc'),
    op: { kind: 'skill.set', key: '*', state: 'disabled' },
  })

  expect(result).toMatchObject({ ok: false, status: 400 })
})

test('the result carries pre-edit conflict warnings for a skill.set op', () => {
  const configPath = tempConfig(config)

  const result = applyConfigEdit({
    configPath,
    op: { kind: 'skill.set', key: 'frontend:demo', state: 'disabled' },
  })

  expect(result.ok).toBe(true)
  if (!result.ok || result.dryRun) return
  // The pre-edit `*: enabled` rule is an opposite-state match for the new
  // disabled override, so the pipeline surfaces the overlap warning.
  expect(result.warnings[0]).toContain(
    'frontend:demo is also matched by existing *: enabled',
  )
})

test('a skillset.set op keys its conflict warning under skillset:', () => {
  // The broad `*: enabled` rule is an opposite-state match for the new disabled
  // skillset override, and the warning names the `skillset:`-prefixed key.
  const configPath = tempConfig(config)

  const result = applyConfigEdit({
    configPath,
    op: { kind: 'skillset.set', name: 'web', state: 'disabled' },
  })

  expect(result.ok).toBe(true)
  if (!result.ok || result.dryRun) return
  expect(result.warnings[0]).toContain('skillset:web is also matched')
})

test('a non-skill op produces no conflict warnings', () => {
  const configPath = tempConfig(config)

  const result = applyConfigEdit({
    configPath,
    op: { kind: 'target.set', agentId: 'opencode', state: 'enabled' },
  })

  expect(result.ok).toBe(true)
  if (!result.ok || result.dryRun) return
  expect(result.warnings).toEqual([])
})
