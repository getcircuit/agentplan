/* eslint-disable no-control-regex -- These tests verify terminal ANSI escape sequences. */
import childProcess from 'node:child_process'
import crypto from 'node:crypto'
import realFs from 'node:fs'
import os from 'node:os'
import realPath from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, expect, test, vi } from 'vitest'

import { listSkills } from './list-skills.ts'

// Resolve the CLI entry relative to this test file so the path survives a repo
// move and does not assume any nesting depth.
const cliPath = fileURLToPath(new URL('../../cli.ts', import.meta.url))
const tempRoots: string[] = []

afterEach(() => {
  for (const tempRoot of tempRoots.splice(0)) {
    realFs.rmSync(tempRoot, { force: true, recursive: true })
  }
})

/**
 * Builds a workspace whose config declares real skill sources so `list`
 * recomputes the same inventory it used to read from a hand-built `lock.skills`
 * snapshot: `project-coding` (global/linked, enabled) and
 * `frontend-vercel-react-best-practices` (scoped/proxied, disabled). The lock is
 * still written — `generate` writes it and `list` uses its mtime for staleness —
 * but nothing here reads `lock.skills`.
 */
function makeTempWorkspace(): string {
  const workspaceRoot = realFs.mkdtempSync(
    realPath.join(os.tmpdir(), 'project-skills-'),
  )

  tempRoots.push(workspaceRoot)

  const configPath = realPath.join(workspaceRoot, 'agentplan.jsonc')
  const lockPath = realPath.join(workspaceRoot, 'agentplan.lock.json')

  realFs.writeFileSync(
    configPath,
    `${JSON.stringify(
      {
        sources: {
          skills: {
            global: ['shared/skills'],
            scoped: ['frontend/.agents/skills'],
          },
        },
        skills: {
          '*': 'enabled',
          'frontend-vercel-react-best-practices': 'disabled',
        },
      },
      null,
      2,
    )}\n`,
  )
  // The lock is still generated state; its only role for `list` now is the
  // staleness mtime baseline. Its `skills` array is deliberately absent so the
  // test proves list recomputes rather than reading a snapshot.
  realFs.writeFileSync(
    lockPath,
    `${JSON.stringify(
      { schemaVersion: 2, instructions: { sources: [] }, artifacts: [] },
      null,
      2,
    )}\n`,
  )
  writeStandaloneSourceSkill(
    workspaceRoot,
    'shared/skills/project-coding',
    skillPackageFile('project-coding'),
  )
  writeStandaloneSourceSkill(
    workspaceRoot,
    'frontend/.agents/skills/vercel-react-best-practices',
    skillPackageFile('vercel-react-best-practices'),
  )
  writeManagedStandaloneRuntimeSkill(
    workspaceRoot,
    'project-coding',
    'shared/skills/project-coding',
  )
  // The lock records the copied package, as generate does.
  realFs.writeFileSync(
    lockPath,
    `${JSON.stringify(
      {
        schemaVersion: 2,
        instructions: { sources: [] },
        artifacts: [
          {
            id: 'skill:project-coding',
            path: '.agents/skills/project-coding',
            kind: 'package',
            packageSha256: packageSha256(
              realPath.join(workspaceRoot, 'shared/skills/project-coding'),
            ),
          },
        ],
      },
      null,
      2,
    )}\n`,
  )
  const syncedTime = new Date('2026-01-01T00:00:00Z')

  realFs.utimesSync(configPath, syncedTime, syncedTime)
  realFs.utimesSync(lockPath, syncedTime, syncedTime)

  return workspaceRoot
}

/** A minimal valid SKILL.md package body for the given source skill name. */
function skillPackageFile(name: string): string {
  return `---\nname: ${name}\ndescription: ${name} skill package.\n---\n\n# ${name}\n\nBody instructions.\n`
}

