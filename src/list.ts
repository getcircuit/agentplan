import path from 'node:path'

import { HARNESSES, appliesAtLocation, harnessLabel } from './agents/index.ts'
import type { HarnessId } from './agents/contract.ts'
import type { OwnedArtifact } from './artifacts/ledger.ts'
import type { Diagnostic } from './diagnostics.ts'
import { resolveHarnessGate } from './gate.ts'
import type { HarnessPreference } from './gate.ts'
import {
  detectInstalledHarnesses,
  inheritedConfigWarnings,
  planMcpCapabilities,
} from './generate.ts'
import type { McpCapabilityPlan } from './generate.ts'
import { gateReason, HARNESS_BRIDGES } from './harnesses.ts'
import type { HarnessResolution } from './harnesses.ts'
import { readLock } from './lock.ts'
import type { ResolvedInstructionSource } from './lock.ts'
import { isHomeFolder, siblingGeneratedPath } from './paths.ts'
import { listSkills } from './skills/list-skills.ts'
import type { SkillProblem } from './skills/list-skills.ts'

type ListOptions = {
  configPath: string
}

type McpServerListEntry = {
  name: string
  enabled: boolean
  type?: 'local' | 'remote'
  desiredHarnesses: string[]
  materializedHarnesses: string[]
  omittedHarnesses: string[]
}

type McpListResult = {
  configPath: string
  servers: McpServerListEntry[]
  desiredHarnesses: string[]
  materializedHarnesses: string[]
  diagnostics: Diagnostic[]
}

/**
 * Lean skills summary for the status overview. The full per-skill array is
 * owned by the `skills list` command; this carries only the counts and sync
 * state the overview needs, plus the problem reasons that drive the text view.
 * Null when the skill inventory cannot be read while the lock exists, so a
 * half-generated project still reports what it knows.
 */
type ListSkillsSummary = {
  enabled: number
  disabled: number
  total: number
  status: 'out-of-sync' | 'synced'
  problems: SkillProblem[]
} | null

/**
 * Whether a harness's bridge files are in the lock's `artifacts` ledger.
 * `none` means the harness has no bridge and reads AGENTS.md and
 * `.agents/skills/` directly; `written` means every bridge it owns is
 * recorded; `not-written` means at least one is not.
 */
type BridgeStatus = 'none' | 'written' | 'not-written'

/**
 * One registered harness as `list` sees it now. `detected` is a live probe of
 * the harness's home directory and `enabled` the live gate verdict from the
 * config and detection; `reason` says which of the two decided it. `bridge` is
 * read from the lock ledger. The "why undetected" detail (which config path
 * was searched) is derived from the registry at render time.
 */
type HarnessListEntry = {
  id: HarnessId
  label: string
  detected: boolean
  enabled: boolean
  reason: HarnessResolution['reason']
  bridge: BridgeStatus
  /**
   * Whether the harness's user-level instruction file, such as
   * `~/.codex/AGENTS.md`, is in the lock. Null for a config outside the home
   * folder, which writes no such file; `none` when the harness has none.
   */
  homeInstructions: BridgeStatus | null
}

/**
 * A {@link HarnessListEntry} without the gate verdict, for a reader that cannot
 * resolve the config, such as `doctor --json` when the config is invalid.
 */
type HarnessBridgeEntry = Pick<
  HarnessListEntry,
  'id' | 'label' | 'detected' | 'bridge' | 'homeInstructions'
