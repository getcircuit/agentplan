import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, expect, test } from 'vitest'

import { materializeMcpArtifacts } from './materialize.ts'
import type { McpArtifact } from './materialize.ts'
import type { McpMaterializationPlan, McpTargetPlan } from './targets.ts'

// Synthetic coverage for one agent owning TWO mcp surfaces of the same kind.
// No real harness owns multiple mcp surfaces today, so this proves the
// surface-id-keyed materialize path works before a real multi-surface harness
// (Copilot) lands. It deliberately does not touch MCP_TARGETS or any real
// registry output: the two surfaces share a gate id (`copilot`) but carry
// distinct surface ids and artifact paths.

let rootDir = ''

beforeEach(() => {
  rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-multi-'))
})

afterEach(() => {
  fs.rmSync(rootDir, { force: true, recursive: true })
})

function targetPlan(
  overrides: Pick<McpTargetPlan, 'surfaceId' | 'rootRelativePath'> &
    Partial<McpTargetPlan>,
): McpTargetPlan {
  return {
    targetId: 'cursor',
    outputFamily: 'mcpServers',
    supportsDisabledEntries: false,
    preference: 'enabled',
    preferenceSource: 'explicit',
    status: 'write',
    reason: 'target-enabled',
    serverPlans: [],
    ...overrides,
  }
}

test('two mcp surfaces sharing one gate materialize independently by surface id', () => {
  // Both surfaces are gated by the same agent (`targetId: 'cursor'`) yet own
  // distinct surface ids and artifact paths, the shape a multi-surface harness
  // needs. A planner or materializer keyed by gate id would collapse them and
  // write only one file.
  const cliContent = '{"surface":"cli"}\n'
  const ideContent = '{"surface":"ide"}\n'

  const plan: McpMaterializationPlan = {
    orphanedArtifacts: [],
    targets: [
      targetPlan({ surfaceId: 'copilot.cliMcp', rootRelativePath: 'cli.json' }),
      targetPlan({
        surfaceId: 'copilot.ideMcp',
        rootRelativePath: 'ide/mcp.json',
      }),
    ],
  }

  const artifacts: McpArtifact[] = [
    {
      surfaceId: 'copilot.cliMcp',
      rootRelativePath: 'cli.json',
      content: cliContent,
      contentHash: 'cli-hash',
    },
    {
      surfaceId: 'copilot.ideMcp',
      rootRelativePath: 'ide/mcp.json',
      content: ideContent,
      contentHash: 'ide-hash',
    },
  ]

  materializeMcpArtifacts({ artifacts, plan, rootDir })

  expect(fs.readFileSync(path.join(rootDir, 'cli.json'), 'utf8')).toBe(
    cliContent,
  )
  expect(fs.readFileSync(path.join(rootDir, 'ide/mcp.json'), 'utf8')).toBe(
    ideContent,
  )
})

test('a surface gets the artifact matching its own surface id, not its gate id', () => {
  // The materializer looks each target's artifact up by surface id. Two
  // same-gate surfaces must not cross-wire: the cli surface must receive the
  // cli artifact even though both share `targetId: 'cursor'`.
  const plan: McpMaterializationPlan = {
    orphanedArtifacts: [],
    targets: [
      targetPlan({ surfaceId: 'copilot.cliMcp', rootRelativePath: 'cli.json' }),
      targetPlan({
        surfaceId: 'copilot.ideMcp',
        rootRelativePath: 'ide/mcp.json',
      }),
    ],
  }

  // Only the ide surface has an artifact; the cli surface has none. A gate-keyed
  // map would let the ide artifact satisfy the cli target by accident.
  const artifacts: McpArtifact[] = [
    {
      surfaceId: 'copilot.ideMcp',
      rootRelativePath: 'ide/mcp.json',
      content: '{"surface":"ide"}\n',
      contentHash: 'ide-hash',
    },
  ]

  materializeMcpArtifacts({ artifacts, plan, rootDir })

  expect(fs.existsSync(path.join(rootDir, 'cli.json'))).toBe(false)
  expect(fs.existsSync(path.join(rootDir, 'ide/mcp.json'))).toBe(true)
})
