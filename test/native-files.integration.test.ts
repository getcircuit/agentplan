import childProcess from 'node:child_process'
import realFs from 'node:fs'
import os from 'node:os'
import realPath from 'node:path'
import { fileURLToPath } from 'node:url'

import { afterEach, expect, test } from 'vitest'

import { parseOwnedArtifacts } from '../src/artifacts/ledger.ts'
import { cleanWorkspace } from '../src/clean.ts'
import { formatInstructionListText } from '../src/format/instruction-list.ts'
import { list } from '../src/list.ts'
import { hashText } from '../src/validation.ts'

// End-to-end coverage for the nativeFiles surface wired into generate/apply
// (design-05, tracked task). These shell out to the real CLI in a
// temp workspace, mirroring the existing LIVE generate tests, so the whole hot
// path (config read, source↔output guard, plan, apply, lock, doctor) runs.

const cliPath = fileURLToPath(new URL('../cli.ts', import.meta.url))
const tempRoots: string[] = []

afterEach(() => {
  for (const tempRoot of tempRoots.splice(0)) {
    realFs.rmSync(tempRoot, { force: true, recursive: true })
  }
})

function makeTempWorkspace(): string {
  const workspaceRoot = realFs.mkdtempSync(
    realPath.join(os.tmpdir(), 'agentplan-native-'),
  )

  tempRoots.push(workspaceRoot)

  // Detection probes HOME; give the spawned CLI a private fake home so it never
  // sees the developer's real one. Native files are gated by `targets` like every
  // other surface (design-05 gate), so a `to`'s owning harness must be ENABLED to
  // materialize. The `.claude` marker detects claudeCode → enabled, so every
  // `.claude/...` target below materializes; a test targeting another harness
  // enables it explicitly via `targets` (e.g. `{ cursor: 'enabled' }`).
  const home = realPath.join(workspaceRoot, '.fake-home')

  realFs.mkdirSync(realPath.join(home, '.claude'), { recursive: true })

  return workspaceRoot
}

function writeConfig(
  workspaceRoot: string,
  config: Record<string, unknown>,
): void {
  realFs.writeFileSync(
    realPath.join(workspaceRoot, 'agentplan.jsonc'),
    `${JSON.stringify({ $schema: './agentplan.schema.json', ...config }, null, 2)}\n`,
  )
}

function writeSource(
  workspaceRoot: string,
  relativePath: string,
  content: string,
): void {
  const absolute = realPath.join(workspaceRoot, relativePath)

  realFs.mkdirSync(realPath.dirname(absolute), { recursive: true })
  realFs.writeFileSync(absolute, content)
}

function runAgentplan(workspaceRoot: string, args: string[]) {
  return childProcess.spawnSync(
    process.execPath,
    [
      cliPath,
      ...args,
      '--config',
      realPath.join(workspaceRoot, 'agentplan.jsonc'),
    ],
    {
      cwd: workspaceRoot,
      encoding: 'utf8',
      env: {
        ...process.env,
        NO_COLOR: '1',
        HOME: realPath.join(workspaceRoot, '.fake-home'),
      },
    },
  )
}

function runGenerate(workspaceRoot: string, args: string[] = []) {
  return runAgentplan(workspaceRoot, ['generate', ...args])
}

/** Reads the native-file lock records at the given workspace. */
function nativeFileRecords(workspaceRoot: string): { path: string }[] {
  const lockPath = realPath.join(workspaceRoot, 'agentplan.lock.json')

  if (!realFs.existsSync(lockPath)) return []
  const lock: unknown = JSON.parse(realFs.readFileSync(lockPath, 'utf8'))

  return parseOwnedArtifacts(
    (lock as { artifacts?: unknown }).artifacts,
  ).filter((entry) => entry.kind === 'native-file')
}

