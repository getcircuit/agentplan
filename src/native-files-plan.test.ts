import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, expect, test } from 'vitest'

import { hashText } from './validation.ts'
import type { AgentId } from './agents/contract.ts'
import type { NativeFileArtifact } from './artifacts/native-file-ledger.ts'
import type { ResolvedNativeFile } from './native-files-resolve.ts'
import { planNativeFiles } from './native-files-plan.ts'
import { isCaseInsensitiveFilesystem } from './paths.ts'

// Every attributable harness enabled: the normal (ungated) case these unit tests
// exercise. The per-owner gate only excludes a `to` when its harness is absent
// from this set, covered by the disabled-harness integration test.
const ALL_ENABLED = new Set<AgentId>([
  'opencode',
  'claudeCode',
  'codex',
  'cursor',
  'junie',
  'gemini',
  'copilot',
  'pi',
])

let rootDir = ''

beforeEach(() => {
  rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-native-plan-'))
})

afterEach(() => {
  fs.rmSync(rootDir, { force: true, recursive: true })
})

/** Writes a source file (creating parents), returning nothing. */
function writeSource(relativePath: string, content: string): void {
  const absolute = path.join(rootDir, relativePath)
  fs.mkdirSync(path.dirname(absolute), { recursive: true })
  fs.writeFileSync(absolute, content)
}

function plan(
  effective: ResolvedNativeFile[],
  priorRecords: NativeFileArtifact[] = [],
  enabledTargets: Set<AgentId> = ALL_ENABLED,
) {
  return planNativeFiles({ rootDir, effective, priorRecords, enabledTargets })
}

function codes(diagnostics: Array<{ code: string }>): string[] {
  return diagnostics.map((d) => d.code)
}

test('literal source with a file target maps 1:1', () => {
  writeSource('shared/.claude/statusline.sh', 'echo hi\n')

  const result = plan([
    { from: 'shared/.claude/statusline.sh', to: '.claude/statusline.sh' },
  ])

  expect(result.diagnostics).toEqual([])
  expect(result.writes).toEqual([
    {
      rootRelativePath: '.claude/statusline.sh',
      content: 'echo hi\n',
      executable: false,
      previousContentHash: undefined,
    },
  ])
  expect(result.desired).toEqual([
    {
      id: 'native-file:.claude/statusline.sh',
      path: '.claude/statusline.sh',
      kind: 'native-file',
      contentHash: hashText('echo hi\n'),
      executable: false,
    },
  ])
})

test('a target whose owning harness is disabled is not-desired and never written', () => {
  writeSource('shared/statusline.sh', 'echo hi\n')
  writeSource('shared/sandbox.json', '{}\n')

  // claudeCode enabled, cursor disabled: the `.cursor` target is gated out with
  // NO diagnostic (not an error, just not-desired), while the `.claude` sibling
  // materializes exactly as it would ungated.
  const result = plan(
    [
      { from: 'shared/statusline.sh', to: '.claude/statusline.sh' },
      { from: 'shared/sandbox.json', to: '.cursor/sandbox.json' },
    ],
    [],
    new Set<AgentId>(['claudeCode']),
  )

  expect(result.diagnostics).toEqual([])
  expect(result.writes.map((w) => w.rootRelativePath)).toEqual([
    '.claude/statusline.sh',
  ])
  expect(result.desired.map((d) => d.path)).toEqual(['.claude/statusline.sh'])
})

test('a prior record for a now-disabled harness is orphan-removed', () => {
  writeSource('shared/sandbox.json', '{}\n')

  // The path was materialized while cursor was enabled; cursor is now disabled,
  // so the entry is not-desired and its prior record has no desired write left —
  // Phase E schedules its removal, exactly like a config removal would.
  const priorRecord: NativeFileArtifact = {
    id: 'native-file:.cursor/sandbox.json',
    path: '.cursor/sandbox.json',
    kind: 'native-file',
    contentHash: hashText('{}\n'),
    executable: false,
  }

  const result = plan(
    [{ from: 'shared/sandbox.json', to: '.cursor/sandbox.json' }],
    [priorRecord],
    new Set<AgentId>(['claudeCode']),
  )

  expect(result.diagnostics).toEqual([])
  expect(result.writes).toEqual([])
  expect(result.desired).toEqual([])
  expect(result.removals.map((r) => r.rootRelativePath)).toEqual([
    '.cursor/sandbox.json',
  ])
})

