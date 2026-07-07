import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, expect, test } from 'vitest'

import { materializeMcpArtifacts } from './materialize.ts'
import { buildMcpMaterializationPlan } from './targets.ts'

// Every MCP surface is owned-entries now (design-04), so the whole-file plan's
// `targets` channel is permanently empty: no write, update, or per-target
// removal operation is ever produced from it, and those artifacts are spliced
// per entry by the owned-entry executor instead (src/artifacts/owned-entry.ts,
// test/owned-entry-*.integration.test.ts). The ONE channel of this executor
// that still has a production caller is `orphanedArtifacts`: a lock-owned file
// recorded under a surface id that is no longer registered (retired in a past
// agentplan version) is removed with the same hash-proof and prune semantics.
// These tests pin that surviving channel; the generic decline/prune/vanish
// executor mechanics are covered in src/artifacts/materialize.test.ts.

let rootDir = ''

beforeEach(() => {
  rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-mcp-'))
})

afterEach(() => {
  fs.rmSync(rootDir, { force: true, recursive: true })
})

test('does not remove an artifact that changed after planning', () => {
  // The touch-time proof re-check, through the surviving orphan channel: the
  // plan records the hash of the retired surface's file, the user edits it
  // before the executor runs, and the removal is declined (reported so the
  // generate report can say what happened, not what was planned).
  const previousContent = '{"mcpServers":{}}\n'
  const editedContent = '{"theme":"manual"}\n'
  const relPath = '.retired/mcp.json'
  const artifactPath = path.join(rootDir, relPath)

  fs.mkdirSync(path.dirname(artifactPath), { recursive: true })
  fs.writeFileSync(artifactPath, previousContent)

  const plan = buildMcpMaterializationPlan(
    { servers: {} },
    {},
    {
      orphanedArtifacts: [
        {
          targetId: 'retiredSurface',
          artifactPath: relPath,
          contentHash: hashText(previousContent),
        },
      ],
    },
  )

  fs.writeFileSync(artifactPath, editedContent)

  const outcomes = materializeMcpArtifacts({ artifacts: [], plan, rootDir })

  expect(fs.readFileSync(artifactPath, 'utf8')).toBe(editedContent)
  expect(outcomes).toEqual([
    {
      rootRelativePath: relPath,
      operation: 'remove',
      result: 'declined',
    },
  ])
})

test('tolerates an artifact that vanished between planning and removal', () => {
  const previousContent = '{"mcpServers":{}}\n'
  const relPath = '.retired/mcp.json'
  const artifactPath = path.join(rootDir, relPath)

  fs.mkdirSync(path.dirname(artifactPath), { recursive: true })
  fs.writeFileSync(artifactPath, previousContent)

  const plan = buildMcpMaterializationPlan(
    { servers: {} },
    {},
    {
      orphanedArtifacts: [
        {
          targetId: 'retiredSurface',
          artifactPath: relPath,
          contentHash: hashText(previousContent),
        },
      ],
    },
  )

  fs.unlinkSync(artifactPath)

  expect(() =>
    materializeMcpArtifacts({ artifacts: [], plan, rootDir }),
  ).not.toThrow()
  expect(fs.existsSync(artifactPath)).toBe(false)
})

test('never writes an MCP artifact: the whole-file write channel has no plan targets', () => {
  // Desired artifact content used to flow into `.cursor/mcp.json` (and every
  // other MCP file) through plan.targets write/update operations. With every
  // surface owned-entries, the plan carries zero targets, so even a caller
  // passing a fully-formed desired artifact produces NO operation: nothing is
  // written, nothing is reported, and an existing user file is untouched.
  // Whole-file MCP writes are gone by construction, not by executor mercy.
  const userContent = '{"theme":"manual"}\n'
  const desiredContent = '{"mcpServers":{"docs":{"command":"node2"}}}\n'
  const artifactPath = path.join(rootDir, '.cursor/mcp.json')

  fs.mkdirSync(path.dirname(artifactPath), { recursive: true })
  fs.writeFileSync(artifactPath, userContent)

  const plan = buildMcpMaterializationPlan(
    {
      servers: {
        docs: {
          type: 'local',
          enabled: true,
          command: 'node',
          args: [],
        },
      },
    },
    { cursor: 'enabled' },
    {
      desiredArtifacts: { cursor: { contentHash: hashText(desiredContent) } },
      existingArtifacts: {
        '.cursor/mcp.json': { contentHash: hashText(userContent) },
      },
    },
  )

  const outcomes = materializeMcpArtifacts({
    artifacts: [
      {
        surfaceId: 'cursor',
        rootRelativePath: '.cursor/mcp.json',
        content: desiredContent,
        contentHash: hashText(desiredContent),
      },
    ],
    plan,
    rootDir,
  })

  expect(outcomes).toEqual([])
  expect(fs.readFileSync(artifactPath, 'utf8')).toBe(userContent)
})