test('LIVE: a sources.files config materializes files, records native-file lock entries, and doctors clean idempotently', () => {
  const workspaceRoot = makeTempWorkspace()

  writeSource(workspaceRoot, 'shared/statusline.sh', '#!/bin/sh\necho hi\n')
  writeSource(workspaceRoot, 'shared/theme.json', '{ "theme": "dark" }\n')
  writeConfig(workspaceRoot, {
    sources: {
      instructions: [],
      files: [
        { from: 'shared/statusline.sh', to: '.claude/statusline.sh' },
        { from: 'shared/theme.json', to: '.cursor/theme.json' },
      ],
    },
    // Both target harnesses enabled so both native files materialize (the gate
    // requires the owning harness to be on): claudeCode via detection, cursor
    // explicitly.
    targets: { cursor: 'enabled' },
    skills: {},
  })

  const first = runGenerate(workspaceRoot, ['--text'])

  expect(first.status).toBe(0)

  // Both native files materialized with the verbatim source content.
  expect(
    realFs.readFileSync(
      realPath.join(workspaceRoot, '.claude/statusline.sh'),
      'utf8',
    ),
  ).toBe('#!/bin/sh\necho hi\n')
  expect(
    realFs.readFileSync(
      realPath.join(workspaceRoot, '.cursor/theme.json'),
      'utf8',
    ),
  ).toBe('{ "theme": "dark" }\n')

  // The lock records both native files.
  expect(
    nativeFileRecords(workspaceRoot)
      .map((r) => r.path)
      .sort(),
  ).toEqual(['.claude/statusline.sh', '.cursor/theme.json'])

  // The managed .gitignore ignores both materialized native files.
  const gitignore = realFs.readFileSync(
    realPath.join(workspaceRoot, '.gitignore'),
    'utf8',
  )

  expect(gitignore).toContain('.claude/statusline.sh')
  expect(gitignore).toContain('.cursor/theme.json')

  // Second run is a clean no-op.
  const second = runGenerate(workspaceRoot, ['--text'])

  expect(second.status).toBe(0)
  expect(second.stdout).toContain('No changes.')

  // doctor is clean.
  const doctor = runAgentplan(workspaceRoot, ['doctor'])

  expect(doctor.status).toBe(0)
})

test('LIVE: a user squatter at a native `to` is preserved and left unclaimed', () => {
  const workspaceRoot = makeTempWorkspace()

  writeSource(workspaceRoot, 'shared/statusline.sh', '#!/bin/sh\necho managed\n')
  // The user already authored a file exactly where a native file would land.
  writeSource(workspaceRoot, '.claude/statusline.sh', '#!/bin/sh\necho MINE\n')
  writeConfig(workspaceRoot, {
    sources: {
      instructions: [],
      files: [{ from: 'shared/statusline.sh', to: '.claude/statusline.sh' }],
    },
    targets: {},
    skills: {},
  })

  const result = runGenerate(workspaceRoot, ['--text'])

  expect(result.status).toBe(0)

  // The squatter is untouched (still the user's bytes), not overwritten.
  expect(
    realFs.readFileSync(
      realPath.join(workspaceRoot, '.claude/statusline.sh'),
      'utf8',
    ),
  ).toBe('#!/bin/sh\necho MINE\n')

  // And it earns no native-file lock record: an unclaimed user file.
  expect(nativeFileRecords(workspaceRoot)).toEqual([])
})

test('LIVE: a from==to source↔output overlap is rejected before any source read', () => {
  const workspaceRoot = makeTempWorkspace()

  // A native `from` pointing at its own `to` would make agentplan read AND write
  // the same location; the source↔output guard must reject it up front.
  writeSource(workspaceRoot, '.claude/statusline.sh', '#!/bin/sh\necho hi\n')
  writeConfig(workspaceRoot, {
    sources: {
      instructions: [],
      files: [{ from: '.claude/statusline.sh', to: '.claude/statusline.sh' }],
    },
    targets: {},
    skills: {},
  })

  const result = runGenerate(workspaceRoot, ['--text'])

  expect(result.status).not.toBe(0)
  expect(`${result.stdout}${result.stderr}`).toContain('overlap')

  // Nothing was generated: no lock landed.
  expect(
    realFs.existsSync(realPath.join(workspaceRoot, 'agentplan.lock.json')),
  ).toBe(false)
})

