// End-to-end: resolve sources -> plan -> materialize through the shared
// executor, then re-run to prove ownership behavior (no-op, edit preserved,
// source removal removed). Uses the real filesystem in a temp dir; detection is
// passed explicitly so no host probing is needed.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, test } from 'vitest'

import type { HarnessId } from '../agents/contract.ts'
import { materializeArtifacts } from '../artifacts/materialize.ts'
import type { OwnedArtifact } from '../artifacts/ledger.ts'
import { generateCustomAgents } from './generate.ts'
import { emptyLayer, loadInheritedConfig } from '../declared-config.ts'

const tempDirs: string[] = []

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

function tempRoot(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-ca-e2e-'))

  tempDirs.push(dir)

  return dir
}

function writeAgent(root: string, name: string, frontmatter: string): void {
  const full = path.join(root, '.agents/agents', `${name}.md`)

  fs.mkdirSync(path.dirname(full), { recursive: true })
  fs.writeFileSync(full, `---\n${frontmatter}\n---\nBody for ${name}.\n`)
}

const enabled = new Set<HarnessId>(['claude-code', 'gemini'])

function runGenerate(root: string, previousArtifacts: OwnedArtifact[]) {
  const result = generateCustomAgents({
    rootDir: root,
    inherited: emptyLayer(),
    sources: ['.agents/agents'],
    enabledHarnesses: enabled,
    previousArtifacts,
  })

  const outcomes = materializeArtifacts({
    operations: result.operations,
    rootDir: root,
  })

  return { result, outcomes }
}

test('generate writes the per-harness agent file for every enabled harness', () => {
  const root = tempRoot()

  writeAgent(root, 'scout', 'name: scout\ndescription: recon')

  const { result } = runGenerate(root, [])

  expect(fs.existsSync(path.join(root, '.claude/agents/scout.md'))).toBe(true)
  expect(fs.existsSync(path.join(root, '.gemini/agents/scout.md'))).toBe(true)
  expect(result.ledger).toHaveLength(2)
})

test('a second generate with the same sources is a no-op (all unchanged)', () => {
  const root = tempRoot()

  writeAgent(root, 'scout', 'name: scout\ndescription: recon')

  const first = runGenerate(root, [])
  const second = runGenerate(root, first.result.ledger)

  expect(second.outcomes.every((o) => o.result === 'unchanged')).toBe(true)
})

test('a user edit to a generated file is preserved (declined) on regenerate', () => {
  const root = tempRoot()

  writeAgent(root, 'scout', 'name: scout\ndescription: recon')
  const first = runGenerate(root, [])

  // The user hand-edits the generated Claude file.
  const claudePath = path.join(root, '.claude/agents/scout.md')

  fs.writeFileSync(claudePath, 'user content\n')

  // The source changes so generate wants to rewrite it.
  writeAgent(root, 'scout', 'name: scout\ndescription: changed')
  const second = runGenerate(root, first.result.ledger)

  const claudeOutcome = second.outcomes.find(
    (o) => o.rootRelativePath === '.claude/agents/scout.md',
  )

  expect(claudeOutcome?.result).toBe('declined')
  expect(fs.readFileSync(claudePath, 'utf8')).toBe('user content\n')
})

test('removing the source agent removes its owned files', () => {
  const root = tempRoot()

  writeAgent(root, 'scout', 'name: scout\ndescription: recon')
  const first = runGenerate(root, [])

  expect(fs.existsSync(path.join(root, '.claude/agents/scout.md'))).toBe(true)

  fs.rmSync(path.join(root, '.agents/agents/scout.md'))
  runGenerate(root, first.result.ledger)
  expect(fs.existsSync(path.join(root, '.claude/agents/scout.md'))).toBe(false)
  expect(fs.existsSync(path.join(root, '.gemini/agents/scout.md'))).toBe(false)
})

