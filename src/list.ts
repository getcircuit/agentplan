import fs from 'node:fs'
import path from 'node:path'

import { AGENTS } from './agents/index.ts'
import { type Diagnostic } from './diagnostics.ts'
import { planMcpCapabilities, type McpCapabilityPlan } from './generate.ts'
import { isAgentInstalled } from './harnesses.ts'
import { type Lock, type ResolvedInstructionSource } from './lock.ts'
import {
  isMcpListManagedArtifactState,
  projectMcpListArtifactState,
  type McpListArtifactState,
} from './mcp/state-projection.ts'
import { siblingGeneratedPath } from './paths.ts'
import { listSkills } from './skills/index.ts'

type ListOptions = {
  configPath: string
  lock?: Lock | null
}

type McpTargetListEntry = {
  targetId: string
  artifactPath: string
  artifactState: McpListArtifactState
  status: string
  reason: string
  preference: string
  preferenceSource: string
  outputFamily: string
}

type McpServerListEntry = {
  name: string
  enabled: boolean
  type?: 'local' | 'remote'
  desiredTargets: string[]
  materializedTargets: string[]
  omittedTargets: string[]
}

type McpListResult = {
  configPath: string
  servers: McpServerListEntry[]
  targets: McpTargetListEntry[]
  desiredTargets: string[]
  materializedTargets: string[]
  skippedUserOwnedArtifacts: string[]
  divergedManagedArtifacts: string[]
  staleManagedArtifacts: string[]
  diagnostics: Diagnostic[]
}

/**
 * Lean skills summary for the status overview. The full per-skill array is
 * owned by the `skills list` command; this carries only the counts and sync
 * state the overview needs, plus the problem reasons that drive the text view.
 * Null when the skills lock is absent or unreadable while the instruction lock
 * exists, so a half-generated workspace still reports what it knows.
 */
type ListSkillsSummary = {
  enabled: number
  disabled: number
  total: number
  status: 'out-of-sync' | 'synced'
  problems: string[]
} | null

/**
 * A detected agent that reads the canonical AGENTS.md and `.agents/skills/`
 * surfaces natively, with no bridge file generated for it. Agents that need a
 * bridge (CLAUDE.md, .junie/...) are tracked in `harnesses` instead.
 *
 * `searchedPaths` exposes the home-relative globalConfigPaths the registry
 * checked, so the overview can answer "why is this inactive" with the same
 * data detection used, instead of forcing the reader to grep the registry.
 */
type UniversalAgentListEntry = {
  id: string
  detected: boolean
  searchedPaths: string[]
}

/** Resolved instruction sources and harness status from the lock file. */
type ListResult = {
  configPath: string
  sources: ResolvedInstructionSource[]
  harnesses: Record<string, { active: boolean; reason: string }>
  /** Agents that read AGENTS.md natively (no bridge generated). */
  universalAgents: UniversalAgentListEntry[]
  mcp: McpListResult
  skills: ListSkillsSummary
}

/**
 * Agents with no `harnessConfigId` read the root AGENTS.md directly and never
 * appear in the lock's `harnesses` map; surface them here so the overview can
 * acknowledge tools the workspace silently supports.
 */
function buildUniversalAgents(): UniversalAgentListEntry[] {
  return AGENTS.filter((agent) => agent.harnessConfigId === null).map(
    (agent) => ({
      id: agent.id,
      detected: isAgentInstalled(agent.detection),
      searchedPaths: agent.detection?.globalConfigPaths ?? [],
    }),
  )
}

/**
 * Builds the lean skills summary from the skill inventory. Returns null when
 * the inventory is unavailable (missing or unreadable skills lock), so the
 * overview degrades to a "not generated yet" note instead of failing.
 */