>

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
 * One harness file agentplan owns: a whole-file harness artifact
 * materialized from a `harnessFiles` source→destination pair. `path` is the
 * materialized destination; `executable` is the recorded exec-bit state.
 * Reporting-only (the lock's recorded ownership); doctor judges disk drift.
 */
type HarnessFileListEntry = {
  path: string
  executable: boolean
}

/** Resolved instruction sources from the lock and the live harness inventory. */
type ListResult = {
  configPath: string
  sources: ResolvedInstructionSource[]
  /** Every registered harness, in registry order. */
  harnesses: HarnessListEntry[]
  mcp: McpListResult
  /**
   * Managed server entries agentplan owns inside user-owned native config files,
   * one row per entry, sorted by file then name. Read from the lock's
   * owned-entry records (opencode, Gemini).
   */
  managedEntries: ManagedEntryListEntry[]
  /**
   * Harness files agentplan owns inside harness directories, one row per
   * materialized destination, sorted by path. Read from the lock's `harness-file`
   * records.
   */
  harnessFiles: HarnessFileListEntry[]
  skills: ListSkillsSummary
  /** Warnings for extends bases that are missing or malformed. */
  configDiagnostics: Diagnostic[]
}

/**
 * Reads each harness's bridge status from the lock ledger: `written` when the
 * ledger records every bridge the harness owns. Needs no config, so it still
 * works when the config is invalid.
 */
function buildHarnessBridges(
  artifacts: OwnedArtifact[],
  detectedHarnesses: Set<HarnessId>,
  atHome: boolean,
): HarnessBridgeEntry[] {
  const recordedIds = new Set(artifacts.map((record) => record.id))

  const statusOf = (ledgerIds: string[]): BridgeStatus => {
    if (ledgerIds.length === 0) return 'none'

    return ledgerIds.every((id) => recordedIds.has(id))
      ? 'written'
      : 'not-written'
  }

  return HARNESSES.map((harness) => {
    const bridges = HARNESS_BRIDGES[harness.id]
    // A home config writes no project bridges, only skills links.
    const bridgeIds = [
      ...(atHome ? [] : bridges.instructions),
      ...bridges.skills.filter((bridge) => appliesAtLocation(bridge, atHome)),
    ].map((bridge) => bridge.ledgerId)
    const homeIds = bridges.homeInstructions.map((bridge) => bridge.ledgerId)

    return {
      id: harness.id,
      label: harnessLabel(harness.id),
      detected: detectedHarnesses.has(harness.id),
      bridge: statusOf(bridgeIds),
      homeInstructions: atHome ? statusOf(homeIds) : null,
    }
  })
}

/**
 * Builds the inventory of all registered harnesses: live detection, the live
 * gate verdict from the resolved `harnesses` config, and bridge status from
 * the lock ledger.
 */
function buildHarnessInventory(
  artifacts: OwnedArtifact[],
  detectedHarnesses: Set<HarnessId>,
  gate: Record<string, HarnessPreference>,
  atHome: boolean,
): HarnessListEntry[] {
  return buildHarnessBridges(artifacts, detectedHarnesses, atHome).map(
    (entry) => {
      const resolution = resolveHarnessGate(entry.id, gate, entry.detected)

      return {
        ...entry,
        enabled: resolution.value === 'enabled',
        reason: gateReason(resolution.source),
      }
    },
  )
}

/**
 * Builds the lean skills summary from the skill inventory. Returns null when
 * the inventory is unavailable (a missing or unreadable lock), so the overview
 * degrades to an "unavailable" note instead of failing.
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
  // Every MCP surface is owned-entry, so desired/materialized
  // presence comes entirely from the owned-entry projection: an enabled surface
  // is desired; one with at least one emitted managed entry is materialized.
  // These report arrays are keyed by `targetId` (the owning harness id), the
  // identity the dashboard labels by.
  const enabledOwnedEntryHarnesses = result.ownedEntryTargets.filter(
    (surface) => surface.enabled,
  )
  const serversByHarness = new Map<
    string,
    { emittedServers: Set<string>; omittedServers: Set<string> }
  >()

  for (const surface of enabledOwnedEntryHarnesses) {
    const aggregate = serversByHarness.get(surface.targetId) ?? {
      emittedServers: new Set<string>(),
      omittedServers: new Set<string>(),
    }

    for (const name of surface.emittedServers) {
      aggregate.emittedServers.add(name)
    }
    for (const name of surface.omittedServers) {
      aggregate.omittedServers.add(name)
    }

    serversByHarness.set(surface.targetId, aggregate)
  }

  const desiredHarnesses = [...serversByHarness.keys()].sort()
  const materializedHarnesses = [...serversByHarness]
    .filter(([, servers]) => servers.emittedServers.size > 0)
    .map(([harnessId]) => harnessId)
    .sort()

  return {
    configPath: path.resolve(configPath),
    servers: Object.entries(result.mcp.servers)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([name, server]) => ({
        name,
        enabled: server.enabled,
        ...(server.type ? { type: server.type } : {}),
        desiredHarnesses,
        materializedHarnesses: [...serversByHarness]
          .filter(([, servers]) => servers.emittedServers.has(name))
          .map(([harnessId]) => harnessId)
          .sort(),
        omittedHarnesses: [...serversByHarness]
          .filter(
            ([, servers]) =>
              !servers.emittedServers.has(name) &&
              servers.omittedServers.has(name),
          )
          .map(([harnessId]) => harnessId)
          .sort(),
      })),
    desiredHarnesses,
    materializedHarnesses,
    diagnostics: result.diagnostics,
  }
}

/**
 * Flattens the lock's owned-entry records into one sorted row per managed
 * server entry (file then name).
 */
function buildManagedEntries(
  artifacts: OwnedArtifact[],
): ManagedEntryListEntry[] {
  const rows: ManagedEntryListEntry[] = []

  for (const record of artifacts) {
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
 * Flattens the lock's `harness-file` records into one sorted row per owned native
 * file.
 */
function buildHarnessFiles(artifacts: OwnedArtifact[]): HarnessFileListEntry[] {
  const rows: HarnessFileListEntry[] = []

  for (const record of artifacts) {
    if (record.kind !== 'harness-file') continue
    rows.push({ path: record.path, executable: record.executable })
  }

  return rows.sort((left, right) => left.path.localeCompare(right.path))
}

/**
 * Reads the lock file and returns resolved instruction sources and the harness
 * inventory. Returns null unless the lock is this version's: a missing,
 * unreadable, older or newer lock has nothing to list.
 */
function list({ configPath }: ListOptions): ListResult | null {
  const lock = readLock(
    siblingGeneratedPath(path.resolve(configPath), 'lock.json'),
  )

  if (lock.status !== 'current') {
    return null
  }

  // Detect installed harnesses once, then reuse for both the harness
  // inventory and the MCP plan instead of probing the filesystem twice.
  const detectedHarnesses = detectInstalledHarnesses()
  const mcpPlan = planMcpCapabilities({
    configPath: path.resolve(configPath),
    detectedHarnesses,
  })

  return {
    configPath: path.resolve(configPath),
    sources: lock.sources,
    harnesses: buildHarnessInventory(
      lock.artifacts,
      detectedHarnesses,
      mcpPlan.harnesses,
      isHomeFolder(path.dirname(path.resolve(configPath))),
    ),
    mcp: buildMcpListResult(configPath, mcpPlan),
    managedEntries: buildManagedEntries(lock.artifacts),
    harnessFiles: buildHarnessFiles(lock.artifacts),
    skills: buildSkillsSummary(configPath),
    configDiagnostics: inheritedConfigWarnings(configPath),
  }
}

export {
  buildHarnessBridges,
  buildMcpListResult,
  list,
  type BridgeStatus,
  type HarnessBridgeEntry,
  type HarnessListEntry,
  type ListResult,
  type ListSkillsSummary,
  type ManagedEntryListEntry,
  type HarnessFileListEntry,
}
