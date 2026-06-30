import {
  emptyOperations,
  materializeArtifacts,
} from '../artifacts/materialize.ts'
import type {
  ArtifactOperations,
  ArtifactOutcome,
} from '../artifacts/materialize.ts'
import type { McpMaterializationPlan } from './targets.ts'

type McpArtifact = {
  /** The surface this artifact materializes. Unique across all surfaces. */
  surfaceId: string
  rootRelativePath: string
  content: string
  contentHash: string
}

/**
 * Projects an MCP materialization plan into surface-neutral artifact
 * operations: planned writes and updates become writes, planned removals and
 * relocated (orphaned) lock entries become removals. Ownership proofs travel
 * with each operation; the executor re-checks them at write time.
 */
function planToArtifactOperations({
  artifacts,
  plan,
}: {
  artifacts: McpArtifact[]
  plan: McpMaterializationPlan
}): ArtifactOperations {
  const artifactsBySurface = new Map(
    artifacts.map((artifact) => [artifact.surfaceId, artifact]),
  )

  const operations: ArtifactOperations = emptyOperations()

  for (const target of plan.targets) {
    if (target.status === 'remove') {
      operations.removals.push({
        rootRelativePath: target.rootRelativePath,
        prune: true,
        ...(target.previousContentHash
          ? { previousContentHash: target.previousContentHash }
          : {}),
      })
      continue
    }

    if (target.status !== 'write' && target.status !== 'update') {
      continue
    }

    const artifact = artifactsBySurface.get(target.surfaceId)

    if (!artifact) continue

    operations.writes.push({
      rootRelativePath: target.rootRelativePath,
      content: artifact.content,
      ...(target.previousContentHash
        ? { previousContentHash: target.previousContentHash }
        : {}),
    })
  }

  // Lock-owned artifacts left at a target's previous (relocated) path are
  // removed so a path change does not orphan the old file. The hash proof
  // still applies, so a user-modified file at the old path survives.
  for (const orphan of plan.orphanedArtifacts) {
    operations.removals.push({
      rootRelativePath: orphan.artifactPath,
      prune: true,
      ...(orphan.contentHash
        ? { previousContentHash: orphan.contentHash }
        : {}),
    })
  }

  return operations
}

function materializeMcpArtifacts({
  artifacts,
  plan,
  rootDir,
}: {
  artifacts: McpArtifact[]
  plan: McpMaterializationPlan
  rootDir: string
}): ArtifactOutcome[] {
  return materializeArtifacts({
    operations: planToArtifactOperations({ artifacts, plan }),
    rootDir,
  })
}

export { materializeMcpArtifacts, planToArtifactOperations }
export type { McpArtifact }
