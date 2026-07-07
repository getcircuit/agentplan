import { emptyOperations } from '../artifacts/materialize.ts'
import type { ArtifactOperations } from '../artifacts/materialize.ts'
import type { ArtifactLedgerRecord } from '../artifacts/ledger.ts'
import { OWNED_ENTRY_SURFACE_PATHS } from './owned-entry-surfaces.ts'

type McpOrphanRemovalPlan = {
  /** The whole-file removals to execute, one per record in `removable`. */
  operations: ArtifactOperations
  /**
   * The retired-surface records the operations will actually remove. This is
   * what reporting (doctor's orphan check) may truthfully call "will be removed
   * by generate".
   */
  removable: ArtifactLedgerRecord[]
  /**
   * Records whose PATH is an owned-entry surface path: never planned for
   * removal, whatever their id. A malformed or renamed ledger id (e.g.
   * `mcp:opencode-old`) pointing at `opencode.json` is a whole-file claim over a
   * user-owned file; deleting that file is exactly the hazard design-04 forbids,
   * so the guard is by PATH, not id-recognition — the same never-whole-file-
   * delete invariant clean enforces, against the same shared path set. The
   * caller reports these and drops the stale claim from the rebuilt lock.
   */
  preserved: ArtifactLedgerRecord[]
}

/**
 * Projects retired whole-file MCP lock claims into removal operations. No MCP
 * surface owns a whole file any longer (design-04), so the only apply-time MCP
 * work on this channel is cleaning up an artifact a retired whole-file surface
 * once wrote. The content-hash proof travels with each removal; the executor
 * re-checks it at write time, so a user-modified file at the old path survives.
 *
 * A record pointing at an owned-entry surface path is never planned, regardless
 * of its id (see {@link McpOrphanRemovalPlan}.preserved).
 */
function planMcpOrphanRemovals(
  orphaned: ArtifactLedgerRecord[],
): McpOrphanRemovalPlan {
  const operations = emptyOperations()
  const removable: ArtifactLedgerRecord[] = []
  const preserved: ArtifactLedgerRecord[] = []

  for (const orphan of orphaned) {
    if (OWNED_ENTRY_SURFACE_PATHS.has(orphan.artifactPath)) {
      preserved.push(orphan)
      continue
    }

    removable.push(orphan)
    operations.removals.push({
      rootRelativePath: orphan.artifactPath,
      prune: true,
      ...(orphan.contentHash
        ? { previousContentHash: orphan.contentHash }
        : {}),
    })
  }

  return { operations, removable, preserved }
}

export { planMcpOrphanRemovals }
export type { McpOrphanRemovalPlan }