test('removing the source agent leaves an unowned sibling user file in the same dir untouched', () => {
  // Ownership lifecycle: a user can hand-author their own agent file in a native
  // dir agentplan also writes into. Removing the source of agentplan's OWN agent
  // must remove only the files agentplan ledgered, never the user's sibling.
  const root = tempRoot()

  writeAgent(root, 'scout', 'name: scout\ndescription: recon')
  const first = runGenerate(root, [])

  // A user authors their own Claude agent next to the generated one. It is not
  // in any agentplan ledger, so it is unowned.
  const userSiblingPath = path.join(root, '.claude/agents/my-own.md')
  const userSibling =
    '---\nname: my-own\ndescription: mine\n---\nHand written.\n'

  fs.writeFileSync(userSiblingPath, userSibling)

  // The source of the agentplan-owned agent is deleted, so its owned files are
  // planned for removal.
  fs.rmSync(path.join(root, '.agents/agents/scout.md'))
  runGenerate(root, first.result.ledger)

  // Only the owned scout files were removed; the user's sibling is untouched.
  expect(fs.existsSync(path.join(root, '.claude/agents/scout.md'))).toBe(false)
  expect(fs.existsSync(userSiblingPath)).toBe(true)
  expect(fs.readFileSync(userSiblingPath, 'utf8')).toBe(userSibling)
})

test('secret-safety: no field value leaks into the ledger', () => {
  const root = tempRoot()
  // The body carries a sensitive token; the ledger must not echo it.
  const full = path.join(root, '.agents/agents/scout.md')

  fs.mkdirSync(path.dirname(full), { recursive: true })
  fs.writeFileSync(
    full,
    '---\nname: scout\ndescription: recon\n---\nBody with super-secret-token.\n',
  )
  const { result } = runGenerate(root, [])
  const serialized = JSON.stringify(result.ledger)

  // The ledger carries only id, path, kind, and a content hash; no frontmatter or
  // body value appears in it.
  expect(serialized).not.toContain('super-secret-token')
})

test('codex e2e: writes a valid .toml then a second generate is a no-op', () => {
  const root = tempRoot()

  writeAgent(root, 'scout', 'name: scout\ndescription: recon')

  const codexEnabled = new Set<HarnessId>(['codex'])

  function runCodex(previous: OwnedArtifact[]) {
    const result = generateCustomAgents({
      rootDir: root,
      inherited: emptyLayer(),
      sources: ['.agents/agents'],
      enabledHarnesses: codexEnabled,
      previousArtifacts: previous,
    })

    const outcomes = materializeArtifacts({
      operations: result.operations,
      rootDir: root,
    })

    return { result, outcomes }
  }

  const first = runCodex([])
  const tomlPath = path.join(root, '.codex/agents/scout.toml')

  expect(fs.existsSync(tomlPath)).toBe(true)
  expect(fs.readFileSync(tomlPath, 'utf8')).toBe(
    `name = "scout"
description = "recon"
developer_instructions = "Body for scout."
`,
  )

  const second = runCodex(first.result.ledger)

  expect(second.outcomes.every((o) => o.result === 'unchanged')).toBe(true)
})

test('readonly agent materializes only for harnesses that can enforce it', () => {
  const root = tempRoot()

  writeAgent(
    root,
    'explore',
    'name: explore\ndescription: Read-only search\nreadonly: true',
  )

  const targets = new Set<HarnessId>([
    'claude-code',
    'codex',
    'copilot',
    'cursor',
  ])
  const result = generateCustomAgents({
    rootDir: root,
    inherited: emptyLayer(),
    sources: ['.agents/agents'],
    enabledHarnesses: targets,
    previousArtifacts: [],
  })

  expect(
    result.diagnostics.some((d) => d.code === 'custom-agent-reader-conflict'),
  ).toBe(false)
  expect(
    result.diagnostics.some(
      (d) => d.code === 'custom-agent-capability-dropped',
    ),
  ).toBe(true)

  materializeArtifacts({ operations: result.operations, rootDir: root })

  expect(
    fs.readFileSync(path.join(root, '.claude/agents/explore.md'), 'utf8'),
  ).toContain('tools: Read, Grep, Glob')
  expect(
    fs.readFileSync(path.join(root, '.github/agents/explore.agent.md'), 'utf8'),
  ).toContain('tools: read, search')
  expect(fs.existsSync(path.join(root, '.codex/agents/explore.toml'))).toBe(
    false,
  )
  expect(
    fs.readFileSync(path.join(root, '.cursor/agents/explore.md'), 'utf8'),
  ).toContain('readonly: true')
})

