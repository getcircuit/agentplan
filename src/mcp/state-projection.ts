import { type ArtifactOutcome } from '../artifacts/materialize.ts'
import { type McpTargetPlan } from './targets.ts'

type McpGenerateArtifactState =
  | 'created'
  | 'preserved-drifted'
  | 'preserved-user-owned'
  | 'removed'
  | 'skipped-inactive'
  | 'unchanged'
  | 'updated'

type McpListArtifactState =
  | 'inactive-target'
  | 'managed-drifted'
  | 'managed-in-sync'
  | 'missing-managed'
  | 'stale-managed'
  | 'user-owned-preserved'

type McpVerifyMessage = {
  severity: 'error' | 'warning'
  /**
   * Stable identifier per check, used to suffix the verify diagnostic's
   * `code` field. Distinct codes per check so tests assert by code instead
   * of by prose.
   */
  code:
    | 'artifact-missing'
    | 'artifact-stale'
    | 'artifact-user-owned-preserved'
    | 'artifact-diverged'
    | 'target-unsupported-shape'
  message: string
}

type McpVerifyProjection = {
  userOwned: boolean
  messages: McpVerifyMessage[]
}

function projectMcpGenerateState(
  target: McpTargetPlan,
  outcome?: ArtifactOutcome,
): McpGenerateArtifactState {
  // A planned write or removal that the executor declined at the last moment
  // (the file changed after planning) ended as a preserved drifted file; the
  // report must say what happened, not what was intended. A removal that
  // found nothing left to remove still reports 'removed': the end state is
  // the planned one.
  if (outcome?.result === 'declined') return 'preserved-drifted'

  if (target.status === 'write') return 'created'
  if (target.status === 'update') return 'updated'
  if (target.status === 'unchanged') return 'unchanged'
  if (target.status === 'remove') return 'removed'

  if (target.status === 'preserve') {
    return target.reason === 'user-owned-artifact'
      ? 'preserved-user-owned'
      : 'preserved-drifted'
  }

  return 'skipped-inactive'
}

function projectMcpListArtifactState(
  target: McpTargetPlan,
): McpListArtifactState {
  if (target.status === 'unchanged') return 'managed-in-sync'

  if (target.status === 'preserve') {
    return target.reason === 'user-owned-artifact'
      ? 'user-owned-preserved'
      : 'managed-drifted'
  }

  if (target.status === 'write') return 'missing-managed'
  if (target.status === 'update' || target.status === 'remove') {
    return 'stale-managed'
  }

  if (target.reason === 'locked-artifact-missing') {
    return target.previousContentHash ? 'missing-managed' : 'inactive-target'
  }

  return 'inactive-target'
}

function isMcpListManagedArtifactState(state: McpListArtifactState): boolean {
  return (
    state === 'managed-in-sync' ||
    state === 'managed-drifted' ||
    state === 'stale-managed'
  )
}

function isMcpArtifactUserOwned(
  target: McpTargetPlan,
  exists: boolean,
): boolean {
  return (
    (target.status === 'preserve' && target.reason === 'user-owned-artifact') ||
    (exists && !target.previousContentHash && target.status === 'skip')
  )
}

function projectMcpVerifyState({
  exists,
  relPath,
  target,
}: {
  exists: boolean
  relPath: string
  target: McpTargetPlan
}): McpVerifyProjection {
  const userOwned = isMcpArtifactUserOwned(target, exists)
  const messages: McpVerifyMessage[] = []

  if (target.status === 'write') {
    messages.push({
      severity: 'error',
      code: 'artifact-missing',
      message: `missing managed MCP artifact ${relPath}; rerun agentplan generate`,
    })
  } else if (target.status === 'update' || target.status === 'remove') {
    messages.push({
      severity: 'error',
      code: 'artifact-stale',
      message: `stale managed MCP artifact ${relPath}; rerun agentplan generate`,
    })
  } else if (target.status === 'preserve') {
    if (userOwned) {
      messages.push({
        severity: 'warning',
        code: 'artifact-user-owned-preserved',
        message: `user-owned MCP artifact preserved: ${relPath}; Agentplan will leave it untouched; remove it before regenerating if Agentplan should own it`,
      })
    } else {
      messages.push({
        severity: 'error',
        code: 'artifact-diverged',
        message: `diverged managed MCP artifact ${relPath}; Agentplan will not overwrite it automatically; restore the lock-owned content or remove it before regenerating`,
      })
    }
  } else if (
    target.reason === 'locked-artifact-missing' &&
    target.previousContentHash
  ) {
    messages.push({
      severity: 'error',
      code: 'artifact-missing',
      message: `missing managed MCP artifact ${relPath}; rerun agentplan generate`,
    })
  } else if (target.reason === 'unsupported-server-shape') {
    messages.push({
      severity: 'warning',
      code: 'target-unsupported-shape',
      message: `skipped detected MCP target ${target.targetId}: ${relPath} cannot represent a declared server shape; explicitly enable it in mcp.targets to require it`,
    })
  }

  return { userOwned, messages }
}

export {
  isMcpListManagedArtifactState,
  projectMcpGenerateState,
  projectMcpListArtifactState,
  projectMcpVerifyState,
}
export type {
  McpGenerateArtifactState,
  McpListArtifactState,
  McpVerifyMessage,
  McpVerifyProjection,
}