function buildSkillsSummary(configPath: string): ListSkillsSummary {
  try {
    const skills = listSkills({ configPath })
    if (!skills) {
      return null
    }

    return {
      enabled: skills.enabled,
      disabled: skills.disabled,
      total: skills.total,
      status: skills.status,
      problems: skills.problems,
    }
  } catch {
    return null
  }
}

function buildMcpListResult(
  configPath: string,
  result: McpCapabilityPlan,
): McpListResult {
  const targetEntries = result.mcpPlan.targets.map((target) => ({
    targetId: target.targetId,
    artifactPath: target.rootRelativePath,
    artifactState: projectMcpListArtifactState(target),
    status: target.status,
    reason: target.reason,
    preference: target.preference,
    preferenceSource: target.preferenceSource,
    outputFamily: target.outputFamily,
  }))
  const targetById = new Map(
    result.mcpPlan.targets.map((target) => [target.targetId, target]),
  )
  const materializedTargetIds = targetEntries
    .filter((target) => isMcpListManagedArtifactState(target.artifactState))
    .map((target) => target.targetId)
  const materializedTargetIdSet = new Set(materializedTargetIds)

  return {
    configPath: path.resolve(configPath),
    servers: Object.entries(result.mcp.servers)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([name, server]) => {
        const desiredTargets = result.mcpPlan.targets
          .filter((target) => target.preference === 'enabled')
          .map((target) => target.targetId)
        const materializedTargets = desiredTargets.filter((targetId) => {
          const target = targetById.get(targetId)
          if (!materializedTargetIdSet.has(targetId)) {
            return false
          }

          return target?.serverPlans.some(
            (serverPlan) =>
              serverPlan.serverName === name && serverPlan.status === 'emit',
          )
        })
        const omittedTargets = desiredTargets.filter((targetId) => {
          const target = targetById.get(targetId)
          return target?.serverPlans.some(
            (serverPlan) =>
              serverPlan.serverName === name &&
              serverPlan.status === 'omit-disabled',
          )
        })

        return {
          name,
          enabled: server.enabled,
          ...(server.type ? { type: server.type } : {}),
          desiredTargets,
          materializedTargets,
          omittedTargets,
        }
      }),
    targets: targetEntries,
    desiredTargets: targetEntries
      .filter((target) => target.preference === 'enabled')
      .map((target) => target.targetId),
    materializedTargets: materializedTargetIds,
    skippedUserOwnedArtifacts: targetEntries
      .filter((target) => target.artifactState === 'user-owned-preserved')
      .map((target) => target.targetId),
    divergedManagedArtifacts: targetEntries
      .filter((target) => target.artifactState === 'managed-drifted')
      .map((target) => target.targetId),
    staleManagedArtifacts: targetEntries
      .filter((target) => target.artifactState === 'stale-managed')
      .map((target) => target.targetId),
    diagnostics: result.diagnostics,
  }
}

function readLockFile(lockFile: string): Lock | null {
  if (!fs.existsSync(lockFile)) {
    return null
  }

  try {
    return JSON.parse(fs.readFileSync(lockFile, 'utf8')) as Lock
  } catch {
    return null
  }
}

/** Reads the lock file and returns resolved instruction sources and harness status. */
function list({
  configPath,
  lock: preloadedLock,
}: ListOptions): ListResult | null {
  const lockFile = siblingGeneratedPath(path.resolve(configPath), 'lock.json')

  if (preloadedLock === null) {
    return null
  }

  const lock = preloadedLock ?? readLockFile(lockFile)
  if (!lock) {
    return null
  }

  return {
    configPath: path.resolve(configPath),
    sources: lock.instructions?.sources || [],
    harnesses: lock.harnesses || {},
    universalAgents: buildUniversalAgents(),
    mcp: buildMcpListResult(
      configPath,
      planMcpCapabilities({ configPath: path.resolve(configPath) }),
    ),
    skills: buildSkillsSummary(configPath),
  }
}

export {
  list,
  type ListResult,
  type ListSkillsSummary,
  type UniversalAgentListEntry,
}
