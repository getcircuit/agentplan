import fs from 'node:fs'
import path from 'node:path'
import { vol } from 'memfs'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import { repairSkill } from './repair-skill.ts'
import { generateSkills } from './generate-skills.ts'
import {
  createSkillWorkspace,
  executePlans,
  writeSkill,
} from '#test/utils/skill-fixtures.ts'

vi.mock('node:fs', async () => {
  const { fs: memfs } = await import('memfs')

  return { default: memfs, ...memfs }
})

beforeEach(() => vol.reset())
afterEach(() => vi.restoreAllMocks())

test.for([false, true])(
  'repair keeps original files when generation fails after backup (occupied runtime: %s)',
  (occupied) => {
    const { options, repoRoot } = createSkillWorkspace({
      policy: {
        sources: { global: ['skills'], scoped: [] },
        skills: { '*': 'enabled' },
      },
    })

    const configPath = path.join(repoRoot, 'agentplan.jsonc')

    fs.writeFileSync(
      configPath,
      JSON.stringify({ extends: './agentplan.default.json' }),
    )
    writeSkill({ name: 'demo', relativePath: 'skills/demo', root: repoRoot })
    executePlans(generateSkills(options))
    fs.writeFileSync(
      path.join(repoRoot, 'agentplan.lock.json'),
      JSON.stringify({
        schemaVersion: 2,
        instructions: { sources: [] },
        artifacts: [],
      }),
    )
    const runtime = path.join(repoRoot, '.agents/skills/demo')

    fs.writeFileSync(path.join(runtime, 'local.txt'), 'keep my local file')

    const rename = fs.renameSync.bind(fs)
    let backup = ''

    vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      rename(from, to)
      if (String(from) !== runtime) return
      backup = String(to)
      // A source change between validation and regeneration must not lose the backup.
      fs.symlinkSync('/outside', path.join(repoRoot, 'skills/demo/unsupported'))
      if (occupied) {
        fs.mkdirSync(runtime)
        fs.writeFileSync(
          path.join(runtime, 'other-writer.txt'),
          'keep the other writer',
        )
      }
    })

    expect(() => repairSkill({ configPath, name: 'demo' })).toThrow(
      occupied
        ? /original runtime is safe at/
        : /original runtime was restored/,
    )
    const original = occupied ? backup : runtime

    expect(fs.readFileSync(path.join(original, 'local.txt'), 'utf8')).toBe(
      'keep my local file',
    )
    expect(fs.readFileSync(path.join(original, 'SKILL.md'), 'utf8')).toContain(
      'Test skill body.',
    )
    if (occupied) {
      expect(
        fs.readFileSync(path.join(runtime, 'other-writer.txt'), 'utf8'),
      ).toBe('keep the other writer')
    } else {
      expect(fs.existsSync(path.dirname(backup))).toBe(false)
    }
  },
)
