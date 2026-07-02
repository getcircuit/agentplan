import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, expect, test } from 'vitest'

import { guardMaterializableSources } from './guard-materializable-sources.ts'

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
  instructions?: string[]
  skills?: { global?: string[]; scoped?: string[] }
  customAgents?: string[]
}

function guard(sources: Sources) {
  return guardMaterializableSources(root, { sources })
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

test('sourcing the generated AGENTS.md as an instruction is rejected', () => {
  expect(hasOverlap(guard({ instructions: ['AGENTS.md'] }))).toBe(true)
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