test('LIVE: removing a native file from config removes it and drops its .gitignore line', () => {
  const workspaceRoot = makeTempWorkspace()

  writeSource(workspaceRoot, 'shared/statusline.sh', '#!/bin/sh\necho hi\n')
  writeConfig(workspaceRoot, {
    sources: {
      instructions: [],
      files: [{ from: 'shared/statusline.sh', to: '.claude/statusline.sh' }],
    },
    targets: {},
    skills: {},
  })

  expect(runGenerate(workspaceRoot, ['--text']).status).toBe(0)
  expect(
    realFs.existsSync(realPath.join(workspaceRoot, '.claude/statusline.sh')),
  ).toBe(true)

  // Drop the native file from config and regenerate.
  writeConfig(workspaceRoot, {
    sources: {
      instructions: [],
      files: [],
    },
    targets: {},
    skills: {},
  })

  const removed = runGenerate(workspaceRoot, ['--text'])

  expect(removed.status).toBe(0)

  // The materialized file is gone and it left the lock.
  expect(
    realFs.existsSync(realPath.join(workspaceRoot, '.claude/statusline.sh')),
  ).toBe(false)
  expect(nativeFileRecords(workspaceRoot)).toEqual([])

  // Its managed .gitignore line is gone, and the removal shows in the report.
  const gitignore = realFs.readFileSync(
    realPath.join(workspaceRoot, '.gitignore'),
    'utf8',
  )

  expect(gitignore).not.toContain('.claude/statusline.sh')

  const output = `${removed.stdout}${removed.stderr}`

  expect(output).not.toContain('No changes.')
  expect(output).toContain('.claude/statusline.sh')
})

test('LIVE: a native-only change is reported (not "No changes") and dry-run lists planned native writes', () => {
  const workspaceRoot = makeTempWorkspace()

  writeSource(workspaceRoot, 'shared/statusline.sh', '#!/bin/sh\necho hi\n')
  writeConfig(workspaceRoot, {
    sources: {
      instructions: [],
      files: [{ from: 'shared/statusline.sh', to: '.claude/statusline.sh' }],
    },
    targets: {},
    skills: {},
  })

  // A dry run on a fresh workspace lists the planned native write.
  const dry = runGenerate(workspaceRoot, ['--dry-run', '--text'])

  expect(dry.status).toBe(0)
  expect(dry.stdout).toContain('Native files:')
  expect(dry.stdout).toContain('.claude/statusline.sh')

  // Materialize, then settle so a second no-op reports "No changes".
  expect(runGenerate(workspaceRoot, ['--text']).status).toBe(0)
  expect(runGenerate(workspaceRoot, ['--text']).stdout).toContain('No changes.')

  // Change ONLY the native source; the report must reflect it, not "No changes".
  writeSource(workspaceRoot, 'shared/statusline.sh', '#!/bin/sh\necho changed\n')

  const changed = runGenerate(workspaceRoot, ['--text'])

  expect(changed.status).toBe(0)
  expect(changed.stdout).not.toContain('No changes.')
  expect(changed.stdout).toContain('Native files:')
  expect(changed.stdout).toContain('.claude/statusline.sh')
})

test('LIVE: a lock with duplicate native-file records for one path is handled without throwing', () => {
  const workspaceRoot = makeTempWorkspace()

  writeSource(workspaceRoot, 'shared/statusline.sh', '#!/bin/sh\necho hi\n')
  writeConfig(workspaceRoot, {
    sources: {
      instructions: [],
      files: [{ from: 'shared/statusline.sh', to: '.claude/statusline.sh' }],
    },
    targets: {},
    skills: {},
  })

  expect(runGenerate(workspaceRoot, ['--text']).status).toBe(0)

  // Corrupt the lock: duplicate the native-file record for the one path. A
  // hand-edited or merge-corrupted lock can carry this; parseOwnedArtifacts
  // keeps both, and undeduped it would reach deriveNativeFileLedger's fail-loud
  // duplicate-path throw AFTER pre-lock surfaces already ran.
  const lockPath = realPath.join(workspaceRoot, 'agentplan.lock.json')
  const lock = JSON.parse(realFs.readFileSync(lockPath, 'utf8'))
  const nativeRecord = lock.artifacts.find(
    (entry: { kind?: string }) => entry.kind === 'native-file',
  )

  lock.artifacts.push({ ...nativeRecord })
  realFs.writeFileSync(lockPath, `${JSON.stringify(lock, null, 2)}\n`)

  // Drop the native file so the removal + ledger-derivation path (the crash
  // path) runs against the deduped prior. It must not throw.
  writeConfig(workspaceRoot, {
    sources: {
      instructions: [],
      files: [],
    },
    targets: {},
    skills: {},
  })

  const rerun = runGenerate(workspaceRoot, ['--text'])

  expect(rerun.status).toBe(0)
  expect(
    realFs.existsSync(realPath.join(workspaceRoot, '.claude/statusline.sh')),
  ).toBe(false)
  expect(nativeFileRecords(workspaceRoot)).toEqual([])
})

