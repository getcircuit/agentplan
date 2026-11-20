import fs from 'node:fs'
import path from 'node:path'

import { AGENTS, agentNeedsBridge } from './agents/index.ts'
import type { AgentId } from './agents/contract.ts'
import { parseOwnedArtifacts } from './artifacts/ledger.ts'
import type { Diagnostic } from './diagnostics.ts'
import {
  detectInstalledTargets,
  inheritedConfigWarnings,
  planMcpCapabilities,
} from './generate.ts'
import type { McpCapabilityPlan } from './generate.ts'
import type { Lock, ResolvedInstructionSource } from './lock.ts'
import { siblingGeneratedPath } from './paths.ts'
import { listSkills } from './skills/index.ts'
import type { SkillProblem } from './skills/index.ts'

type ListOptions = {
  configPath: string
  lock?: Lock | null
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
  desiredTargets: string[]
  materializedTargets: string[]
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
 * bridge (a non-canonical instruction bridge or a skills symlink) are tracked in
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

/**
 * One native file agentplan owns (design-05): a whole-file harness artifact
 * materialized from a `nativeFiles` source→destination pair. `path` is the
 * materialized destination; `executable` is the recorded exec-bit state.
 * Reporting-only (the lock's recorded ownership); doctor judges disk drift.
 */
type NativeFileListEntry = {
  path: string
  executable: boolean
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
  /**
   * Native files agentplan owns inside harness directories, one row per
   * materialized destination, sorted by path. Read from the lock's `native-file`
   * records (design-05).
   */
  nativeFiles: NativeFileListEntry[]
  skills: ListSkillsSummary
  /** Warnings for extends bases that are missing or malformed. */
  configDiagnostics: Diagnostic[]
}

/**
 * Agents with no bridge surface (no instruction bridge, no skills bridge) read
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
  // Every MCP surface is owned-entry (design-04), so desired/materialized
  // presence comes entirely from the owned-entry projection: an enabled surface
  // is desired; one with at least one emitted managed entry is materialized.
  // These report arrays are keyed by `targetId` (the owning agent id), the
  // identity the dashboard labels by.
  const enabledOwnedEntryTargets = result.ownedEntryTargets.filter(
    (target) => target.enabled,
  )
  const targetsByAgent = new Map<
    string,
    { emittedServers: Set<string>; omittedServers: Set<string> }
  >()

  for (const target of enabledOwnedEntryTargets) {
    const aggregate = targetsByAgent.get(target.targetId) ?? {
      emittedServers: new Set<string>(),
      omittedServers: new Set<string>(),
    }

    for (const name of target.emittedServers) {
      aggregate.emittedServers.add(name)
    }
    for (const name of target.omittedServers) {
      aggregate.omittedServers.add(name)
    }

    targetsByAgent.set(target.targetId, aggregate)
  }

  const desiredTargets = [...targetsByAgent.keys()].sort()
  const materializedTargets = [...targetsByAgent]
    .filter(([, target]) => target.emittedServers.size > 0)
    .map(([targetId]) => targetId)
    .sort()

  return {
    configPath: path.resolve(configPath),
    servers: Object.entries(result.mcp.servers)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([name, server]) => ({
        name,
        enabled: server.enabled,
        ...(server.type ? { type: server.type } : {}),
        desiredTargets,
        materializedTargets: [...targetsByAgent]
          .filter(([, target]) => target.emittedServers.has(name))
          .map(([targetId]) => targetId)
          .sort(),
        omittedTargets: [...targetsByAgent]
          .filter(
            ([, target]) =>
              !target.emittedServers.has(name) &&
              target.omittedServers.has(name),
          )
          .map(([targetId]) => targetId)
          .sort(),
      })),
    desiredTargets,
    materializedTargets,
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

/**
 * Flattens the lock's `native-file` records into one sorted row per owned native
 * file. Reads through `parseOwnedArtifacts`, so a malformed record carries no
 * row, matching every other lock reader.
 */
function buildNativeFiles(lock: Lock): NativeFileListEntry[] {
  const rows: NativeFileListEntry[] = []

  for (const record of parseOwnedArtifacts(
    (lock as { artifacts?: unknown }).artifacts,
  )) {
    if (record.kind !== 'native-file') continue
    rows.push({ path: record.path, executable: record.executable })
  }

  return rows.sort((left, right) => left.path.localeCompare(right.path))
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
    nativeFiles: buildNativeFiles(lock),
    skills: buildSkillsSummary(configPath),
    configDiagnostics: inheritedConfigWarnings(configPath),
  }
}

export {
  buildMcpListResult,
  list,
  type ListResult,
  type ListSkillsSummary,
  type ManagedEntryListEntry,
  type NativeFileListEntry,
  type UniversalAgentListEntry,
}
