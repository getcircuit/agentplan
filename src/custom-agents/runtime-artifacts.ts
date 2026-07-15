// Plans the per-harness custom-agent files as engine artifact operations. One
// OwnedArtifact per rendered file (id `custom-agent:${surfaceId}:${agentName}`),
// so a user-edited agent file is preserved and a stale generated one is removed
// independently; the native dir is never claimed or wiped wholesale. The shared
// executor (artifacts/materialize.ts) re-proves ownership at write time.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { customAgentsSurfaces } from '../agents/index.ts'
import type { AgentId, CustomAgentsSurface } from '../agents/contract.ts'
import type { OwnedArtifact } from '../artifacts/ledger.ts'
import { emptyOperations } from '../artifacts/materialize.ts'
import type { ArtifactOperations } from '../artifacts/materialize.ts'
import { error as diagError, warning as diagWarning } from '../diagnostics.ts'
import type { Diagnostic } from '../diagnostics.ts'
import { isOwnedEntrySurfacePath } from '../owned-entry-paths.ts'
import { hashText } from '../validation.ts'
import type { CanonicalAgent } from './parse.ts'
import { renderAgent } from './renderers/render-agent.ts'
import { activeRestrictingFields } from './renderers/traits.ts'
import {
  checkSingleDefinition,
  readerCapabilityConflicts,
} from './scan-graph.ts'
import type { ReaderConflict } from './scan-graph.ts'

/** The lock ledger id for one rendered agent file on one surface. */
function ownedArtifactId(surfaceId: string, agentName: string): string {
  return `custom-agent:${surfaceId}:${agentName}`
}

function readerConflictDetail(conflict: ReaderConflict): string {
  return (
    `${conflict.dir} is also read by the enabled "${conflict.readerAgentId}" harness ` +
    `through its "${conflict.readerSurfaceId}" custom-agent surface, ` +
    `which cannot express the capability-restricting field "${conflict.field}". ` +
    `Writing the agent there would let ${conflict.readerAgentId} run it without that restriction. ` +
    `Disable the ${conflict.readerAgentId} target (targets.${conflict.readerAgentId} = "disabled") ` +
    `or remove "${conflict.field}" from the agent.`
  )
}

/**
 * The fate of one (agent, surface) pair this run, for read-only projection.
 *
 * - `written`             the harness-rendered file was planned for the agent
 * - `skipped-capability`  the harness binding cannot express a field the agent
 *                         actively sets, so the pair was dropped (more-capable
 *                         agent never written)
 * - `reader-conflict`     writing into the owner dir would expose the agent to a
 *                         cross-reading harness that cannot express a restriction
 *                         it sets, so the pair was not written
 * - `disabled`            the surface's target harness is not enabled (explicitly
 *                         disabled, or undetected with no explicit enable)
 * - `not-detected`        the harness is enabled but its subagent extension was
 *                         not detected on the host (Pi)
 */
type CustomAgentTargetStatus =
  | 'written'
  | 'skipped-capability'
  | 'reader-conflict'
  | 'disabled'
  | 'not-detected'

/** One projected (agent, surface) cell with the harness target id and its fate. */
type CustomAgentTargetReport = {
  agentName: string
  surfaceId: string
  targetId: AgentId
  status: CustomAgentTargetStatus
}

type CustomAgentsPlan = {
  operations: ArtifactOperations
  ledger: OwnedArtifact[]
  diagnostics: Diagnostic[]
  /** Surface ids that materialized at least one file this run, for projection. */
  activeSurfaceIds: string[]
  /**
   * Every (agent, surface) pair this run considered, with its fate. Additive
   * read-only projection: the apply/generate path ignores it. Built as the
   * planner iterates, so the single place that decides each cell's fate is also
   * the single place that reports it; the UI never re-derives the verdict.
   */
  targetStatuses: CustomAgentTargetReport[]
}

/**
 * Whether a surface's extension signal is present on the host (Pi gating). The
 * harness home is resolved from its override env var (Pi: `PI_CODING_AGENT_DIR`),
 * falling back to the default home under `~`. The signal paths are then probed
 * under that resolved home; any one existing satisfies the signal. A surface
 * with no extension signal (first-class subagent support) is always present.
 */
function extensionSignalPresent(surface: CustomAgentsSurface): boolean {
  const signal = surface.extensionSignal

  if (!signal) return true
  const override = process.env[signal.homeEnvVar]
  const home =
    override && override.trim().length > 0
      ? path.resolve(override)
      : path.join(os.homedir(), signal.defaultHomeRelative)

  return signal.homePaths.some((relativePath) =>
    fs.existsSync(path.join(home, relativePath)),
  )
}

/**
 * Whether a customAgents surface is enabled this run. The coarse gate is the
 * shared resolved set (resolveAgentGate, where an explicit `targets.<id> =
 * "enabled"` wins over detection and an explicit "disabled" loses), passed in as
 * `enabledTargets` so detection AND explicit gates agree across every surface
 * (fix #1). A surface is only meaningful when at least one canonical agent
 * resolved, which the caller checks. Pi additionally needs its extension signal;
 * absent, the surface is skipped with a reason, not an error.
 */