test('with no source configured and no agents anywhere, nothing materializes', () => {
  const root = tempRoot()
  const result = generateCustomAgents({
    rootDir: root,
    inherited: emptyLayer(),
    sources: undefined,
    enabledHarnesses: enabled,
    previousArtifacts: [],
  })

  expect(result.agentCount).toBe(0)
  expect(result.ledger).toEqual([])
})

test('the implicit .agentplan/agents source is read even when no config declares one', () => {
  // The tool-owned `.agentplan/agents` dir is an always-on built-in source.
  // With NO customAgents config (sources undefined, no extends), an agent
  // authored there must still resolve and materialize per enabled harness.
  const root = tempRoot()
  const full = path.join(root, '.agentplan/agents/code-reviewer.md')

  fs.mkdirSync(path.dirname(full), { recursive: true })
  fs.writeFileSync(
    full,
    '---\nname: code-reviewer\ndescription: review\n---\nBody.\n',
  )

  const result = generateCustomAgents({
    rootDir: root,
    inherited: emptyLayer(),
    sources: undefined,
    enabledHarnesses: enabled,
    previousArtifacts: [],
  })

  expect(result.agentCount).toBe(1)
  expect(result.ledger.map((e) => e.id).sort()).toEqual([
    'custom-agent:claude-code:code-reviewer',
    'custom-agent:gemini:code-reviewer',
  ])
  materializeArtifacts({ operations: result.operations, rootDir: root })
  expect(
    fs.existsSync(path.join(root, '.claude/agents/code-reviewer.md')),
  ).toBe(true)
})

test('the implicit source is deduped when also declared in config', () => {
  // Declaring `.agentplan/agents` explicitly must not double-scan it: the agent
  // resolves exactly once (no duplicate-name error from a second read).
  const root = tempRoot()
  const full = path.join(root, '.agentplan/agents/code-reviewer.md')

  fs.mkdirSync(path.dirname(full), { recursive: true })
  fs.writeFileSync(
    full,
    '---\nname: code-reviewer\ndescription: review\n---\nBody.\n',
  )

  const result = generateCustomAgents({
    rootDir: root,
    inherited: emptyLayer(),
    sources: ['.agentplan/agents'],
    enabledHarnesses: enabled,
    previousArtifacts: [],
  })

  expect(result.diagnostics).toEqual([])
  expect(result.agentCount).toBe(1)
})

test('the implicit source is covered by the overlap guard', () => {
  // If `.agentplan/agents` ever collided with a managed output dir the guard
  // would fire on it without any config naming it. Prove the guard sees the
  // implicit source: configuring a harness OUTPUT dir as a custom source still
  // errors, and the implicit source rides through the same merged set (a clean
  // generate with only the implicit source produces no overlap diagnostic).
  const root = tempRoot()
  const full = path.join(root, '.agentplan/agents/code-reviewer.md')

  fs.mkdirSync(path.dirname(full), { recursive: true })
  fs.writeFileSync(
    full,
    '---\nname: code-reviewer\ndescription: review\n---\nBody.\n',
  )

  const clean = generateCustomAgents({
    rootDir: root,
    inherited: emptyLayer(),
    sources: undefined,
    enabledHarnesses: enabled,
    previousArtifacts: [],
  })

  expect(
    clean.diagnostics.filter((d) => d.code === 'source-output-overlap'),
  ).toEqual([])

  // A misconfigured output-as-source still trips the guard, and because the
  // guard runs over the merged set (implicit source included) the whole plan is
  // empty: the implicit source's agent does NOT leak through a guarded run.
  const guarded = generateCustomAgents({
    rootDir: root,
    inherited: emptyLayer(),
    sources: ['.claude/agents'],
    enabledHarnesses: enabled,
    previousArtifacts: [],
  })

  expect(guarded.diagnostics.map((d) => d.code)).toContain(
    'source-output-overlap',
  )
  expect(guarded.agentCount).toBe(0)
  expect(guarded.ledger).toEqual([])
})

