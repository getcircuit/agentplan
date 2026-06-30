import childProcess from 'node:child_process'
import crypto from 'node:crypto'
import realFs from 'node:fs'
import os from 'node:os'
import realPath from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, expect, test } from 'vitest'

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

function makeTempWorkspace(): string {
  const workspaceRoot = realFs.mkdtempSync(
    realPath.join(os.tmpdir(), 'acme-skills-'),
  )

  tempRoots.push(workspaceRoot)

  const configPath = realPath.join(workspaceRoot, 'agentplan.jsonc')
  const lockPath = realPath.join(workspaceRoot, 'agentplan.lock.json')

  realFs.writeFileSync(
    lockPath,
    `${JSON.stringify(
      {
        schemaVersion: 1,
        skills: [
          {
            name: 'acme-coding',
            source: 'knowledge:skills/acme-coding',
            sourcePath: 'knowledge/skills/acme-coding',
            enabled: true,
            materialization: 'linked',
            matchedBy: 'manifest:*',
          },
          {
            name: 'frontend-vercel-react-best-practices',
            source: 'frontend:.agents/skills/vercel-react-best-practices',
            enabled: false,
            materialization: 'proxied',
            matchedBy: 'manifest:frontend:vercel-react-best-practices',
          },
        ],
      },
      null,
      2,
    )}\n`,
  )
  realFs.writeFileSync(configPath, '{ "skills": {} }\n')
  writeStandaloneSourceSkill(
    workspaceRoot,
    'knowledge/skills/acme-coding',
    '# acme-coding\n',
  )
  writeManagedStandaloneRuntimeSkill(
    workspaceRoot,
    'acme-coding',
    'knowledge/skills/acme-coding',
  )
  const syncedTime = new Date('2026-01-01T00:00:00Z')

  realFs.utimesSync(configPath, syncedTime, syncedTime)
  realFs.utimesSync(lockPath, syncedTime, syncedTime)

  return workspaceRoot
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
  realFs.symlinkSync(
    realPath.relative(skillDir, realPath.join(sourceDir, 'SKILL.md')),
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
    /acme-coding\s+\u001B\[32menabled\s+\u001B\[39m\s+\u001B\[34mstandalone\u001B\[39m/,
  )
  expect(result.stdout).toMatch(/\u001B\[36m\*\u001B\[39m/)
  expect(result.stdout).toMatch(
    /\u001B\[36mfrontend:vercel-react-best-practices\u001B\[39m/,
  )
  expect(result.stdout).toMatch(/Skills status: \u001B\[32msynced\u001B\[39m/)
})

test('skills command colors matched-by values from older locks', () => {
  const workspaceRoot = makeTempWorkspace()
  const lockPath = realPath.join(workspaceRoot, 'agentplan.lock.json')
  const lock = JSON.parse(realFs.readFileSync(lockPath, 'utf8'))

  lock.skills[0].matchedBy = 'skill:*'
  realFs.writeFileSync(lockPath, `${JSON.stringify(lock, null, 2)}\n`)

  const result = runTextListSkills(workspaceRoot)

  expect(result.status).toBe(0)
  expect(result.stdout).toMatch(/\u001B\[36m\*\u001B\[39m/)
})

test('skills command filters by enabled state', () => {
  const workspaceRoot = makeTempWorkspace()

  const result = runTextListSkills(workspaceRoot, ['--disabled'])

  expect(result.status).toBe(0)
  expect(result.stdout).toContain('vercel-react-best-practices')
  expect(result.stdout).not.toContain('acme-coding')
})

test('module-level filter "enabled" returns only enabled skills', () => {
  const workspaceRoot = makeTempWorkspace()
  const configPath = realPath.join(workspaceRoot, 'agentplan.jsonc')

  const result = listSkills({ configPath, filter: 'enabled' })

  expect(result).not.toBeNull()
  expect(result!.skills.every((skill) => skill.enabled)).toBe(true)
  expect(result!.skills.some((skill) => skill.name === 'acme-coding')).toBe(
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
    'acme-coding',
    'frontend-vercel-react-best-practices',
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
  expect(result.stdout).toMatch(
    /\u001B\[1mProject-local unmanaged skills:\u001B\[22m/,
  )
  expect(result.stdout).toMatch(/blanc\s+\.agents\/skills\/blanc/)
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

  realFs.rmSync(realPath.join(workspaceRoot, '.agents/skills/acme-coding'), {
    recursive: true,
  })
  makeDisabledSkillSynced(workspaceRoot)

  const result = runTextListSkills(workspaceRoot)

  expect(result.status).toBe(0)
  expect(result.stdout).toMatch(
    /Skills status: \u001B\[33mout of sync\u001B\[39m/,
  )
  expect(result.stdout).toMatch(
    /Reason: missing or stale runtime skill: \.agents\/skills\/acme-coding/,
  )
  expect(result.stdout).toMatch(
    /\u001B\[1mNEXT: agentplan skills generate\u001B\[22m/,
  )
})

test('skills command reports stale runtime links derived from lock surfaces', () => {
  const workspaceRoot = makeTempWorkspace()

  writeManagedRuntimeSkill(workspaceRoot, 'acme-stale', '# stale\n')

  const result = runTextListSkills(workspaceRoot)

  expect(result.status).toBe(0)
  expect(result.stdout).toMatch(
    /Skills status: \u001B\[33mout of sync\u001B\[39m/,
  )
  expect(result.stdout).toMatch(
    /Reason: stale managed runtime skill: \.agents\/skills\/acme-stale/,
  )
})

test('skills command reports out of sync when user config is newer than the lockfile', () => {
  const workspaceRoot = makeTempWorkspace()
  const lockFile = realPath.join(workspaceRoot, 'agentplan.lock.json')
  const oldLockTime = new Date('2024-01-01T00:00:00Z')

  realFs.utimesSync(lockFile, oldLockTime, oldLockTime)
  realFs.writeFileSync(
    realPath.join(workspaceRoot, 'agentplan.jsonc'),
    `{
  "skills": {
    "acme-coding": "disabled"
  }
}\n`,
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
    '.acme-workspace/agentplan.base.json',
  )

  const oldLockTime = new Date('2024-01-01T00:00:00Z')

  realFs.mkdirSync(realPath.dirname(baseConfigPath), { recursive: true })
  realFs.writeFileSync(
    realPath.join(workspaceRoot, 'agentplan.jsonc'),
    '{ "extends": ".acme-workspace/agentplan.base.json", "skills": {} }\n',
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
    realPath.join(workspaceRoot, 'knowledge/skills/acme-coding/reference.md'),
    'New source file.\n',
  )

  const result = runTextListSkills(workspaceRoot)

  expect(result.status).toBe(0)
  expect(result.stdout).toMatch(
    /Skills status: \u001B\[33mout of sync\u001B\[39m/,
  )
  expect(result.stdout).toMatch(
    /Reason: missing or stale runtime skill: \.agents\/skills\/acme-coding/,
  )
})