test('literal source with a directory target lands at the basename', () => {
  writeSource('shared/statusline.sh', 'echo hi\n')

  const result = plan([{ from: 'shared/statusline.sh', to: '.claude/' }])

  expect(result.diagnostics).toEqual([])
  expect(result.writes.map((w) => w.rootRelativePath)).toEqual([
    '.claude/statusline.sh',
  ])
})

test('glob source into a directory target mirrors the nested subtree', () => {
  writeSource('shared/.claude/output-styles/a/style.md', 'a\n')
  writeSource('shared/.claude/output-styles/b/style.md', 'b\n')

  const result = plan([
    {
      from: 'shared/.claude/output-styles/**/*.md',
      to: '.claude/output-styles/',
    },
  ])

  expect(result.diagnostics).toEqual([])
  // Two same-named files in different source dirs land at DISTINCT targets,
  // not flattened onto one filename.
  expect(result.writes.map((w) => w.rootRelativePath).sort()).toEqual([
    '.claude/output-styles/a/style.md',
    '.claude/output-styles/b/style.md',
  ])
})

test('folder source into a directory target mirrors the whole tree', () => {
  writeSource('shared/.cursor/sandbox.json', '{}\n')
  writeSource('shared/.cursor/nested/rules.json', '{}\n')

  const result = plan([{ from: 'shared/.cursor/', to: '.cursor/' }])

  expect(result.diagnostics).toEqual([])
  expect(result.writes.map((w) => w.rootRelativePath).sort()).toEqual([
    '.cursor/nested/rules.json',
    '.cursor/sandbox.json',
  ])
})

test('a glob source with a file target is a hard error', () => {
  writeSource('shared/.claude/output-styles/x.md', 'x\n')

  const result = plan([
    {
      from: 'shared/.claude/output-styles/*.md',
      to: '.claude/output-styles.md',
    },
  ])

  expect(codes(result.diagnostics)).toEqual(['native-file-dir-to-file'])
  expect(result.writes).toEqual([])
})

test('a folder source with a file target is a hard error', () => {
  writeSource('shared/.cursor/sandbox.json', '{}\n')

  const result = plan([{ from: 'shared/.cursor/', to: '.cursor/sandbox.json' }])

  expect(codes(result.diagnostics)).toEqual(['native-file-dir-to-file'])
  expect(result.writes).toEqual([])
})

test('a brace-only `from` is treated as a literal path, not a brace expansion', () => {
  // Braces are NOT glob syntax here: `isGlobPattern` recognizes only `*`, so
  // `config.{a,b}.md` classifies as a literal filename (documented v1 behavior).
  // The sibling files `config.a.md`/`config.b.md` exist, but no literally-named
  // file does, so the entry is a missing-literal error — proving the braces were
  // never expanded to match those two files.
  writeSource('shared/.claude/config.a.md', 'a\n')
  writeSource('shared/.claude/config.b.md', 'b\n')

  const missing = plan([
    { from: 'shared/.claude/config.{a,b}.md', to: '.claude/' },
  ])

  expect(codes(missing.diagnostics)).toEqual(['native-file-source-missing'])
  expect(missing.writes).toEqual([])

  // And when a file with that exact literal name exists, it maps 1:1 to it —
  // still no expansion, just a plain file whose name happens to contain braces.
  writeSource('shared/.claude/config.{a,b}.md', 'literal\n')

  const literal = plan([
    { from: 'shared/.claude/config.{a,b}.md', to: '.claude/' },
  ])

  expect(literal.diagnostics).toEqual([])
  expect(literal.writes.map((w) => w.rootRelativePath)).toEqual([
    '.claude/config.{a,b}.md',
  ])
})