test('LIVE: a forged native-file record at an owned-entry surface path is preserved on generate, never unlinked', () => {
  // Data-safety (design-04/06, the v0.8.2 incident class): Phase E of the native
  // planner schedules a whole-file removal for every prior native-file record the
  // new desired set no longer covers. A forged/stale/migrated native-file lock
  // record pointing at a co-authored owned-entry file — `.claude/settings.json`
  // (a settings surface) or `opencode.json` (an MCP surface) — with a hash that
  // matches the on-disk bytes would otherwise be whole-file UNLINKED, deleting the
  // user's config. agentplan never legitimately writes a native-file record at
  // such a path (native-target rejects it), so the by-PATH guard preserves it.
  const workspaceRoot = makeTempWorkspace()

  writeSource(workspaceRoot, 'shared/statusline.sh', '#!/bin/sh\necho hi\n')
  writeConfig(workspaceRoot, {
    sources: {
      instructions: [],
      files: [{ from: 'shared/statusline.sh', to: '.claude/statusline.sh' }],
    },
    targets: {},
    skills: {},
  })

  // First generate lands a real lock carrying the one legit native-file record.
  expect(runGenerate(workspaceRoot, ['--text']).status).toBe(0)

  // The user's own co-authored files, authored by hand. agentplan owns these PER
  // KEY / PER ENTRY, never as a whole file — no `sources.files` targets them.
  const settingsSurface = {
    rel: '.claude/settings.json',
    body: '{\n  "outputStyle": "dark"\n}\n',
  }
  const mcpSurface = {
    rel: 'opencode.json',
    body: '{\n  "theme": "mine"\n}\n',
  }

  for (const { rel, body } of [settingsSurface, mcpSurface]) {
    writeSource(workspaceRoot, rel, body)
  }

  // Forge a stale native-file claim at each protected path, each hash matching the
  // on-disk bytes so a whole-file removal proof would PASS — only the by-PATH guard
  // saves the file.
  const lockPath = realPath.join(workspaceRoot, 'agentplan.lock.json')
  const lock = JSON.parse(realFs.readFileSync(lockPath, 'utf8'))

  for (const { rel, body } of [settingsSurface, mcpSurface]) {
    lock.artifacts.push({
      id: `native-file:${rel}-forged`,
      path: rel,
      kind: 'native-file',
      contentHash: hashText(body),
      executable: false,
    })
  }

  realFs.writeFileSync(lockPath, `${JSON.stringify(lock, null, 2)}\n`)

  // Re-run generate against the poisoned lock (config unchanged, so neither
  // forged path is in the desired set: exactly the orphan-removal path).
  const rerun = runGenerate(workspaceRoot, ['--text'])

  expect(rerun.status).toBe(0)

  // Both user files survive byte-for-byte: never unlinked.
  for (const { rel, body } of [settingsSurface, mcpSurface]) {
    const absolute = realPath.join(workspaceRoot, rel)

    expect(realFs.existsSync(absolute)).toBe(true)
    expect(realFs.readFileSync(absolute, 'utf8')).toBe(body)
  }

  // Each forged claim raised the stale-claim warning naming its path.
  const output = `${rerun.stdout}${rerun.stderr}`

  expect(output).toContain('stale whole-file lock claim')
  expect(output).toContain('.claude/settings.json')
  expect(output).toContain('opencode.json')

  // The forged records are RETAINED in the rebuilt lock (they keep guarding the
  // files until a real migration removes them), beside the legit native file.
  expect(
    nativeFileRecords(workspaceRoot)
      .map((r) => r.path)
      .sort(),
  ).toEqual(
    ['.claude/settings.json', '.claude/statusline.sh', 'opencode.json'].sort(),
  )
})

