import fs from 'node:fs'
import path from 'node:path'

import { AGENTS, agentNeedsBridge } from './agents/index.ts'
import type { AgentId } from './agents/index.ts'
import { parseOwnedArtifacts } from './artifacts/ledger.ts'
import type { Diagnostic } from './diagnostics.ts'
import { detectInstalledTargets, planMcpCapabilities } from './generate.ts'
import type { McpCapabilityPlan } from './generate.ts'
import type { Lock, ResolvedInstructionSource } from './lock.ts'
import type { McpTargetPlan } from './mcp/targets.ts'
import {
  isMcpListManagedArtifactState,
  projectMcpListArtifactState,
} from './mcp/state-projection.ts'
import type { McpListArtifactState } from './mcp/state-projection.ts'
import { siblingGeneratedPath } from './paths.ts'
import { listSkills } from './skills/index.ts'
import type { SkillProblem } from './skills/index.ts'

type ListOptions = {
  configPath: string
  lock?: Lock | null
}

type McpTargetListEntry = {
  /** The surface identity, unique across all surfaces. Keys lock/materialize. */
  surfaceId: string
  /** The owning agent's gate id, for `targets.<agentId>` lookup and display. */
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
  problems: SkillProblem[]
} | null

/**
 * A detected agent that reads the canonical AGENTS.md and `.agents/skills/`
 * surfaces natively, with no bridge file generated for it. Agents that need a
 * bridge (a non-canonical instruction copy or a skills symlink) are tracked in
 * `harnesses` instead. The "why inactive" detail (which config path was
 * searched) is derived from the registry at render time, so it is not
 * duplicated onto this entry.
 */
type UniversalAgentListEntry = {
  id: string
  detected: boolean
}

/**
 * One managed server entry agentplan owns inside a user-owned native config
 * file, read from the lock's owned-entry records. `file` is the containing
 * config file; `name` is the managed server entry. Reporting-only (the lock's
 * recorded ownership), so no disk proof is carried here — doctor judges disk
 * state. opencode and Gemini write these records in production.
 */
type ManagedEntryListEntry = {
  file: string
  name: string
}

/** Resolved instruction sources and harness status from the lock file. */
type ListResult = {
  configPath: string
  sources: ResolvedInstructionSource[]
  harnesses: Record<string, { active: boolean; reason: string }>
  /** Agents that read AGENTS.md natively (no bridge generated). */
  universalAgents: UniversalAgentListEntry[]
  mcp: McpListResult
  /**
   * Managed server entries agentplan owns inside user-owned native config files,
   * one row per entry, sorted by file then name. Read from the lock's
   * owned-entry records (opencode, Gemini).
   */
  managedEntries: ManagedEntryListEntry[]
  skills: ListSkillsSummary
}

/**
 * Agents with no bridge surface (no instruction copy, no skills bridge) read
 * the root AGENTS.md directly and never appear in the lock's `harnesses` map;
 * surface them here so the overview can acknowledge tools the workspace silently
 * supports.
 */
