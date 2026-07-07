import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, expect, test } from 'vitest'

import { planMcpOrphanRemovals } from './materialize.ts'
import { OWNED_ENTRY_SURFACE_PATHS } from './owned-entry-surfaces.ts'
import { materializeArtifacts } from '../artifacts/materialize.ts'
import type { ArtifactOutcome } from '../artifacts/materialize.ts'
import type { ArtifactLedgerRecord } from '../artifacts/ledger.ts'

// Every MCP surface is owned-entries now (design-04): artifacts are spliced per
// entry by the owned-entry executor (src/artifacts/owned-entry.ts,
// test/owned-entry-*.integration.test.ts). The ONE whole-file MCP channel with a
// production caller is orphan cleanup: a lock-owned file recorded under a surface
// id that is no longer registered (retired in a past agentplan version) is
// removed with hash-proof and prune semantics. These tests pin that surviving
// channel; the generic decline/prune/vanish executor mechanics are covered in
// src/artifacts/materialize.test.ts.

let rootDir = ''

beforeEach(() => {
  rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-mcp-'))
})

afterEach(() => {
  fs.rmSync(rootDir, { force: true, recursive: true })
})

function removeOrphans(orphaned: ArtifactLedgerRecord[]): ArtifactOutcome[] {
  return materializeArtifacts({
    operations: planMcpOrphanRemovals(orphaned).operations,
    rootDir,
  })
}

test('never plans a removal of an owned-entry surface path, whatever the record id says', () => {
  // The by-PATH never-whole-file-delete invariant (design-04), enforced in the
  // planner itself so no caller can route a user-owned per-entry file into a
  // whole-file unlink. A malformed/renamed id (`mcp:opencode-old`) pointing at
  // opencode.json is exactly the record the surface-id exclusion upstream
  // cannot catch; the path guard must catch it here. Retired-surface paths
  // outside the owned-entry set still plan normally.
  const staleClaim = {
    targetId: 'opencode-old',
    artifactPath: 'opencode.json',
    contentHash: 'matches-the-on-disk-file',
  }
  const retired = {
    targetId: 'retiredSurface',
    artifactPath: 'retired-mcp.json',
    contentHash: 'r',
  }

  const plan = planMcpOrphanRemovals([staleClaim, retired])

  expect(plan.preserved).toEqual([staleClaim])
  expect(plan.removable).toEqual([retired])
  expect(plan.operations.removals.map((r) => r.rootRelativePath)).toEqual([
    'retired-mcp.json',
  ])

  // Exhaustive over the registry: every owned-entry surface path is refused.
  for (const surfacePath of OWNED_ENTRY_SURFACE_PATHS) {
    const claim = {
      targetId: 'anything',
      artifactPath: surfacePath,
      contentHash: 'x',
    }
    const surfacePlan = planMcpOrphanRemovals([claim])
    expect(surfacePlan.operations.removals).toEqual([])
    expect(surfacePlan.preserved).toEqual([claim])
  }
})

test('does not remove an artifact that changed after planning', () => {
  // The touch-time proof re-check: the plan records the hash of the retired
  // surface's file, the user edits it before the executor runs, and the removal
  // is declined (reported so the generate report can say what happened, not what
  // was planned).
  const previousContent = '{"mcpServers":{}}\n'
  const editedContent = '{"theme":"manual"}\n'
  const relPath = '.retired/mcp.json'
  const artifactPath = path.join(rootDir, relPath)

  fs.mkdirSync(path.dirname(artifactPath), { recursive: true })
  fs.writeFileSync(artifactPath, previousContent)

  const orphaned: ArtifactLedgerRecord[] = [
    {
      targetId: 'retiredSurface',
      artifactPath: relPath,
      contentHash: hashText(previousContent),
    },
  ]

  fs.writeFileSync(artifactPath, editedContent)

  const outcomes = removeOrphans(orphaned)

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

  const orphaned: ArtifactLedgerRecord[] = [
    {
      targetId: 'retiredSurface',
      artifactPath: relPath,
      contentHash: hashText(previousContent),
    },
  ]

  fs.unlinkSync(artifactPath)

  expect(() => removeOrphans(orphaned)).not.toThrow()
  expect(fs.existsSync(artifactPath)).toBe(false)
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

    removeOrphans([
      {
        targetId: 'retiredSurface',
        artifactPath: relPath,
        contentHash: hashText(content),
      },
    ])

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

  removeOrphans([
    {
      targetId: 'retiredSurface',
      artifactPath: relPath,
      contentHash: hashText(content),
    },
  ])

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

  removeOrphans([
    {
      targetId: 'retiredSurface',
      artifactPath: oldRelPath,
      contentHash: hashText(content),
    },
  ])

  expect(fs.existsSync(oldPath)).toBe(false)
  expect(fs.existsSync(path.join(rootDir, '.old-location'))).toBe(false)
})

test('preserves a user-modified artifact at a relocated path', () => {
  const oldRelPath = '.old-location/mcp.json'
  const oldPath = path.join(rootDir, oldRelPath)

  fs.mkdirSync(path.dirname(oldPath), { recursive: true })
  fs.writeFileSync(oldPath, '{"user":"edit"}\n')

  removeOrphans([
    {
      targetId: 'retiredSurface',
      artifactPath: oldRelPath,
      contentHash: 'a-hash-that-no-longer-matches',
    },
  ])

  // Not lock-owned anymore (hash differs) — left untouched.
  expect(fs.existsSync(oldPath)).toBe(true)
})

function hashText(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex')
}