test('LIVE: doctor reports executable-bit drift on a byte-identical native file', () => {
  const workspaceRoot = makeTempWorkspace()

  const sourcePath = realPath.join(workspaceRoot, 'shared/statusline.sh')

  writeSource(workspaceRoot, 'shared/statusline.sh', '#!/bin/sh\necho hi\n')
  realFs.chmodSync(sourcePath, 0o755)
  writeConfig(workspaceRoot, {
    sources: {
      instructions: [],
      files: [{ from: 'shared/statusline.sh', to: '.claude/statusline.sh' }],
    },
    targets: {},
    skills: {},
  })

  expect(runGenerate(workspaceRoot, ['--text']).status).toBe(0)

  const materialized = realPath.join(workspaceRoot, '.claude/statusline.sh')

  // The native file landed executable.
  expect(realFs.statSync(materialized).mode & 0o111).not.toBe(0)

  // A doctor run is clean while the exec bit still matches the record.
  expect(runAgentplan(workspaceRoot, ['doctor']).status).toBe(0)

  // Strip the exec bit WITHOUT changing the bytes: content still hashes to the
  // recorded proof, but the exec bit now drifts from `executable: true`.
  realFs.chmodSync(materialized, 0o644)

  const doctor = runAgentplan(workspaceRoot, ['doctor'])

  expect(doctor.status).not.toBe(0)
  expect(`${doctor.stdout}${doctor.stderr}`).toContain('executable-bit drift')
})

test('LIVE: clean dry-run parity — a dry clean reports the same native-file removal a real clean performs', () => {
  const workspaceRoot = makeTempWorkspace()

  writeSource(workspaceRoot, 'shared/statusline.sh', '#!/bin/sh\necho hi\n')
  const configPath = realPath.join(workspaceRoot, 'agentplan.jsonc')

  writeConfig(workspaceRoot, {
    sources: {
      instructions: [],
      files: [{ from: 'shared/statusline.sh', to: '.claude/statusline.sh' }],
    },
    targets: {},
    skills: {},
  })

  expect(runGenerate(workspaceRoot, ['--text']).status).toBe(0)

  const nativeRows = (result: ReturnType<typeof cleanWorkspace>) =>
    result.status === 'cleaned'
      ? result.artifacts.filter((artifact) => artifact.kind === 'native-file')
      : []

  // A dry clean predicts the native file's removal but touches nothing.
  const dry = cleanWorkspace({ configPath, dryRun: true })

  expect(nativeRows(dry)).toEqual([
    { path: '.claude/statusline.sh', kind: 'native-file', state: 'removed' },
  ])
  expect(
    realFs.existsSync(realPath.join(workspaceRoot, '.claude/statusline.sh')),
  ).toBe(true)

  // The real clean performs the identical removal.
  const real = cleanWorkspace({ configPath, dryRun: false })

  expect(nativeRows(real)).toEqual(nativeRows(dry))
  expect(
    realFs.existsSync(realPath.join(workspaceRoot, '.claude/statusline.sh')),
  ).toBe(false)
})

test('LIVE: a native file coexists with a custom-agent file in the same directory', () => {
  const workspaceRoot = makeTempWorkspace()

  // Detect Cursor so its custom-agents surface (.cursor/agents) renders. The
  // native target lands in the SAME directory under a DIFFERENT filename, so
  // per-file ownership must allow both — the preflight rejects same-FILE
  // collisions, not same-DIRECTORY neighbours.
  realFs.mkdirSync(realPath.join(workspaceRoot, '.fake-home/.cursor'), {
    recursive: true,
  })

  writeSource(
    workspaceRoot,
    'shared/agents/agentA.md',
    `---
name: agentA
description: A delegate agent used to prove native/custom-agent coexistence in one directory.
---

You are agentA. Do the task and report back.
`,
  )
  writeSource(workspaceRoot, 'shared/note.txt', 'a shared note\n')
  writeConfig(workspaceRoot, {
    sources: {
      instructions: [],
      customAgents: ['shared/agents'],
      files: [{ from: 'shared/note.txt', to: '.cursor/agents/note.txt' }],
    },
    targets: {},
    skills: {},
  })

  const result = runGenerate(workspaceRoot, ['--text'])

  expect(result.status, `${result.stdout}${result.stderr}`).toBe(0)

  // The custom agent rendered into .cursor/agents, and the native file landed
  // beside it — both files, same directory, no collision.
  expect(
    realFs.existsSync(realPath.join(workspaceRoot, '.cursor/agents/agentA.md')),
  ).toBe(true)
  expect(
    realFs.readFileSync(
      realPath.join(workspaceRoot, '.cursor/agents/note.txt'),
      'utf8',
    ),
  ).toBe('a shared note\n')

  // The native file earned its own lock record; doctor is clean.
  expect(nativeFileRecords(workspaceRoot).map((r) => r.path)).toEqual([
    '.cursor/agents/note.txt',
  ])
  expect(runAgentplan(workspaceRoot, ['doctor']).status).toBe(0)
})