test('a missing literal source is a hard error', () => {
  const result = plan([
    { from: 'shared/.claude/statusline.sh', to: '.claude/statusline.sh' },
  ])

  expect(codes(result.diagnostics)).toEqual(['native-file-source-missing'])
  expect(result.writes).toEqual([])
})

test('a literal source that is a directory errors with a trailing-slash hint', () => {
  fs.mkdirSync(path.join(rootDir, 'shared/.cursor'), { recursive: true })

  const result = plan([{ from: 'shared/.cursor', to: '.cursor/sandbox.json' }])

  expect(codes(result.diagnostics)).toEqual(['native-file-source-is-dir'])
  expect(result.diagnostics[0].detail).toContain('shared/.cursor/')
  expect(result.writes).toEqual([])
})

test('a glob matching zero files warns and materializes nothing', () => {
  fs.mkdirSync(path.join(rootDir, 'shared/.claude'), { recursive: true })

  const result = plan([{ from: 'shared/.claude/*.sh', to: '.claude/' }])

  expect(codes(result.diagnostics)).toEqual(['native-file-source-empty-match'])
  expect(result.diagnostics[0].severity).toBe('warning')
  expect(result.writes).toEqual([])
})

test('an executable source produces an executable write and record', () => {
  writeSource('shared/.claude/statusline.sh', 'echo hi\n')
  fs.chmodSync(path.join(rootDir, 'shared/.claude/statusline.sh'), 0o755)

  const result = plan([
    { from: 'shared/.claude/statusline.sh', to: '.claude/statusline.sh' },
  ])

  expect(result.writes[0].executable).toBe(true)
  expect(result.desired[0].executable).toBe(true)
})

test('a non-executable text source is not marked executable', () => {
  writeSource('shared/.cursor/sandbox.json', '{}\n')
  fs.chmodSync(path.join(rootDir, 'shared/.cursor/sandbox.json'), 0o644)

  const result = plan([
    { from: 'shared/.cursor/sandbox.json', to: '.cursor/sandbox.json' },
  ])

  expect(result.writes[0].executable).toBe(false)
  expect(result.desired[0].executable).toBe(false)
})

test('a binary source is a diagnostic, not a crash', () => {
  const absolute = path.join(rootDir, 'shared/.cursor/blob.bin')
  fs.mkdirSync(path.dirname(absolute), { recursive: true })
  // Bytes that are not valid UTF-8.
  fs.writeFileSync(absolute, Buffer.from([0xff, 0xfe, 0x00, 0x80]))

  const result = plan([
    { from: 'shared/.cursor/blob.bin', to: '.cursor/blob.bin' },
  ])

  expect(codes(result.diagnostics)).toEqual(['native-file-source-binary'])
  expect(result.writes).toEqual([])
})

test('an owned-entry target is rejected', () => {
  writeSource('shared/mcp.json', '{}\n')

  const result = plan([{ from: 'shared/mcp.json', to: '.cursor/mcp.json' }])

  expect(codes(result.diagnostics)).toEqual(['native-file-target-rejected'])
  expect(result.diagnostics[0].summary).toContain('owned-entry')
  expect(result.writes).toEqual([])
})

test('a cross-read agent-dir target is rejected', () => {
  writeSource('shared/Explore.md', 'agent\n')

  const result = plan([
    { from: 'shared/Explore.md', to: '.claude/agents/Explore.md' },
  ])

  expect(codes(result.diagnostics)).toEqual(['native-file-target-rejected'])
  expect(result.diagnostics[0].summary).toContain('cross-read-agent-dir')
  expect(result.writes).toEqual([])
})

test('a non-harness target is rejected', () => {
  writeSource('shared/prettierrc', '{}\n')

  const result = plan([{ from: 'shared/prettierrc', to: '.prettierrc' }])

  expect(codes(result.diagnostics)).toEqual(['native-file-target-rejected'])
  expect(result.writes).toEqual([])
})

test('a reserved output target is rejected before attribution', () => {
  writeSource('shared/AGENTS.md', 'hi\n')

  const result = plan([{ from: 'shared/AGENTS.md', to: 'AGENTS.md' }])

  expect(codes(result.diagnostics)).toEqual(['native-file-target-reserved'])
  expect(result.writes).toEqual([])
})

