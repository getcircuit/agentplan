import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, expect, test } from 'vitest'

import { guardMaterializableSources } from './guard-materializable-sources.ts'
import { emptyLayer } from './declared-config.ts'

// The guard reads a user config's declared sources and rejects any that overlap
// a path agentplan materializes (a harness bridge dir, a custom-agent output
// dir, an instruction/MCP output file). The one exemption is the universal
// skills root `.agents/skills`, which harness bridges symlink INTO and which is
// therefore a legitimate source. These lock in both directions so the guard
// can neither silently pass a dangerous config nor false-positive a valid one.

let root: string

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'agentplan-guard-'))
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

type Sources = {
  instructions?: unknown[]
  skills?: { global?: string[]; scoped?: string[] }
  customAgents?: string[]
}

function guard(sources: Sources) {
  return guardMaterializableSources(root, { sources }, emptyLayer())
}

function hasOverlap(diagnostics: ReturnType<typeof guard>): boolean {
  return diagnostics.some((d) => d.code === 'source-output-overlap')
}

test('a Claude Code skills bridge (.claude/skills) as a skills source is rejected', () => {
  expect(hasOverlap(guard({ skills: { global: ['.claude/skills'] } }))).toBe(
    true,
  )
})

test('a Junie skills bridge (.junie/skills) as a skills source is rejected', () => {
  expect(hasOverlap(guard({ skills: { global: ['.junie/skills'] } }))).toBe(
    true,
  )
})

test('the universal .agents/skills root as a skills source is exempt', () => {
  expect(guard({ skills: { global: ['.agents/skills'] } })).toEqual([])
})

test('a path nested under the universal .agents/skills root is exempt', () => {
  expect(guard({ skills: { global: ['.agents/skills/mine'] } })).toEqual([])
})

test.each(['outside', '..outside'])(
  'a source under .agents/skills/%s that links back to the workspace root is rejected',
  (name) => {
    writeFileSync(path.join(root, 'AGENTS.md'), '# generated\n')
    mkdirSync(path.join(root, '.agents/skills'), { recursive: true })
    symlinkSync(root, path.join(root, '.agents/skills', name))

    expect(
      hasOverlap(guard({ instructions: [`.agents/skills/${name}/AGENTS.md`] })),
    ).toBe(true)
  },
)

test('a custom-agent output dir (.claude/agents) as a custom-agent source is rejected', () => {
  expect(hasOverlap(guard({ customAgents: ['.claude/agents'] }))).toBe(true)
})

// Custom-agent sources can now be a file glob. A file glob reaching INTO a
// managed output dir must still be caught — the dir-only candidate misses it
// (it filters glob matches to directories), so a literal-path candidate covers
// it as "output contains source".
test('a custom-agent file glob into an output dir (.claude/agents/*.md) is rejected', () => {
  expect(hasOverlap(guard({ customAgents: ['.claude/agents/*.md'] }))).toBe(
    true,
  )
})

test('a custom-agent file glob outside every output (.agents/*.md) is not a false positive', () => {
  expect(guard({ customAgents: ['.agents/*.md'] })).toEqual([])
})

// HIGH regression: the guard compares a glob source's RESOLVED matches, not the
// literal pattern string, so a wildcard that resolves onto a managed output file
// (here CLAUDE.md, an instruction bridge output) is caught even though the
// pattern `*.md` does not lexically contain `CLAUDE.md`.
test('a custom-agent glob resolving onto a managed output file is rejected', () => {
  writeFileSync(path.join(root, 'CLAUDE.md'), '# managed\n')

  expect(hasOverlap(guard({ customAgents: ['*.md'] }))).toBe(true)
})

// Holistic regression: the guard flags an output a glob source WOULD read even
// before that output exists (here no CLAUDE.md/AGENTS.md on disk yet), so a
// `*.md` custom-agent source is rejected on the FIRST run — not silently passed
// until generation materializes AGENTS.md and the next run trips over it.
test('a custom-agent glob that would read a not-yet-created output is rejected', () => {
  // No managed output files on disk; `*.md` still matches the AGENTS.md /
  // CLAUDE.md / GEMINI.md paths agentplan will materialize.
  expect(hasOverlap(guard({ customAgents: ['*.md'] }))).toBe(true)
})

// The pre-emptive check uses resolution rules, so a wildcard that skips dot-dirs
// (and therefore never reads a bridge output under one) is NOT a false positive.
test('a **/*.md custom-agent source is not a false positive', () => {
  expect(guard({ customAgents: ['**/*.md'] })).toEqual([])
})

test('sourcing the generated AGENTS.md as an instruction is rejected', () => {
  expect(hasOverlap(guard({ instructions: ['AGENTS.md'] }))).toBe(true)
})

test('targeting the generated AGENTS.md as an instruction is still rejected', () => {
  expect(
    hasOverlap(
      guard({
        instructions: [{ include: 'AGENTS.md', harnesses: ['claude-code'] }],
      }),
    ),
  ).toBe(true)
})

test('targeting a dedicated instruction bridge as its own source is rejected', () => {
  expect(
    hasOverlap(
      guard({
        instructions: [{ include: 'CLAUDE.md', harnesses: ['claude-code'] }],
      }),
    ),
  ).toBe(true)
})