test('LIVE: a glob that stops matching a previously-materialized file removes it', () => {
  const workspaceRoot = makeTempWorkspace()

  // Two sources match the glob on the first run; both materialize and record.
  writeSource(workspaceRoot, 'shared/styles/one.md', 'one\n')
  writeSource(workspaceRoot, 'shared/styles/two.md', 'two\n')
  writeConfig(workspaceRoot, {
    sources: {
      instructions: [],
      files: [{ from: 'shared/styles/*.md', to: '.claude/output-styles/' }],
    },
    targets: {},
    skills: {},
  })

  expect(runGenerate(workspaceRoot, ['--text']).status).toBe(0)
  expect(
    nativeFileRecords(workspaceRoot)
      .map((r) => r.path)
      .sort(),
  ).toEqual(['.claude/output-styles/one.md', '.claude/output-styles/two.md'])

  // Remove one source file so the SAME glob now matches only one file.
  realFs.rmSync(realPath.join(workspaceRoot, 'shared/styles/two.md'))

  const shrunk = runGenerate(workspaceRoot, ['--text'])

  expect(shrunk.status).toBe(0)

  // The now-unmatched target is removed from disk and its lock record is gone,
  // driven entirely by the ledger diff — no manual pruning when the glob shrinks.
  expect(
    realFs.existsSync(
      realPath.join(workspaceRoot, '.claude/output-styles/two.md'),
    ),
  ).toBe(false)
  expect(
    realFs.existsSync(
      realPath.join(workspaceRoot, '.claude/output-styles/one.md'),
    ),
  ).toBe(true)
  expect(nativeFileRecords(workspaceRoot).map((r) => r.path)).toEqual([
    '.claude/output-styles/one.md',
  ])
})

test('LIVE: list reports native-file rows', () => {
  const workspaceRoot = makeTempWorkspace()

  writeSource(workspaceRoot, 'shared/statusline.sh', '#!/bin/sh\necho hi\n')
  realFs.chmodSync(realPath.join(workspaceRoot, 'shared/statusline.sh'), 0o755)
  writeSource(workspaceRoot, 'shared/theme.json', '{ "theme": "dark" }\n')
  const configPath = realPath.join(workspaceRoot, 'agentplan.jsonc')

  writeConfig(workspaceRoot, {
    sources: {
      instructions: [],
      files: [
        { from: 'shared/statusline.sh', to: '.claude/statusline.sh' },
        { from: 'shared/theme.json', to: '.cursor/theme.json' },
      ],
    },
    // cursor enabled so its `.cursor/theme.json` target materializes (the gate
    // requires the owning harness to be on); claudeCode is enabled via detection.
    targets: { cursor: 'enabled' },
    skills: {},
  })

  expect(runGenerate(workspaceRoot, ['--text']).status).toBe(0)

  const listed = list({ configPath })

  expect(listed?.nativeFiles).toEqual([
    { path: '.claude/statusline.sh', executable: true },
    { path: '.cursor/theme.json', executable: false },
  ])

  // The text overview must surface the same rows under a "Native files:" section,
  // with the executable one marked `(exec)`. Without the section a configured
  // `sources.files` pair left no trace in `agentplan list` text.
  const text = formatInstructionListText(listed!, null)
  expect(text).toContain('Native files:')
  expect(text).toContain('.claude/statusline.sh (exec)')
  expect(text).toContain('.cursor/theme.json')
})