test('two entries expanding to the same destination hard-error and drop both', () => {
  writeSource('a/statusline.sh', 'a\n')
  writeSource('b/statusline.sh', 'b\n')

  const result = plan([
    { from: 'a/statusline.sh', to: '.claude/statusline.sh' },
    { from: 'b/statusline.sh', to: '.claude/statusline.sh' },
  ])

  expect(codes(result.diagnostics)).toEqual(['native-file-expanded-collision'])
  expect(result.writes).toEqual([])
  expect(result.desired).toEqual([])
})

test('partial-directory shadowing across entries collides and hard-errors', () => {
  // A folder mapping and a file mapping whose target lands inside it expand to
  // the same destination — design-05's cross-layer partial-directory shadowing.
  writeSource('base/.cursor/sandbox.json', 'base\n')
  writeSource('child/sandbox.json', 'child\n')

  const result = plan([
    { from: 'base/.cursor/', to: '.cursor/' },
    { from: 'child/sandbox.json', to: '.cursor/sandbox.json' },
  ])

  expect(codes(result.diagnostics)).toEqual(['native-file-expanded-collision'])
  expect(result.writes).toEqual([])
})

test('the same source fanned to two distinct targets is allowed', () => {
  writeSource('shared/statusline.sh', 'echo hi\n')

  const result = plan([
    { from: 'shared/statusline.sh', to: '.claude/statusline.sh' },
    { from: 'shared/statusline.sh', to: '.cursor/statusline.sh' },
  ])

  expect(result.diagnostics).toEqual([])
  expect(result.writes.map((w) => w.rootRelativePath).sort()).toEqual([
    '.claude/statusline.sh',
    '.cursor/statusline.sh',
  ])
})

test('previousContentHash is wired from a matching prior record', () => {
  writeSource('shared/.claude/statusline.sh', 'new\n')

  const result = plan(
    [{ from: 'shared/.claude/statusline.sh', to: '.claude/statusline.sh' }],
    [
      {
        id: 'native-file:.claude/statusline.sh',
        path: '.claude/statusline.sh',
        kind: 'native-file',
        contentHash: hashText('old\n'),
        executable: false,
      },
    ],
  )

  expect(result.writes[0].previousContentHash).toBe(hashText('old\n'))
  expect(result.removals).toEqual([])
})

test('a prior record absent from the new desired set becomes a removal', () => {
  writeSource('shared/.claude/statusline.sh', 'echo hi\n')

  const result = plan(
    [{ from: 'shared/.claude/statusline.sh', to: '.claude/statusline.sh' }],
    [
      {
        id: 'native-file:.cursor/sandbox.json',
        path: '.cursor/sandbox.json',
        kind: 'native-file',
        contentHash: hashText('{}\n'),
        executable: false,
      },
    ],
  )

  expect(result.removals).toEqual([
    {
      rootRelativePath: '.cursor/sandbox.json',
      previousContentHash: hashText('{}\n'),
      prune: false,
    },
  ])
})

// --- fixedPrefix: matcher-output path-space (regression) ------------------

test('a ./-rooted glob expands and mirrors without throwing', () => {
  writeSource('src/a.md', 'a\n')
  writeSource('src/nested/b.md', 'b\n')

  const result = plan([{ from: './src/**/*.md', to: '.claude/out/' }])

  expect(result.diagnostics).toEqual([])
  expect(result.writes.map((w) => w.rootRelativePath).sort()).toEqual([
    '.claude/out/a.md',
    '.claude/out/nested/b.md',
  ])
})

test('a wildcard-bearing folder mirrors from the root prefix', () => {
  writeSource('packs-a/x.md', 'a\n')
  writeSource('packs-b/y.md', 'b\n')

  const result = plan([{ from: 'packs*/', to: '.claude/out/' }])

  expect(result.diagnostics).toEqual([])
  expect(result.writes.map((w) => w.rootRelativePath).sort()).toEqual([
    '.claude/out/packs-a/x.md',
    '.claude/out/packs-b/y.md',
  ])
})