function packageSha256(packageDir: string): string {
  const hash = crypto.createHash('sha256')
  const skillFile = realPath.join(packageDir, 'SKILL.md')

  hash.update('SKILL.md')
  hash.update('\0')
  hash.update(realFs.readFileSync(skillFile))
  hash.update('\0')

  return hash.digest('hex')
}

function writeStandaloneSourceSkill(
  workspaceRoot: string,
  relativeSourcePath: string,
  skillFile: string,
): void {
  const sourceDir = realPath.join(workspaceRoot, relativeSourcePath)

  realFs.mkdirSync(sourceDir, { recursive: true })
  realFs.writeFileSync(realPath.join(sourceDir, 'SKILL.md'), skillFile)
}

function writeManagedStandaloneRuntimeSkill(
  workspaceRoot: string,
  name: string,
  relativeSourcePath: string,
): void {
  const sourceDir = realPath.join(workspaceRoot, relativeSourcePath)
  const skillDir = realPath.join(workspaceRoot, '.agents/skills', name)

  realFs.mkdirSync(skillDir, { recursive: true })
  realFs.copyFileSync(
    realPath.join(sourceDir, 'SKILL.md'),
    realPath.join(skillDir, 'SKILL.md'),
  )
  realFs.writeFileSync(
    realPath.join(skillDir, '.agentplan-owned'),
    `${JSON.stringify(
      {
        schemaVersion: 1,
        packageSha256: packageSha256(sourceDir),
      },
      null,
      2,
    )}\n`,
  )
}

function writeManagedRuntimeSkill(
  workspaceRoot: string,
  name: string,
  skillFile: string,
): void {
  const skillDir = realPath.join(workspaceRoot, '.agents/skills', name)

  realFs.mkdirSync(skillDir, { recursive: true })
  realFs.writeFileSync(realPath.join(skillDir, 'SKILL.md'), skillFile)
  realFs.writeFileSync(
    realPath.join(skillDir, '.agentplan-owned'),
    `${JSON.stringify(
      {
        schemaVersion: 1,
        packageSha256: packageSha256(skillDir),
      },
      null,
      2,
    )}\n`,
  )
}

function runListSkills(workspaceRoot: string, args: string[] = []) {
  const { NO_COLOR: _, ...env } = process.env

  // These tests assert the colored output format, but stdout is piped (not a
  // TTY) under spawnSync, so color is auto-suppressed. FORCE_COLOR opts the
  // child back into ANSI so the color assertions stay meaningful.
  env.FORCE_COLOR = '1'

  // process.execPath is the absolute path to the Node binary already running
  // vitest. Spawning it directly bypasses the `node` PATH lookup (a Volta
  // shim on this machine) that re-resolves a binary per invocation and races
  // when many subprocess tests run concurrently.
  return childProcess.spawnSync(
    process.execPath,
    [cliPath, 'skills', 'list', ...args],
    { cwd: workspaceRoot, encoding: 'utf8', env },
  )
}

function runTextListSkills(workspaceRoot: string, args: string[] = []) {
  return runListSkills(workspaceRoot, ['--text', ...args])
}

function makeDisabledSkillSynced(workspaceRoot: string): void {
  realFs.mkdirSync(realPath.join(workspaceRoot, '.agents/skills'), {
    recursive: true,
  })
}