function buildUniversalAgents(
  detectedTargets: Set<AgentId>,
): UniversalAgentListEntry[] {
  return AGENTS.filter((agent) => !agentNeedsBridge(agent)).map((agent) => ({
    id: agent.id,
    detected: detectedTargets.has(agent.id),
  }))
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
    surfaceId: target.surfaceId,
    targetId: target.targetId,
    artifactPath: target.rootRelativePath,
    artifactState: projectMcpListArtifactState(target),
    status: target.status,
    reason: target.reason,
    preference: target.preference,
    preferenceSource: target.preferenceSource,
    outputFamily: target.outputFamily,
  }))

  // These report arrays are keyed by `targetId` (the owning agent id), the
  // identity the dashboard labels by. Ownership in the lock is keyed by
  // `surfaceId` (see .41/.42); the two are equal for every agent today because
  // none owns more than one MCP surface. If a multi-surface agent is ever added,
  // these display arrays and the UI labels must move to `surfaceId` to keep the
  // two surfaces distinct (tracked task); until then keying by
  // targetId is correct and avoids leaking surface ids into agent-id labels.
  // Keyed as plain strings: the merged desired-target lists below also carry
  // owned-entry surface ids, which are never in this whole-file map (lookups
  // for them return undefined by design).
  const targetById = new Map<string, McpTargetPlan>(
    result.mcpPlan.targets.map((target) => [target.targetId, target]),
  )

  const materializedTargetIds = targetEntries
    .filter((target) => isMcpListManagedArtifactState(target.artifactState))
    .map((target) => target.targetId)

  const materializedTargetIdSet = new Set<string>(materializedTargetIds)

  // Owned-entry surfaces (opencode, Gemini) left the whole-file plan, so their
  // desired/materialized presence comes from their own projection: an enabled
  // surface is desired; one with at least one emitted managed entry is
  // materialized. Without this, a server managed purely via entries would list
  // an empty materialized-targets set while its file plainly carries the entry.
  const enabledOwnedEntryTargets = result.ownedEntryTargets.filter(
    (target) => target.enabled,
  )
  const materializedOwnedEntryIds = enabledOwnedEntryTargets
    .filter((target) => target.emittedServers.length > 0)
    .map((target) => target.targetId)

  return {
    configPath: path.resolve(configPath),
    servers: Object.entries(result.mcp.servers)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([name, server]) => {
        const desiredTargets = [
          ...result.mcpPlan.targets
            .filter((target) => target.preference === 'enabled')
            .map((target) => target.targetId),
          ...enabledOwnedEntryTargets.map((target) => target.targetId),
        ]

        const materializedTargets = [
          ...desiredTargets.filter((targetId) => {
            const target = targetById.get(targetId)

            if (!materializedTargetIdSet.has(targetId)) {
              return false
            }

            return target?.serverPlans.some(
              (serverPlan) =>
                serverPlan.serverName === name && serverPlan.status === 'emit',
            )
          }),
          ...enabledOwnedEntryTargets
            .filter((target) => target.emittedServers.includes(name))
            .map((target) => target.targetId),
        ]

        const omittedTargets = [
          ...desiredTargets.filter((targetId) => {
            const target = targetById.get(targetId)

            return target?.serverPlans.some(
              (serverPlan) =>
                serverPlan.serverName === name &&
                serverPlan.status === 'omit-disabled',
            )
          }),
          ...enabledOwnedEntryTargets
            .filter((target) => target.omittedServers.includes(name))
            .map((target) => target.targetId),
        ]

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
    desiredTargets: [
      ...targetEntries
        .filter((target) => target.preference === 'enabled')
        .map((target) => target.targetId),
      ...enabledOwnedEntryTargets.map((target) => target.targetId),
    ],
    materializedTargets: [
      ...materializedTargetIds,
      ...materializedOwnedEntryIds,
    ],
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

/**
 * Flattens the lock's owned-entry records into one sorted row per managed
 * server entry (file then name). Reads through `parseOwnedArtifacts`, so a
 * malformed record carries no rows, matching every other lock reader.
 */
function buildManagedEntries(lock: Lock): ManagedEntryListEntry[] {
  const rows: ManagedEntryListEntry[] = []

  for (const record of parseOwnedArtifacts(
    (lock as { artifacts?: unknown }).artifacts,
  )) {
    if (record.kind !== 'owned-entries') continue
    for (const name of Object.keys(record.entries)) {
      rows.push({ file: record.path, name })
    }
  }

  return rows.sort(
    (left, right) =>
      left.file.localeCompare(right.file) ||
      left.name.localeCompare(right.name),
  )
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

  // Detect installed harnesses once, then reuse for both the universal-agent
  // list and the MCP plan instead of probing the filesystem twice.
  const detectedTargets = detectInstalledTargets()

  return {
    configPath: path.resolve(configPath),
    sources: lock.instructions?.sources || [],
    harnesses: lock.harnesses || {},
    universalAgents: buildUniversalAgents(detectedTargets),
    mcp: buildMcpListResult(
      configPath,
      planMcpCapabilities({
        configPath: path.resolve(configPath),
        detectedTargets,
      }),
    ),
    managedEntries: buildManagedEntries(lock),
    skills: buildSkillsSummary(configPath),
  }
}

export {
  list,
  type ListResult,
  type ListSkillsSummary,
  type ManagedEntryListEntry,
  type UniversalAgentListEntry,
}