test('LIVE: a native file for a DISABLED harness is not materialized, while an enabled sibling is', () => {
  // design-05 gate (implemented): a `sources.files` `to` under a disabled
  // harness's root is not-desired — it is never written and earns no lock record,
  // exactly like every other whole-file surface a disabled harness skips. An
  // enabled sibling in the same config is unaffected (the enabled case is
  // byte-identical to an ungated run).
  const workspaceRoot = makeTempWorkspace()

  writeSource(workspaceRoot, 'shared/statusline.sh', '#!/bin/sh\necho hi\n')
  writeSource(workspaceRoot, 'shared/sandbox.json', '{ "sandbox": true }\n')
  writeConfig(workspaceRoot, {
    sources: {
      instructions: [],
      files: [
        // claudeCode is enabled (detected via the fake-home marker).
        { from: 'shared/statusline.sh', to: '.claude/statusline.sh' },
        // cursor is explicitly disabled below, so this `to` is gated out.
        { from: 'shared/sandbox.json', to: '.cursor/sandbox.json' },
      ],
    },
    targets: { cursor: 'disabled' },
    skills: {},
  })

  const result = runGenerate(workspaceRoot, ['--text'])

  expect(result.status, `${result.stdout}${result.stderr}`).toBe(0)

  // The enabled harness's native file materialized verbatim.
  expect(
    realFs.readFileSync(
      realPath.join(workspaceRoot, '.claude/statusline.sh'),
      'utf8',
    ),
  ).toBe('#!/bin/sh\necho hi\n')

  // The disabled harness's native file was NOT written.
  expect(
    realFs.existsSync(realPath.join(workspaceRoot, '.cursor/sandbox.json')),
  ).toBe(false)

  // Only the enabled harness's file earned a lock record; the gated one earned
  // none (not-desired, never claimed).
  expect(nativeFileRecords(workspaceRoot).map((r) => r.path)).toEqual([
    '.claude/statusline.sh',
  ])
})

test('LIVE: disabling a harness removes its previously-materialized native file, preserving a user-edited one', () => {
  // The gate composes with the standard orphan-removal contract: a `to` that was
  // materialized while its harness was enabled becomes not-desired once the
  // harness is disabled, so Phase E orphan-removes it under the content-hash
  // proof — the untouched file is deleted, a user-edited one is preserved (and
  // its lock record retained), exactly like every other whole-file surface.
  const workspaceRoot = makeTempWorkspace()

  writeSource(workspaceRoot, 'shared/sandbox.json', '{ "sandbox": true }\n')
  writeSource(workspaceRoot, 'shared/keep.json', '{ "keep": true }\n')

  const enabledConfig = {
    sources: {
      instructions: [],
      files: [
        { from: 'shared/sandbox.json', to: '.cursor/sandbox.json' },
        { from: 'shared/keep.json', to: '.cursor/keep.json' },
      ],
    },
    targets: { cursor: 'enabled' },
    skills: {},
  }

  // First generate with cursor ENABLED: both native files materialize and record.
  writeConfig(workspaceRoot, enabledConfig)
  expect(runGenerate(workspaceRoot, ['--text']).status).toBe(0)
  expect(
    nativeFileRecords(workspaceRoot)
      .map((r) => r.path)
      .sort(),
  ).toEqual(['.cursor/keep.json', '.cursor/sandbox.json'])

  // The user hand-edits one of the materialized native files (drift).
  writeSource(workspaceRoot, '.cursor/keep.json', '{ "keep": "MINE" }\n')

  // Re-generate with cursor now DISABLED. The entries are still declared, so it
  // is the GATE — not a config removal — that drives them not-desired.
  writeConfig(workspaceRoot, {
    ...enabledConfig,
    targets: { cursor: 'disabled' },
  })

  const disabled = runGenerate(workspaceRoot, ['--text'])

  expect(disabled.status, `${disabled.stdout}${disabled.stderr}`).toBe(0)

  // The untouched native file was orphan-removed (file gone, record dropped).
  expect(
    realFs.existsSync(realPath.join(workspaceRoot, '.cursor/sandbox.json')),
  ).toBe(false)

  // The user-edited one is preserved byte-for-byte, and its lock record is
  // RETAINED (a declined removal keeps the claim, per the ledger transition).
  expect(
    realFs.readFileSync(
      realPath.join(workspaceRoot, '.cursor/keep.json'),
      'utf8',
    ),
  ).toBe('{ "keep": "MINE" }\n')
  expect(nativeFileRecords(workspaceRoot).map((r) => r.path)).toEqual([
    '.cursor/keep.json',
  ])
})