// Removal and empty-directory pruning are path-shape-agnostic: a lock-owned
// orphan at any recorded path — flat or nested — is removed and leaves no
// orphan directories behind.
test('removes lock-owned orphaned artifacts and prunes empty directories at flat and nested paths', () => {
  for (const relPath of [
    'retired-mcp.json',
    '.retired/config.toml',
    '.retired/mcp/mcp.json',
  ]) {
    const artifactPath = path.join(rootDir, relPath)
    const content = `{"path":"${relPath}"}\n`

    fs.mkdirSync(path.dirname(artifactPath), { recursive: true })
    fs.writeFileSync(artifactPath, content)

    const plan = buildMcpMaterializationPlan(
      { servers: {} },
      {},
      {
        orphanedArtifacts: [
          {
            targetId: 'retiredSurface',
            artifactPath: relPath,
            contentHash: hashText(content),
          },
        ],
      },
    )

    materializeMcpArtifacts({ artifacts: [], plan, rootDir })

    expect(fs.existsSync(artifactPath)).toBe(false)
    const topSegment = relPath.split(path.sep)[0]

    if (topSegment !== relPath) {
      expect(fs.existsSync(path.join(rootDir, topSegment))).toBe(false)
    }
  }
})

test('pruning stops at a parent directory the target does not own', () => {
  const relPath = '.retired/mcp/mcp.json'
  const artifactPath = path.join(rootDir, relPath)
  const siblingPath = path.join(rootDir, '.retired/guidelines.md')
  const content = '{"target":"retiredSurface"}\n'

  fs.mkdirSync(path.dirname(artifactPath), { recursive: true })
  fs.writeFileSync(artifactPath, content)
  fs.writeFileSync(siblingPath, 'harness bridge')

  const plan = buildMcpMaterializationPlan(
    { servers: {} },
    {},
    {
      orphanedArtifacts: [
        {
          targetId: 'retiredSurface',
          artifactPath: relPath,
          contentHash: hashText(content),
        },
      ],
    },
  )

  materializeMcpArtifacts({ artifacts: [], plan, rootDir })

  expect(fs.existsSync(artifactPath)).toBe(false)
  expect(fs.existsSync(path.join(rootDir, '.retired/mcp'))).toBe(false)
  // `.retired/` still holds an unrelated file, so pruning leaves it untouched.
  expect(fs.existsSync(path.join(rootDir, '.retired'))).toBe(true)
  expect(fs.existsSync(siblingPath)).toBe(true)
})

test('removes a lock-owned artifact left at a relocated path', () => {
  const oldRelPath = '.old-location/mcp.json'
  const oldPath = path.join(rootDir, oldRelPath)
  const content = '{"relocated":true}\n'

  fs.mkdirSync(path.dirname(oldPath), { recursive: true })
  fs.writeFileSync(oldPath, content)

  const plan = buildMcpMaterializationPlan(
    { servers: {} },
    {},
    {
      orphanedArtifacts: [
        {
          targetId: 'retiredSurface',
          artifactPath: oldRelPath,
          contentHash: hashText(content),
        },
      ],
    },
  )

  materializeMcpArtifacts({ artifacts: [], plan, rootDir })

  expect(fs.existsSync(oldPath)).toBe(false)
  expect(fs.existsSync(path.join(rootDir, '.old-location'))).toBe(false)
})

test('preserves a user-modified artifact at a relocated path', () => {
  const oldRelPath = '.old-location/mcp.json'
  const oldPath = path.join(rootDir, oldRelPath)

  fs.mkdirSync(path.dirname(oldPath), { recursive: true })
  fs.writeFileSync(oldPath, '{"user":"edit"}\n')

  const plan = buildMcpMaterializationPlan(
    { servers: {} },
    {},
    {
      orphanedArtifacts: [
        {
          targetId: 'retiredSurface',
          artifactPath: oldRelPath,
          contentHash: 'a-hash-that-no-longer-matches',
        },
      ],
    },
  )

  materializeMcpArtifacts({ artifacts: [], plan, rootDir })

  // Not lock-owned anymore (hash differs) — left untouched.
  expect(fs.existsSync(oldPath)).toBe(true)
})

function hashText(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex')
}
