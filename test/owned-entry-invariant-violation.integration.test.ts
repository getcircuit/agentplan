import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import { applyGenerateOutputs } from '../src/apply.ts'
import { generate } from '../src/generate.ts'
import type { AgentId } from '../src/agents/contract.ts'
import type { Lock } from '../src/lock.ts'

/**
 * End-to-end proof of the post-edit invariant (design-04 "Post-edit
 * invariant"): a buggy splicer that corrupts NON-MANAGED content must have its
 * whole surface declined before any bytes land — file untouched, entries
 * declined, nothing claimed in the lock — while every healthy surface in the
 * same run still applies.
 *
 * Seam: a vitest module mock of `createJsoncOwnedEntryStrategy`. The real
 * generate → applyGenerateOutputs pipeline runs unchanged (planner, executor,
 * ledger building are all the production paths); only the strategy factory is
 * intercepted, and only for the `servers` container key — unique to the
 * copilot surface (`.vscode/mcp.json`) — where the real `applyEntries` output
 * is additionally mangled at a non-managed sibling key (`sandbox`), exactly
 * what a splicer bug would do. The executor's invariant net must catch it: the
 * output parses and every scheduled edit landed, so ONLY the residue
 * comparison stands between the bug and corrupted user config.
 */
vi.mock('../src/artifacts/jsonc-strategy.ts', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../src/artifacts/jsonc-strategy.ts')>()

  return {
    ...actual,
    createJsoncOwnedEntryStrategy: (
      config: Parameters<typeof actual.createJsoncOwnedEntryStrategy>[0],
    ) => {
      const real = actual.createJsoncOwnedEntryStrategy(config)
      // Corrupt only the copilot surface (`['servers']` is its unique container
      // path); every other surface keeps the real strategy, so the same run
      // proves the decline is bounded to the buggy surface.
      if (config.containerPath[0] !== 'servers') return real

      return {
        ...real,
        applyEntries: (
          text: string,
          upserts: { name: string; value: unknown }[],
          removals: string[],
        ) => {
          const output = real.applyEntries(text, upserts, removals)
          // The bug: a parseable output whose scheduled edits all landed, but
          // with a non-managed sibling key rewritten. (The fixture below is
          // comment-free, so JSON.parse round-trips it.)
          const doc = JSON.parse(output) as Record<string, unknown>
          doc.sandbox = 'CORRUPTED-BY-SPLICER-BUG'
          return `${JSON.stringify(doc, null, 2)}\n`
        },
      }
    },
  }
})

let rootDir = ''

beforeEach(() => {
  rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-invariant-'))
})

afterEach(() => {
  fs.rmSync(rootDir, { force: true, recursive: true })
})

test('a splicer that mangles non-managed content is declined whole: file byte-identical, entries declined, nothing claimed', () => {
  const configPath = path.join(rootDir, 'agentplan.jsonc')
  fs.writeFileSync(
    configPath,
    `${JSON.stringify(
      {
        sources: { instructions: [] },
        targets: { claudeCode: 'enabled', copilot: 'enabled' },
        mcp: { linear: { url: 'https://linear.example' } },
      },
      null,
      2,
    )}\n`,
  )

  // A pre-existing user-owned .vscode/mcp.json with non-managed content
  // (sandbox + a user server), so the run takes the EDIT path (the invariant's
  // residue comparison), not birth.
  const vscodePath = path.join(rootDir, '.vscode', 'mcp.json')
  fs.mkdirSync(path.dirname(vscodePath), { recursive: true })
  const userFile = `${JSON.stringify(
    {
      sandbox: { network: 'restricted' },
      servers: {
        userServer: { type: 'stdio', command: 'python', args: ['srv.py'] },
      },
    },
    null,
    2,
  )}\n`
  fs.writeFileSync(vscodePath, userFile)

  // The run must not crash: generate plans normally (the corruption is a
  // write-time bug) and apply executes every surface.
  const result = generate({
    configPath,
    detectedTargets: new Set<AgentId>(['claudeCode', 'copilot']),
  })
  if (result.dryRun) throw new Error('expected a non-dry-run result')
  const applyResult = applyGenerateOutputs({
    configPath,
    result,
    skillOutputs: null,
  })

  // The corrupted surface was declined whole before any bytes landed: the
  // user's file is BYTE-identical to its pre-run content.
  expect(fs.readFileSync(vscodePath, 'utf8')).toBe(userFile)

  const copilotOutcome = applyResult.ownedEntryOutcomes.find(
    (outcome) => outcome.rootRelativePath === '.vscode/mcp.json',
  )
  expect(copilotOutcome?.fileResult).toBe('declined')
  expect(copilotOutcome?.entries).toEqual([
    { name: 'linear', result: 'declined', removed: false },
  ])

  // The lock claims nothing for the declined surface (outcome-aware lock)...
  const lock = JSON.parse(
    fs.readFileSync(path.join(rootDir, 'agentplan.lock.json'), 'utf8'),
  ) as Lock
  expect(
    lock.artifacts.some((entry) => entry.id === 'mcp-entries:copilot'),
  ).toBe(false)

  // ...while the healthy claudeCode surface in the SAME run applied normally:
  // the decline is bounded to the buggy surface, not the run.
  const mcpOutcome = applyResult.ownedEntryOutcomes.find(
    (outcome) => outcome.rootRelativePath === '.mcp.json',
  )
  expect(mcpOutcome?.fileResult).toBe('applied')
  expect(
    lock.artifacts.some((entry) => entry.id === 'mcp-entries:claudeCode'),
  ).toBe(true)
})
