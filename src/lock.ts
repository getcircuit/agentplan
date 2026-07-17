// The agentplan.lock.json contract. Written by generate.ts, read back by
// list.ts and cli.ts. This is the single home for the lock shape so no consumer
// redeclares a lossy subset.

import type { OwnedArtifact } from './artifacts/ledger.ts'
import type { AgentId } from './agents/contract.ts'

/** One resolved instruction source in the lock. */
type ResolvedInstructionSource = {
  path: string
  origin: 'base' | 'user'
  matchedBy?: string
  /** Present only for a targeted source; absent means universal. */
  targets?: AgentId[]
}

type InstructionsLock = {
  sources: ResolvedInstructionSource[]
}

type Lock = {
  schemaVersion: 1
  instructions: InstructionsLock
  harnesses: Record<string, { active: boolean; reason: string }>
  /**
   * The lock's only persisted state, and the sole authority: the unified
   * ownership ledger for every surface — MCP artifacts (`mcp:<id>`), harness
   * surfaces (instruction bridges, skills bridge symlinks), skills runtime packages
   * (linked and proxied), and custom-agent files. Entries exist only for owned
   * artifacts and carry only the proof read back. Live state (what is enabled,
   * how it resolves) is never snapshotted here; it is recomputed by rerunning
   * the plan, which list and doctor already do.
   *
   * When `github:` sourcing ships, the resolved network facts it needs (SHA
   * pins for fetched sources) will live in a single general `resolutions` table,
   * keyed by source reference — not in a per-surface section.
   */
  artifacts: OwnedArtifact[]
}

export type { InstructionsLock, Lock, ResolvedInstructionSource }