test('a root-level glob (empty prefix) flattens matched files to the target dir', () => {
  writeSource('a.md', 'a\n')
  writeSource('b.md', 'b\n')

  const result = plan([{ from: '*.md', to: '.claude/out/' }])

  expect(result.diagnostics).toEqual([])
  expect(result.writes.map((w) => w.rootRelativePath).sort()).toEqual([
    '.claude/out/a.md',
    '.claude/out/b.md',
  ])
})

test('a mid-path wildcard mirrors the subtree below the fixed prefix', () => {
  writeSource('a/x/b.md', 'x\n')
  writeSource('a/y/b.md', 'y\n')

  const result = plan([{ from: 'a/*/b.md', to: '.claude/out/' }])

  expect(result.diagnostics).toEqual([])
  // Two same-named b.md in different source dirs land distinctly under the prefix.
  expect(result.writes.map((w) => w.rootRelativePath).sort()).toEqual([
    '.claude/out/x/b.md',
    '.claude/out/y/b.md',
  ])
})

test('a leading-wildcard segment yields an empty prefix and preserves the dir', () => {
  writeSource('foo1/x.md', '1\n')
  writeSource('foo2/x.md', '2\n')

  const result = plan([{ from: 'foo*/x.md', to: '.claude/out/' }])

  expect(result.diagnostics).toEqual([])
  expect(result.writes.map((w) => w.rootRelativePath).sort()).toEqual([
    '.claude/out/foo1/x.md',
    '.claude/out/foo2/x.md',
  ])
})

// --- filesystem-aware collision detection --------------------------------

test('targets differing only in case collide on a case-insensitive filesystem', () => {
  writeSource('a/Theme.md', 'a\n')
  writeSource('b/theme.md', 'b\n')

  const result = plan([
    { from: 'a/Theme.md', to: '.claude/Theme.md' },
    { from: 'b/theme.md', to: '.claude/theme.md' },
  ])

  // The expected behavior is derived from the actual root's case sensitivity, so
  // the assertion stays meaningful on both a case-insensitive (macOS default) and
  // a case-sensitive root.
  if (isCaseInsensitiveFilesystem(rootDir)) {
    expect(codes(result.diagnostics)).toEqual([
      'native-file-expanded-collision',
    ])
    expect(result.writes).toEqual([])
  } else {
    expect(result.diagnostics).toEqual([])
    expect(result.writes.map((w) => w.rootRelativePath).sort()).toEqual([
      '.claude/Theme.md',
      '.claude/theme.md',
    ])
  }
})

// --- reserved outputs ----------------------------------------------------

test('the source config file is a reserved output target', () => {
  writeSource('shared/agentplan.jsonc', '{}\n')

  const result = plan([
    { from: 'shared/agentplan.jsonc', to: 'agentplan.jsonc' },
  ])

  expect(codes(result.diagnostics)).toEqual(['native-file-target-reserved'])
  expect(result.writes).toEqual([])
})

test('a reserved target reached through a .. alias is still rejected', () => {
  writeSource('shared/AGENTS.md', 'hi\n')

  const result = plan([{ from: 'shared/AGENTS.md', to: '.claude/../AGENTS.md' }])

  expect(codes(result.diagnostics)).toEqual(['native-file-target-reserved'])
  expect(result.writes).toEqual([])
})

test('a target under the skills runtime root is a reserved output', () => {
  writeSource('shared/x.md', 'x\n')

  const result = plan([{ from: 'shared/x.md', to: '.agents/skills/x.md' }])

  expect(codes(result.diagnostics)).toEqual(['native-file-target-reserved'])
  expect(result.writes).toEqual([])
})

test('the sibling lock file is a reserved output target', () => {
  writeSource('shared/lock.json', '{}\n')

  const result = plan([{ from: 'shared/lock.json', to: 'agentplan.lock.json' }])

  expect(codes(result.diagnostics)).toEqual(['native-file-target-reserved'])
  expect(result.writes).toEqual([])
})