test('skills command renders colored status and scope columns', () => {
  const workspaceRoot = makeTempWorkspace()

  const result = runTextListSkills(workspaceRoot)

  expect(result.status).toBe(0)
  expect(result.stderr).toBe('')
  expect(result.stdout).toContain('SCOPE')
  expect(result.stdout).toMatch(
    /\u001B\[2mfrontend-\u001B\[22mvercel-react-best-practices\s+\u001B\[31mdisabled\u001B\[39m\s+\u001B\[33mscoped\s+\u001B\[39m/,
  )
  expect(result.stdout).toMatch(
    /project-coding\s+\u001B\[32menabled\s+\u001B\[39m\s+\u001B\[34mglobal\s*\u001B\[39m/,
  )
  expect(result.stdout).toMatch(/\u001B\[36m\*\u001B\[39m/)
  expect(result.stdout).toMatch(
    /\u001B\[36mfrontend-vercel-react-best-practices\u001B\[39m/,
  )
  expect(result.stdout).toMatch(/Skills status: \u001B\[32msynced\u001B\[39m/)
})

test('skills command colors the recomputed matched-by selector', () => {
  const workspaceRoot = makeTempWorkspace()

  // `project-coding` matches the `*` preference, so recompute yields
  // `matchedBy: *`; the list surface colors the `*` selector cyan.
  const result = runTextListSkills(workspaceRoot)

  expect(result.status).toBe(0)
  expect(result.stdout).toMatch(/\u001B\[36m\*\u001B\[39m/)
})

test('skills command filters by enabled state', () => {
  const workspaceRoot = makeTempWorkspace()

  const result = runTextListSkills(workspaceRoot, ['--disabled'])

  expect(result.status).toBe(0)
  expect(result.stdout).toContain('vercel-react-best-practices')
  expect(result.stdout).not.toContain('project-coding')
})

test('module-level filter "enabled" returns only enabled skills', () => {
  const workspaceRoot = makeTempWorkspace()
  const configPath = realPath.join(workspaceRoot, 'agentplan.jsonc')

  const result = listSkills({ configPath, filter: 'enabled' })

  expect(result).not.toBeNull()
  expect(result!.skills.every((skill) => skill.enabled)).toBe(true)
  expect(result!.skills.some((skill) => skill.name === 'project-coding')).toBe(
    true,
  )
})

test('module-level filter "disabled" returns only disabled skills', () => {
  const workspaceRoot = makeTempWorkspace()
  const configPath = realPath.join(workspaceRoot, 'agentplan.jsonc')

  const result = listSkills({ configPath, filter: 'disabled' })

  expect(result).not.toBeNull()
  expect(result!.skills.every((skill) => !skill.enabled)).toBe(true)
  expect(
    result!.skills.some(
      (skill) => skill.name === 'frontend-vercel-react-best-practices',
    ),
  ).toBe(true)
})

test('recomputes the full inventory from sources with no lock.skills present', () => {
  const workspaceRoot = makeTempWorkspace()
  const configPath = realPath.join(workspaceRoot, 'agentplan.jsonc')
  const lockPath = realPath.join(workspaceRoot, 'agentplan.lock.json')

  // The lock deliberately carries no `skills` array; recompute must still report
  // the correct counts and per-skill fields purely from config + sources.
  const lock = JSON.parse(realFs.readFileSync(lockPath, 'utf8'))

  expect(lock.skills).toBeUndefined()

  const result = listSkills({ configPath })

  expect(result).not.toBeNull()
  expect(result).toMatchObject({ total: 2, enabled: 1, disabled: 1 })

  const byName = new Map(result!.skills.map((skill) => [skill.name, skill]))

  expect(byName.get('project-coding')).toMatchObject({
    name: 'project-coding',
    sourcePath: 'shared/skills/project-coding',
    materialization: 'copied',
    enabled: true,
    matchedBy: '*',
  })
  expect(byName.get('frontend-vercel-react-best-practices')).toMatchObject({
    name: 'frontend-vercel-react-best-practices',
    sourcePath: 'frontend/.agents/skills/vercel-react-best-practices',
    scope: 'frontend',
    materialization: 'proxied',
    enabled: false,
    matchedBy: 'frontend-vercel-react-best-practices',
  })
})

test('reports a disabled-but-materialized skill exactly once', () => {
  // A skill generated then DISABLED without regenerating still has its managed
  // runtime entry AND its `skill:` ledger artifact. The per-skill loop reports
  // the specific `disabled skill still has managed runtime entry`; the
  // ledger-drift block would also read it as stale (it is not among the enabled
  // expected names). Exactly one problem must be emitted for the path.
  const workspaceRoot = makeTempWorkspace()
  const configPath = realPath.join(workspaceRoot, 'agentplan.jsonc')
  const lockPath = realPath.join(workspaceRoot, 'agentplan.lock.json')
  const runtimeName = 'frontend-vercel-react-best-practices'
  const runtimeSkillPath = `.agents/skills/${runtimeName}/SKILL.md`

  // Materialize the disabled proxied skill: a managed runtime package (the
  // `.agentplan-owned` marker makes the per-skill disabled branch fire).
  const body = '# generated proxy body\n'

  writeManagedRuntimeSkill(workspaceRoot, runtimeName, body)

  // Record its `skill:` ledger artifact so the ledger-drift block sees an intact
  // proof it would otherwise re-report as stale.
  const contentHash = crypto.createHash('sha256').update(body).digest('hex')

  realFs.writeFileSync(
    lockPath,
    `${JSON.stringify(
      {
        schemaVersion: 2,
        instructions: { sources: [] },
        artifacts: [
          {
            id: `skill:${runtimeName}`,
            path: runtimeSkillPath,
            kind: 'file',
            contentHash,
          },
        ],
      },
      null,
      2,
    )}\n`,
  )

  const result = listSkills({ configPath })

  expect(result).not.toBeNull()

  const runtimeProblems = result!.problems.filter((problem) =>
    problem.message.includes(runtimeName),
  )

  expect(runtimeProblems).toHaveLength(1)
  expect(runtimeProblems[0]!.message).toBe(
    `disabled skill still has managed runtime entry: .agents/skills/${runtimeName}`,
  )
})

test('degrades to an explicit empty inventory when sources are absent', () => {
  const workspaceRoot = realFs.mkdtempSync(
    realPath.join(os.tmpdir(), 'project-skills-empty-'),
  )

  tempRoots.push(workspaceRoot)
  const configPath = realPath.join(workspaceRoot, 'agentplan.jsonc')

  // A present config with no declared skill sources and nothing on disk: this is
  // the fresh-clone case. It must degrade to a clear empty result, not crash and
  // not return null (which is reserved for a missing config).
  realFs.writeFileSync(configPath, '{ "skills": {} }\n')

  const result = listSkills({ configPath })

  expect(result).not.toBeNull()
  expect(result).toMatchObject({
    total: 0,
    enabled: 0,
    disabled: 0,
    skills: [],
    problems: [],
    status: 'synced',
  })
})

test('degrades to null on a shape-invalid config instead of throwing', () => {
  const workspaceRoot = realFs.mkdtempSync(
    realPath.join(os.tmpdir(), 'project-skills-badshape-'),
  )

  tempRoots.push(workspaceRoot)
  const configPath = realPath.join(workspaceRoot, 'agentplan.jsonc')

  // `sources` must be an object; a string is a SHAPE error that
  // parseUserConfig rejects, making buildSurfaceInputs throw a
  // UserFacingError. `list` must not crash on user input: it degrades
  // like the no-config path (null). The shape error itself is surfaced by
  // doctor, so list need not re-report it.
  realFs.writeFileSync(configPath, '{ "sources": "not-an-object" }\n')

  expect(() => listSkills({ configPath })).not.toThrow()
  expect(listSkills({ configPath })).toBeNull()
})

test('degrades on an unresolvable file: pin instead of throwing', () => {
  const workspaceRoot = realFs.mkdtempSync(
    realPath.join(os.tmpdir(), 'project-skills-badpin-'),
  )

  tempRoots.push(workspaceRoot)
  const configPath = realPath.join(workspaceRoot, 'agentplan.jsonc')

  // A valid-SHAPE config whose `file:` pin points nowhere. Resolution throws a
  // UserFacingError deep in validatePathPreferences. list must degrade like the
  // no-config / shape-invalid path (null) instead of crashing.
  realFs.writeFileSync(
    configPath,
    `${JSON.stringify(
      { skills: { ghost: 'file:does/not/exist' } },
      null,
      2,
    )}\n`,
  )

  expect(() => listSkills({ configPath })).not.toThrow()
  expect(listSkills({ configPath })).toBeNull()
})

test('returns null only when the config file itself is absent', () => {
  const workspaceRoot = realFs.mkdtempSync(
    realPath.join(os.tmpdir(), 'project-skills-noconfig-'),
  )

  tempRoots.push(workspaceRoot)
  const configPath = realPath.join(workspaceRoot, 'agentplan.jsonc')

  expect(listSkills({ configPath })).toBeNull()
})

test('list performs no filesystem writes or runtime materialization', () => {
  const workspaceRoot = makeTempWorkspace()
  const configPath = realPath.join(workspaceRoot, 'agentplan.jsonc')

  const snapshot = (): Record<string, number> => {
    const entries: Record<string, number> = {}
    const walk = (dir: string, prefix: string): void => {
      for (const entry of realFs.readdirSync(dir, { withFileTypes: true })) {
        const abs = realPath.join(dir, entry.name)
        const rel = prefix ? `${prefix}/${entry.name}` : entry.name

        if (entry.isDirectory()) {
          entries[`${rel}/`] = 0
          walk(abs, rel)
        } else {
          entries[rel] = realFs.lstatSync(abs).mtimeMs
        }
      }
    }

    walk(workspaceRoot, '')

    return entries
  }

  const before = snapshot()

  listSkills({ configPath })
  listSkills({ configPath, filter: 'enabled' })

  expect(snapshot()).toEqual(before)
})

test('skills command can render JSON for scripts', () => {
  const workspaceRoot = makeTempWorkspace()

  realFs.mkdirSync(realPath.join(workspaceRoot, '.agents/skills/blanc'), {
    recursive: true,
  })
  realFs.writeFileSync(
    realPath.join(workspaceRoot, '.agents/skills/blanc/SKILL.md'),
    '# blanc\n',
  )

  const result = runListSkills(workspaceRoot, ['--json'])

  expect(result.status).toBe(0)
  expect(result.stderr).toBe('')
  const parsed = JSON.parse(result.stdout)

  expect(parsed).toMatchObject({
    disabled: 1,
    enabled: 1,
    problems: [],
    status: 'synced',
    total: 2,
    unmanagedRuntimeSkills: ['blanc'],
  })
  expect(parsed.skills.map((skill: { name: string }) => skill.name)).toEqual([
    'frontend-vercel-react-best-practices',
    'project-coding',
  ])
})

test('skills command lists unmanaged runtime skills separately in text output', () => {
  const workspaceRoot = makeTempWorkspace()

  realFs.mkdirSync(realPath.join(workspaceRoot, '.agents/skills/blanc'), {
    recursive: true,
  })
  realFs.writeFileSync(
    realPath.join(workspaceRoot, '.agents/skills/blanc/SKILL.md'),
    '# blanc\n',
  )

  const result = runTextListSkills(workspaceRoot)

  expect(result.status).toBe(0)
  expect(result.stdout).toMatch(/Skills status: \u001B\[32msynced\u001B\[39m/)
  expect(result.stdout).toMatch(/\u001B\[1mLocal unmanaged skills:\u001B\[22m/)
  expect(result.stdout).toMatch(/blanc\s+\.agents\/skills\/blanc/)
})

test('lists a user symlink to a skill source as unmanaged, not as an orphaned managed skill', () => {
  const workspaceRoot = makeTempWorkspace()
  const configPath = realPath.join(workspaceRoot, 'agentplan.jsonc')

  realFs.mkdirSync(realPath.join(workspaceRoot, '.agents/skills'), {
    recursive: true,
  })
  realFs.symlinkSync(
    realPath.join(workspaceRoot, 'shared/skills/project-coding'),
    realPath.join(workspaceRoot, '.agents/skills/my-coding'),
  )

  const result = listSkills({ configPath })

  expect(result).not.toBeNull()
  expect(
    result!.problems.filter((problem) => problem.message.includes('my-coding')),
  ).toEqual([])
  expect(result!.unmanagedRuntimeSkills).toContain('my-coding')
})

test('skills command defaults to JSON when stdout is not a TTY', () => {
  const workspaceRoot = makeTempWorkspace()

  const result = runListSkills(workspaceRoot)

  expect(result.status).toBe(0)
  expect(JSON.parse(result.stdout)).toMatchObject({
    status: 'synced',
    total: 2,
  })
})

test('skills command reports out of sync runtime state with next step', () => {
  const workspaceRoot = makeTempWorkspace()

  realFs.rmSync(realPath.join(workspaceRoot, '.agents/skills/project-coding'), {
    recursive: true,
  })
  makeDisabledSkillSynced(workspaceRoot)

  const result = runTextListSkills(workspaceRoot)

  expect(result.status).toBe(0)
  expect(result.stdout).toMatch(
    /Skills status: \u001B\[33mout of sync\u001B\[39m/,
  )
  expect(result.stdout).toMatch(
    /Reason: missing or stale runtime skill: \.agents\/skills\/project-coding/,
  )
  expect(result.stdout).toMatch(
    /\u001B\[1mNEXT: agentplan skills generate\u001B\[22m/,
  )
})

test('skills command reports stale runtime links derived from lock surfaces', () => {
  const workspaceRoot = makeTempWorkspace()

  writeManagedRuntimeSkill(workspaceRoot, 'project-stale', '# stale\n')

  const result = runTextListSkills(workspaceRoot)

  expect(result.status).toBe(0)
  expect(result.stdout).toMatch(
    /Skills status: \u001B\[33mout of sync\u001B\[39m/,
  )
  expect(result.stdout).toMatch(
    /Reason: orphaned managed runtime skill: \.agents\/skills\/project-stale/,
  )
})

test('skills command reports out of sync when user config is newer than the lockfile', () => {
  const workspaceRoot = makeTempWorkspace()
  const lockFile = realPath.join(workspaceRoot, 'agentplan.lock.json')
  const oldLockTime = new Date('2024-01-01T00:00:00Z')

  realFs.utimesSync(lockFile, oldLockTime, oldLockTime)
  // Rewrite the config (bumping its mtime past the old lock) while keeping the
  // real sources so recompute still resolves the inventory; the edit is what
  // makes the config newer than the lock.
  realFs.writeFileSync(
    realPath.join(workspaceRoot, 'agentplan.jsonc'),
    `${JSON.stringify(
      {
        sources: {
          skills: {
            global: ['shared/skills'],
            scoped: ['frontend/.agents/skills'],
          },
        },
        skills: { 'project-coding': 'disabled' },
      },
      null,
      2,
    )}\n`,
  )

  const result = runTextListSkills(workspaceRoot)

  expect(result.status).toBe(0)
  expect(result.stdout).toMatch(
    /Skills status: \u001B\[33mout of sync\u001B\[39m/,
  )
  expect(result.stdout).toMatch(
    /Reason: agentplan\.jsonc changed after agentplan\.lock\.json/,
  )
  expect(result.stdout).toMatch(
    /\u001B\[1mNEXT: agentplan skills generate\u001B\[22m/,
  )
})

test('skills command reports out of sync when extended base config is newer than the lockfile', () => {
  const workspaceRoot = makeTempWorkspace()
  const lockFile = realPath.join(workspaceRoot, 'agentplan.lock.json')
  const baseConfigPath = realPath.join(
    workspaceRoot,
    './agentplan.default.json',
  )

  const oldLockTime = new Date('2024-01-01T00:00:00Z')

  realFs.mkdirSync(realPath.dirname(baseConfigPath), { recursive: true })
  // Keep the real sources so recompute still resolves the same inventory; add an
  // extends base so the staleness check has a second dependency (the base) newer
  // than the lock, surfacing the "Also: N more issue(s)" summary line.
  realFs.writeFileSync(
    realPath.join(workspaceRoot, 'agentplan.jsonc'),
    `${JSON.stringify(
      {
        extends: './agentplan.default.json',
        sources: {
          skills: {
            global: ['shared/skills'],
            scoped: ['frontend/.agents/skills'],
          },
        },
        skills: {
          '*': 'enabled',
          'frontend-vercel-react-best-practices': 'disabled',
        },
      },
      null,
      2,
    )}\n`,
  )
  realFs.writeFileSync(baseConfigPath, '{ "skills": { "*": "enabled" } }\n')
  realFs.utimesSync(lockFile, oldLockTime, oldLockTime)

  const result = runTextListSkills(workspaceRoot)

  expect(result.status).toBe(0)
  expect(result.stdout).toMatch(
    /Skills status: \u001B\[33mout of sync\u001B\[39m/,
  )
  expect(result.stdout).toMatch(
    /Reason: agentplan\.jsonc changed after agentplan\.lock\.json/,
  )
  expect(result.stdout).toMatch(/Also: 1 more issue\(s\)/)
})

test('skills command reports out of sync when standalone source package changes', () => {
  const workspaceRoot = makeTempWorkspace()

  realFs.writeFileSync(
    realPath.join(workspaceRoot, 'shared/skills/project-coding/reference.md'),
    'New source file.\n',
  )

  const result = runTextListSkills(workspaceRoot)

  expect(result.status).toBe(0)
  expect(result.stdout).toMatch(
    /Skills status: \u001B\[33mout of sync\u001B\[39m/,
  )
  expect(result.stdout).toMatch(
    /Reason: missing or stale runtime skill: \.agents\/skills\/project-coding/,
  )
  expect(result.stdout).toContain('NEXT: agentplan skills generate')
})

test('a duplicate public name materializes the first enabled copy and lists the other as shadowed', () => {
  const workspaceRoot = realFs.mkdtempSync(
    realPath.join(os.tmpdir(), 'project-skills-'),
  )

  tempRoots.push(workspaceRoot)
  realFs.writeFileSync(
    realPath.join(workspaceRoot, 'agentplan.jsonc'),
    `${JSON.stringify({
      harnesses: {},
      sources: { skills: { global: ['first/skills', 'second/skills'] } },
      skills: { '*': 'enabled' },
    })}\n`,
  )
  writeStandaloneSourceSkill(
    workspaceRoot,
    'first/skills/shared-helper',
    skillPackageFile('shared-helper'),
  )
  writeStandaloneSourceSkill(
    workspaceRoot,
    'second/skills/shared-helper',
    skillPackageFile('shared-helper'),
  )

  const { NO_COLOR: _, ...env } = process.env
  const generate = childProcess.spawnSync(
    process.execPath,
    [cliPath, 'generate'],
    {
      cwd: workspaceRoot,
      encoding: 'utf8',
      env: { ...env, HOME: workspaceRoot },
    },
  )

  expect(generate.status).toBe(0)
  expect(`${generate.stdout}${generate.stderr}`).not.toMatch(/duplicate/i)
  expect(
    realFs.readFileSync(
      realPath.join(workspaceRoot, '.agents/skills/shared-helper/SKILL.md'),
      'utf8',
    ),
  ).toBe(skillPackageFile('shared-helper'))

  const json = JSON.parse(runListSkills(workspaceRoot, ['--json']).stdout)

  expect(json.skills).toEqual([
    expect.objectContaining({
      name: 'shared-helper',
      sourcePath: 'first/skills/shared-helper',
      enabled: true,
    }),
  ])
  expect(json.shadowed).toEqual([
    {
      name: 'shared-helper',
      sourcePath: 'second/skills/shared-helper',
      status: 'shadowed',
      shadowedBy: 'first/skills/shared-helper',
    },
  ])
  expect(json.problems).toEqual([])

  const text = runTextListSkills(workspaceRoot).stdout

  expect(text).toMatch(
    /shared-helper\s+\u001B\[33mshadowed\s*\u001B\[39m\s+-\s+second\/skills\/shared-helper\s+\u001B\[2mshadowed by first\/skills\/shared-helper\u001B\[22m/,
  )
})

test.each([
  ['missing', null],
  ['unreadable', '{ not json'],
  ['from agentplan 1.x', JSON.stringify({ schemaVersion: 1, skills: [] })],
  ['from a newer agentplan', JSON.stringify({ schemaVersion: 99 })],
])(
  'reports no ledger or staleness problems when the lock is %s',
  (_label, lockText) => {
    const workspaceRoot = makeTempWorkspace()
    const configPath = realPath.join(workspaceRoot, 'agentplan.jsonc')
    const lockPath = realPath.join(workspaceRoot, 'agentplan.lock.json')

    if (lockText === null) {
      realFs.rmSync(lockPath)
    } else {
      realFs.writeFileSync(lockPath, lockText)
      realFs.utimesSync(
        lockPath,
        new Date('2025-01-01T00:00:00Z'),
        new Date('2025-01-01T00:00:00Z'),
      )
    }

    const result = listSkills({ configPath })

    expect(result).not.toBeNull()
    expect(result!.problems).toEqual([])
  },
)

test('lists a user symlink to a managed copy as unmanaged, not as an orphaned managed skill', () => {
  const workspaceRoot = makeTempWorkspace()
  const configPath = realPath.join(workspaceRoot, 'agentplan.jsonc')

  realFs.symlinkSync(
    realPath.join(workspaceRoot, '.agents/skills/project-coding'),
    realPath.join(workspaceRoot, '.agents/skills/my-coding'),
  )

  const result = listSkills({ configPath })

  expect(result).not.toBeNull()
  expect(
    result!.problems.filter((problem) => problem.message.includes('my-coding')),
  ).toEqual([])
  expect(result!.unmanagedRuntimeSkills).toContain('my-coding')
})

test('reports a proxied skill whose runtime slot still holds a copied package as stale', () => {
  const workspaceRoot = makeTempWorkspace()
  const configPath = realPath.join(workspaceRoot, 'agentplan.jsonc')
  const runtimeName = 'frontend-vercel-react-best-practices'

  realFs.writeFileSync(
    configPath,
    `${JSON.stringify({
      sources: {
        skills: {
          global: ['shared/skills'],
          scoped: ['frontend/.agents/skills'],
        },
      },
      skills: { '*': 'enabled' },
    })}\n`,
  )
  realFs.utimesSync(
    configPath,
    new Date('2026-01-01T00:00:00Z'),
    new Date('2026-01-01T00:00:00Z'),
  )
  writeManagedRuntimeSkill(
    workspaceRoot,
    runtimeName,
    skillPackageFile('vercel-react-best-practices'),
  )

  const result = listSkills({ configPath })

  expect(result).not.toBeNull()
  expect(result!.problems.map((problem) => problem.message)).toContain(
    `missing or stale runtime skill: .agents/skills/${runtimeName}`,
  )
})

test('a home folder config lists no unmanaged home skills, and a project config does', () => {
  const home = makeTempWorkspace()
  const project = realPath.join(home, 'projects', 'app')

  realFs.mkdirSync(realPath.join(home, '.agents/skills/installed-elsewhere'), {
    recursive: true,
  })
  realFs.mkdirSync(project, { recursive: true })
  realFs.writeFileSync(realPath.join(project, 'agentplan.jsonc'), '{}\n')

  const homedir = vi.spyOn(os, 'homedir').mockReturnValue(home)

  try {
    expect(
      listSkills({ configPath: realPath.join(home, 'agentplan.jsonc') })
        ?.globalSkills,
    ).toEqual([])
    expect(
      listSkills({ configPath: realPath.join(project, 'agentplan.jsonc') })
        ?.globalSkills,
    ).toContain('installed-elsewhere')
  } finally {
    homedir.mockRestore()
  }
})
