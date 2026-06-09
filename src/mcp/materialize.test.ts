import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, expect, test } from 'vitest'

import { materializeMcpArtifacts } from './materialize.ts'
import { MCP_TARGETS, buildMcpMaterializationPlan } from './targets.ts'

let rootDir = ''

beforeEach(() => {
  rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-mcp-'))
})

afterEach(() => {
  fs.rmSync(rootDir, { force: true, recursive: true })
})

test('does not remove an artifact that changed after planning', () => {
  const previousContent = '{"mcp":{}}\n'
  const editedContent = '{"theme":"manual"}\n'
  const artifactPath = path.join(rootDir, 'opencode.json')
  fs.writeFileSync(artifactPath, previousContent)

  const plan = buildMcpMaterializationPlan(
    { targets: {}, servers: {} },
    {
      existingArtifacts: {
        'opencode.json': { contentHash: hashText(previousContent) },
      },
      previousTargets: [
        {
          targetId: 'opencode',
          artifactPath: 'opencode.json',
          contentHash: hashText(previousContent),
        },
      ],
    },
  )
  fs.writeFileSync(artifactPath, editedContent)

  const outcomes = materializeMcpArtifacts({ artifacts: [], plan, rootDir })

  expect(fs.readFileSync(artifactPath, 'utf8')).toBe(editedContent)
  // The executor reports the decline so the generate report can say what
  // happened (preserved) instead of what was planned (removed).
  expect(outcomes).toEqual([
    {
      rootRelativePath: 'opencode.json',
      operation: 'remove',
      result: 'declined',
    },
  ])
})

test('tolerates an artifact that vanished between planning and removal', () => {
  const previousContent = '{"mcp":{}}\n'
  const artifactPath = path.join(rootDir, 'opencode.json')
  fs.writeFileSync(artifactPath, previousContent)

  const plan = buildMcpMaterializationPlan(
    { targets: {}, servers: {} },
    {
      existingArtifacts: {
        'opencode.json': { contentHash: hashText(previousContent) },
      },
      previousTargets: [
        {
          targetId: 'opencode',
          artifactPath: 'opencode.json',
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

test('does not update an artifact that changed after planning', () => {
  const previousContent = '{"mcp":{"docs":{"enabled":false}}}\n'
  const editedContent = '{"theme":"manual"}\n'
  const desiredContent = '{"mcp":{"docs":{"enabled":true}}}\n'
  const artifactPath = path.join(rootDir, 'opencode.json')
  fs.writeFileSync(artifactPath, previousContent)

  const plan = buildMcpMaterializationPlan(
    {
      targets: {},
      servers: {
        docs: {
          type: 'local',
          enabled: true,
          command: 'node',
          args: [],
        },
      },
    },
    {
      desiredArtifacts: { opencode: { contentHash: hashText(desiredContent) } },
      existingArtifacts: {
        'opencode.json': { contentHash: hashText(previousContent) },
      },
      previousTargets: [
        {
          targetId: 'opencode',
          artifactPath: 'opencode.json',
          contentHash: hashText(previousContent),
        },
      ],
    },
  )
  fs.writeFileSync(artifactPath, editedContent)

  materializeMcpArtifacts({
    artifacts: [
      {
        targetId: 'opencode',
        rootRelativePath: 'opencode.json',
        content: desiredContent,
        contentHash: hashText(desiredContent),
      },
    ],
    plan,
    rootDir,
  })

  expect(fs.readFileSync(artifactPath, 'utf8')).toBe(editedContent)
})

// Removal and empty-directory pruning are harness-agnostic: every supported
// target goes through the same materialize loop, so a lock-owned artifact at any
// path — flat (opencode.json, .mcp.json) or nested (.codex/, .cursor/, .junie/mcp/)
// — is removed and leaves no orphan directories behind.
test('removes lock-owned artifacts and prunes empty directories for every supported target', () => {
  for (const target of Object.values(MCP_TARGETS)) {
    const relPath = target.rootRelativePath
    const artifactPath = path.join(rootDir, relPath)
    const content = `{"target":"${target.targetId}"}\n`
    fs.mkdirSync(path.dirname(artifactPath), { recursive: true })
    fs.writeFileSync(artifactPath, content)

    const plan = buildMcpMaterializationPlan(
      { targets: {}, servers: {} },
      {
        existingArtifacts: { [relPath]: { contentHash: hashText(content) } },
        previousTargets: [
          {
            targetId: target.targetId,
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
  const relPath = '.junie/mcp/mcp.json'
  const artifactPath = path.join(rootDir, relPath)
  const siblingPath = path.join(rootDir, '.junie/guidelines.md')
  const content = '{"target":"junie"}\n'
  fs.mkdirSync(path.dirname(artifactPath), { recursive: true })
  fs.writeFileSync(artifactPath, content)
  fs.writeFileSync(siblingPath, 'harness bridge')

  const plan = buildMcpMaterializationPlan(
    { targets: {}, servers: {} },
    {
      existingArtifacts: { [relPath]: { contentHash: hashText(content) } },
      previousTargets: [
        {
          targetId: 'junie',
          artifactPath: relPath,
          contentHash: hashText(content),
        },
      ],
    },
  )

  materializeMcpArtifacts({ artifacts: [], plan, rootDir })

  expect(fs.existsSync(artifactPath)).toBe(false)
  expect(fs.existsSync(path.join(rootDir, '.junie/mcp'))).toBe(false)
  // `.junie/` still holds an unrelated file, so pruning leaves it untouched.
  expect(fs.existsSync(path.join(rootDir, '.junie'))).toBe(true)
  expect(fs.existsSync(siblingPath)).toBe(true)
})

test('removes a lock-owned artifact left at a relocated path', () => {
  const oldRelPath = '.old-location/mcp.json'
  const oldPath = path.join(rootDir, oldRelPath)
  const content = '{"relocated":true}\n'
  fs.mkdirSync(path.dirname(oldPath), { recursive: true })
  fs.writeFileSync(oldPath, content)

  const plan = buildMcpMaterializationPlan(
    { targets: {}, servers: {} },
    {
      orphanedArtifacts: [
        {
          targetId: 'junie',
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
    { targets: {}, servers: {} },
    {
      orphanedArtifacts: [
        {
          targetId: 'junie',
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
