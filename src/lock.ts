// The agentplan.lock.json contract. Written by generate.ts, read back by
// list.ts and cli.ts. This is the single home for the lock shape so no consumer
// redeclares a lossy subset.

import { type OwnedArtifact } from './artifacts/ledger.ts'

/** One resolved instruction source in the lock. */
type ResolvedInstructionSource = {
  path: string
  origin: 'base' | 'user'
  matchedBy?: string
}

type InstructionsLock = {
  sources: ResolvedInstructionSource[]
}

/**
 * One MCP ownership record. The lock is a ledger, not a report: it carries
 * exactly the fields read back to prove ownership and nothing else. Earlier
 * versions also persisted per-target status snapshots and a servers section;
 * those were write-only, went stale the moment config changed, and caused
 * real bugs when mistaken for authority. Live state comes from rerunning the
 * plan (list and verify already do), never from here.
 */
type McpTargetLock = {
  targetId: string
  artifactPath: string
  contentHash: string
}

type McpLock = {
  targets: McpTargetLock[]
}

type Lock = {
  schemaVersion: 1
  instructions: InstructionsLock
  harnesses: Record<string, { active: boolean; reason: string }>
  /**
   * The unified ownership ledger: harness surfaces (instruction copies,
   * bridge symlinks) and skills runtime packages (linked and proxied). Same
   * doctrine as mcp.targets: entries exist only for owned artifacts and carry
   * only the proof read back.
   */
  artifacts: OwnedArtifact[]
  mcp: McpLock
  /**
   * Skill lock data, merged onto the unified lock by the CLI after the skill
   * subsystem runs. Owned by the skills subsystem; opaque here.
   */
  skills?: unknown
}

export type {
  InstructionsLock,
  Lock,
  McpLock,
  McpTargetLock,
  ResolvedInstructionSource,
}