function surfaceEnabled({
  targetId,
  surface,
  enabledTargets,
}: {
  targetId: AgentId
  surface: CustomAgentsSurface
  enabledTargets: Set<AgentId>
}): { enabled: true } | { enabled: false; reason: string } {
  if (!enabledTargets.has(targetId)) {
    return { enabled: false, reason: `${targetId} not enabled` }
  }

  if (!extensionSignalPresent(surface)) {
    return {
      enabled: false,
      reason: `${targetId} subagent extension not detected`,
    }
  }

  return { enabled: true }
}

/**
 * Plans the custom-agent surface for every enabled harness. For each canonical
 * agent, every enabled harness's own native dir gets the harness-rendered file
 * (own-dir precedence makes it the single effective definition; see scan-graph).
 * A capability-restriction skip (for example, readonly on Codex) drops that one
 * (agent, harness) pair with a warning, never a more-capable agent. Stale files
 * from the previous lock whose agent or surface no longer resolves are removed.
 */
function planCustomAgentArtifacts({
  agents,
  enabledTargets,
  previousArtifacts,
}: {
  agents: CanonicalAgent[]
  /**
   * The resolved enabled-harness set (resolveAgentGate output: explicit-enabled
   * included, explicit-disabled excluded). Both the surface gate and the reader
   * set for conflict detection derive from THIS, so an explicitly enabled but
   * undetected harness still materializes and still counts as a cross-reader.
   */
  enabledTargets: Set<AgentId>
  previousArtifacts: OwnedArtifact[]
}): CustomAgentsPlan {
  const operations = emptyOperations()
  const ledger: OwnedArtifact[] = []
  const diagnostics: Diagnostic[] = []
  const activeSurfaceIds = new Set<string>()
  const writesByDir = new Map<string, Set<string>>()
  const desiredIds = new Set<string>()
  const targetStatuses: CustomAgentTargetReport[] = []

  // First pass: which harnesses are enabled this run, and why the disabled ones
  // were skipped. The reader-aware capability check (below) needs the full
  // enabled set before any write is committed, because a write into one harness's
  // dir is read by every enabled harness that scans that dir. The gate verdict is
  // also the per-agent `disabled` / `not-detected` status the projection reports
  // for every agent on a skipped surface, so it is captured here, not re-derived.
  const enabledSurfaceIds = new Set<string>()
  const disabledStatusBySurface = new Map<string, 'disabled' | 'not-detected'>()

  for (const { agent: owner, surface } of customAgentsSurfaces()) {
    const gate = surfaceEnabled({ targetId: owner.id, surface, enabledTargets })

    if (gate.enabled) {
      enabledSurfaceIds.add(surface.surfaceId)
    } else {
      // Two skip reasons distinguish the status: a target not in the enabled set
      // is `disabled`; an enabled target whose subagent extension is absent on
      // the host is `not-detected` (Pi). surfaceEnabled checks the target gate
      // first, so an absent target reads as disabled regardless of the signal.
      disabledStatusBySurface.set(
        surface.surfaceId,
        enabledTargets.has(owner.id) ? 'not-detected' : 'disabled',
      )
    }
  }

  for (const target of customAgentsSurfaces()) {
    const { agent: owner, surface } = target

    if (!enabledSurfaceIds.has(surface.surfaceId)) {
      const status =
        disabledStatusBySurface.get(surface.surfaceId) ?? 'disabled'

      for (const agent of agents) {
        targetStatuses.push({
          agentName: agent.name,
          surfaceId: surface.surfaceId,
          targetId: owner.id,
          status,
        })
      }

      continue
    }

    for (const agent of agents) {
      const outcome = renderAgent(agent, target)

      if (outcome.kind === 'skip') {
        targetStatuses.push({
          agentName: agent.name,
          surfaceId: surface.surfaceId,
          targetId: owner.id,
          status: 'skipped-capability',
        })
        diagnostics.push(
          diagWarning(
            'custom-agent-capability-dropped',
            `Skipped agent "${agent.name}" for ${owner.id}`,
            { source: agent.sourcePath, detail: outcome.reason },
          ),
        )
        continue
      }

      // Reader-aware safety (fix #2): the owner can express every restriction
      // (it would have skipped otherwise), but writing into the owner's dir also
      // exposes the agent to every enabled cross-reader of that dir. If any such
      // reader cannot express a restriction the agent ACTIVELY sets (value-aware:
      // `readonly: false` and empty lists do not restrict), emitting the file
      // would grant it more capability than declared. That is a hard error, not
      // a silent broad write: the file is NOT planned.
      const conflicts = readerCapabilityConflicts({
        surface,
        agentName: agent.name,
        restrictingFields: activeRestrictingFields(agent),
        enabledSurfaceIds,
      })

      if (conflicts.length > 0) {
        targetStatuses.push({
          agentName: agent.name,
          surfaceId: surface.surfaceId,
          targetId: owner.id,
          status: 'reader-conflict',
        })
        for (const conflict of conflicts) {
          diagnostics.push(
            diagError(
              'custom-agent-reader-conflict',
              `Cannot safely write agent "${conflict.agentName}" to ${conflict.dir}`,
              {
                source: agent.sourcePath,
                detail: readerConflictDetail(conflict),
              },
            ),
          )
        }

        continue
      }

      targetStatuses.push({
        agentName: agent.name,
        surfaceId: surface.surfaceId,
        targetId: owner.id,
        status: 'written',
      })
      // Transparency notices the renderer attached (surface Afford/Drop) surface
      // only when the file is actually written: a reader-conflict above would
      // have continued without writing, so the notice never fires for an agent
      // that was not emitted.
      diagnostics.push(...outcome.diagnostics)
      const id = ownedArtifactId(surface.surfaceId, agent.name)

      desiredIds.add(id)
      activeSurfaceIds.add(surface.surfaceId)
      const dirAgents = writesByDir.get(surface.dir) ?? new Set<string>()

      dirAgents.add(agent.name)
      writesByDir.set(surface.dir, dirAgents)

      const previous = previousArtifacts.find((entry) => entry.id === id)

      operations.writes.push({
        rootRelativePath: outcome.rootRelativePath,
        content: outcome.content,
        previousContentHash:
          previous?.kind === 'file' ? previous.contentHash : undefined,
      })
      ledger.push({
        id,
        path: outcome.rootRelativePath,
        kind: 'file',
        contentHash: hashText(outcome.content),
      })
    }
  }

  // Remove generated files this run no longer wants: a previous lock entry under
  // the custom-agent namespace whose id is not in the desired set (agent removed
  // from source, or its harness no longer enabled). The executor re-proves the
  // hash, so a user-edited file is preserved.
  for (const previous of previousArtifacts) {
    if (!previous.id.startsWith('custom-agent:')) continue
    if (desiredIds.has(previous.id)) continue
    if (previous.kind !== 'file') continue

    // Owned-entry guard (design-04/06): a prior record whose PATH is an
    // owned-entry surface (opencode.json / .gemini/settings.json /
    // .codex/config.toml / .claude/settings.json / .vscode/settings.json) is NEVER
    // scheduled for a whole-file removal, whatever its id. agentplan never
    // legitimately writes a custom-agent file at such a path (custom agents render
    // into `.../agents/` dirs, and attribution rejects owned-entry paths), so this
    // only ever fires on a forged/corrupt/migrated lock — the same
    // never-whole-file-delete invariant clean, native-files, and the MCP
    // orphan-cleanup enforce against the same shared path set. The record is left
    // off `removals` and retained in the ledger (custom-agent records are
    // plan-derived, so retention is explicit here, unlike the outcome-derived
    // native-file ledger), so the stale claim keeps guarding the user's
    // co-authored file until a real migration removes it.
    if (isOwnedEntrySurfacePath(previous.path)) {
      ledger.push(previous)
      diagnostics.push(
        diagWarning(
          'custom-agent-owned-entry-stale-claim',
          `Ignoring stale whole-file lock claim over ${previous.path}`,
          {
            source: previous.path,
            detail:
              `The lock carried a custom-agent record (id "${previous.id}") for a file agentplan owns per entry or per key, never as a whole file. ` +
              'The file is preserved untouched; the claim is retained so it keeps guarding the file until a migration removes it.',
          },
        ),
      )
      continue
    }

    operations.removals.push({
      rootRelativePath: previous.path,
      previousContentHash: previous.contentHash,
      // The native dirs (.claude/agents, .cursor/agents) are shared homes the
      // user may keep their own agents in, so never prune them empty.
      prune: false,
    })
  }

  // Single-definition assertion: prove every enabled harness resolves exactly
  // one effective definition per agent against what was ACTUALLY written. A
  // problem here is a real conformance failure (a harness would load a foreign
  // definition with the wrong identity/fields), so it is an error, not a warning.
  const conformance = checkSingleDefinition(enabledSurfaceIds, writesByDir)

  for (const problem of conformance) {
    diagnostics.push(
      diagError(
        'custom-agent-target-skipped',
        `Single-definition conformance failure for ${problem.surfaceId}`,
        { detail: problem.reason, source: problem.agentName },
      ),
    )
  }

  return {
    operations,
    ledger,
    diagnostics,
    activeSurfaceIds: [...activeSurfaceIds].sort(),
    targetStatuses,
  }
}

export { ownedArtifactId, planCustomAgentArtifacts, readerConflictDetail }
export type {
  CustomAgentsPlan,
  CustomAgentTargetStatus,
  CustomAgentTargetReport,
}