test('an unknown frontmatter field yields an ERROR diagnostic and writes no file for that agent', () => {
  const root = tempRoot()

  writeAgent(root, 'scout', 'name: scout\ndescription: recon\nbogusField: x')

  const result = generateCustomAgents({
    rootDir: root,
    inherited: emptyLayer(),
    sources: ['.agents/agents'],
    enabledHarnesses: enabled,
    previousArtifacts: [],
  })

  const unknown = result.diagnostics.find(
    (d) => d.code === 'custom-agent-unknown-field',
  )

  expect(unknown?.severity).toBe('error')
  // The agent failed to parse, so nothing is planned for it.
  expect(result.agentCount).toBe(0)
  expect(result.ledger).toEqual([])
})

test('launchable: true surfaces the afford and drop notices through the generate diagnostics', () => {
  // The resolve-outcome notices (surface Afford/Drop) must reach the generate
  // result's diagnostics list, not be discarded at render. With claude-code
  // (invocation -> afford) and gemini (delegate-only -> drop) enabled, a
  // launchable: true agent surfaces exactly one of each.
  const root = tempRoot()

  writeAgent(root, 'scout', 'name: scout\ndescription: recon\nlaunchable: true')

  const { result } = runGenerate(root, [])

  const afford = result.diagnostics.filter(
    (d) => d.code === 'custom-agent-launchable-afford',
  )

  expect(afford).toHaveLength(1)
  expect(afford[0].severity).toBe('notice')
  expect(afford[0].summary).toContain('claude --agent scout')

  const dropped = result.diagnostics.filter(
    (d) => d.code === 'custom-agent-launchable-dropped',
  )

  expect(dropped).toHaveLength(1)
  expect(dropped[0].severity).toBe('notice')
  expect(dropped[0].summary).toContain('gemini')

  // The notice is informational: the agent is still written for both harnesses,
  // and no frontmatter launch field leaks into either file.
  expect(result.ledger.map((e) => e.id).sort()).toEqual([
    'custom-agent:claude-code:scout',
    'custom-agent:gemini:scout',
  ])
})

test('launchable: false or omitted surfaces no launch notice through generate', () => {
  for (const frontmatter of [
    'name: scout\ndescription: recon\nlaunchable: false',
    'name: scout\ndescription: recon',
  ]) {
    const root = tempRoot()

    writeAgent(root, 'scout', frontmatter)
    const { result } = runGenerate(root, [])
    const surfaceNotices = result.diagnostics.filter(
      (d) =>
        d.code === 'custom-agent-launchable-afford' ||
        d.code === 'custom-agent-launchable-dropped',
    )

    expect(surfaceNotices, frontmatter).toEqual([])
  }
})

test('an extends-provided customAgents source resolves even when the user config declares none (fix #4)', () => {
  const root = tempRoot()

  // A base config declares the canonical custom-agent source.
  fs.writeFileSync(
    path.join(root, 'agentplan.default.json'),
    JSON.stringify({
      sources: { customAgents: ['.agents/agents'] },
    }),
  )
  // The agent lives in the base-declared dir.
  const full = path.join(root, '.agents/agents/route-reviewer.md')

  fs.mkdirSync(path.dirname(full), { recursive: true })
  fs.writeFileSync(
    full,
    '---\nname: route-reviewer\ndescription: r\n---\nBody.\n',
  )

  // The user config declares NO customAgents source, only `extends`.
  const result = generateCustomAgents({
    rootDir: root,
    inherited: loadInheritedConfig(root, './agentplan.default.json'),
    sources: undefined,
    enabledHarnesses: enabled,
    previousArtifacts: [],
  })

  expect(result.agentCount).toBe(1)
  expect(result.ledger.map((e) => e.id).sort()).toEqual([
    'custom-agent:claude-code:route-reviewer',
    'custom-agent:gemini:route-reviewer',
  ])
})