test('a bridge-only instruction glob that would read managed bridges is rejected before they exist', () => {
  expect(
    hasOverlap(
      guard({
        instructions: [{ include: '*.md', harnesses: ['claude-code'] }],
      }),
    ),
  ).toBe(true)
})

test('exclusions cannot permit reading a managed instruction as a source', () => {
  expect(
    hasOverlap(
      guard({
        instructions: [
          { include: ['*.md'] },
          { exclude: ['AGENTS.md', 'CLAUDE.md'] },
        ],
      }),
    ),
  ).toBe(true)
})

test('the overlap check uses the same normalized path as instruction resolution', () => {
  const nested = path.join(root, 'other/nested')
  mkdirSync(nested, { recursive: true })
  symlinkSync(nested, path.join(root, 'linked'))
  writeFileSync(path.join(root, 'other/AGENTS.md'), '# unrelated')

  expect(
    hasOverlap(guard({ instructions: [`${root}/linked/../AGENTS.md`] })),
  ).toBe(true)
})

test('a targeted instruction glob that reads an existing managed bridge remains rejected', () => {
  writeFileSync(path.join(root, 'CLAUDE.md'), '# managed\n')

  expect(
    hasOverlap(
      guard({
        instructions: [{ include: '*.md', harnesses: ['claude-code'] }],
      }),
    ),
  ).toBe(true)
})

test('an absolute targeted instruction glob that would read managed bridges is rejected', () => {
  expect(
    hasOverlap(
      guard({
        instructions: [
          { include: path.join(root, '*.md'), harnesses: ['claude-code'] },
        ],
      }),
    ),
  ).toBe(true)
})

test('a bridge-only instruction glob that would read a harness-file output is rejected before it exists', () => {
  const diagnostics = guardMaterializableSources(
    root,
    {
      sources: {
        instructions: [{ include: '.claude/*.md', harnesses: ['claude-code'] }],
        harnessFiles: [{ from: 'source.md', to: '.claude/generated.md' }],
      },
    },
    emptyLayer(),
  )

  expect(diagnostics.some((d) => d.code === 'source-output-overlap')).toBe(true)
})

test('a harness-file glob that would read the generated AGENTS.md is rejected', () => {
  const diagnostics = guardMaterializableSources(
    root,
    {
      sources: {
        instructions: ['AGENTS.base.md'],
        harnessFiles: [{ from: '*.md', to: '.claude/docs/' }],
      },
    },
    emptyLayer(),
  )

  expect(
    diagnostics.some(
      (d) =>
        d.code === 'source-output-overlap' &&
        d.summary.includes('sources.harnessFiles: *.md') &&
        d.summary.includes('AGENTS.md'),
    ),
  ).toBe(true)
})

test('a harness-file glob outside every output is not a false positive', () => {
  expect(
    guardMaterializableSources(
      root,
      {
        sources: {
          instructions: ['AGENTS.base.md'],
          harnessFiles: [{ from: 'base/styles/**/*.md', to: '.claude/docs/' }],
        },
      },
      emptyLayer(),
    ),
  ).toEqual([])
})

test('a root-level instruction file glob (AGENTS.*.md) is not a false positive', () => {
  expect(guard({ instructions: ['AGENTS.base.md', 'AGENTS.*.md'] })).toEqual([])
})

test('the default-shaped config (universal skills + AGENTS globs) is clean', () => {
  expect(
    guard({
      instructions: ['AGENTS.base.md', 'AGENTS.*.md'],
      skills: { global: ['.agents/skills'], scoped: [] },
      customAgents: [],
    }),
  ).toEqual([])
})

test('a fully disjoint config produces no overlap diagnostics', () => {
  expect(
    guard({
      instructions: ['AGENTS.base.md'],
      skills: { global: ['skills'], scoped: [] },
      customAgents: ['agents'],
    }),
  ).toEqual([])
})

// A settings fragment that IS its own target
// (`from == to`) is rejected pre-read. Otherwise the executor's semantic
// self-heal would re-adopt a user's drifted owned key as an agentplan claim.
test('a settings entry whose from equals its to is rejected as an overlap', () => {
  const diagnostics = guardMaterializableSources(
    root,
    {
      sources: {
        settings: [
          { from: 'opencode.json', to: 'opencode.json', keys: ['theme'] },
        ],
      },
    },
    emptyLayer(),
  )

  expect(diagnostics.some((d) => d.code === 'source-output-overlap')).toBe(true)
})

// The same from==to caught across a path-alias spelling, since both resolve to
// one absolute path before comparison.
test('a settings entry from==to is rejected even when the to is spelled differently', () => {
  const diagnostics = guardMaterializableSources(
    root,
    {
      sources: {
        settings: [
          { from: 'opencode.json', to: './opencode.json', keys: ['theme'] },
        ],
      },
    },
    emptyLayer(),
  )

  expect(diagnostics.some((d) => d.code === 'source-output-overlap')).toBe(true)
})

test('a settings entry with a disjoint fragment and target is clean', () => {
  const diagnostics = guardMaterializableSources(
    root,
    {
      sources: {
        settings: [
          {
            from: 'base/opencode.keys.json',
            to: 'opencode.json',
            keys: ['theme'],
          },
        ],
      },
    },
    emptyLayer(),
  )

  expect(diagnostics).toEqual([])
})
