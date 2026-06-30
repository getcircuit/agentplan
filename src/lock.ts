// The agentplan.lock.json contract. Written by generate.ts, read back by
// list.ts and cli.ts. This is the single home for the lock shape so no consumer
// redeclares a lossy subset.

import type { OwnedArtifact } from './artifacts/ledger.ts'

/** One resolved instruction source in the lock. */
type ResolvedInstructionSource = {
  path: string
  origin: 'base' | 'user'
  matchedBy?: string
}

type InstructionsLock = {
  sources: ResolvedInstructionSource[]
}

type Lock = {
  schemaVersion: 1
  instructions: InstructionsLock
  harnesses: Record<string, { active: boolean; reason: string }>
  /**
   * The unified ownership ledger for every surface: MCP artifacts (`mcp:<id>`),
   * harness surfaces (instruction copies, bridge symlinks), skills runtime
   * packages (linked and proxied), and custom-agent files. Entries exist only
   * for owned artifacts and carry only the proof read back; live state is
   * recomputed by rerunning the plan (list and doctor already do), never read
   * from a status snapshot.
   */
  artifacts: OwnedArtifact[]
  /**
   * Skill lock data, merged onto the unified lock by the CLI after the skill
   * subsystem runs. Owned by the skills subsystem; opaque here.
   */
  skills?: unknown
}

export type { InstructionsLock, Lock, ResolvedInstructionSource }
