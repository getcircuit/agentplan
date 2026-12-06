// The custom-agents surface entrypoint: resolve the canonical manifest from
// config sources, then plan the per-harness files. Mirrors generateSkills in
// shape so the apply transaction and CLI treat it the same way. This module is
// the only one the rest of the engine imports for custom agents.

import type { HarnessId } from '../agents/contract.ts'
import type { OwnedArtifact } from '../artifacts/ledger.ts'
import { emptyOperations } from '../artifacts/materialize.ts'
import { loadInheritedConfig } from '../declared-config.ts'
import { hasErrors } from '../diagnostics.ts'
import type { Diagnostic } from '../diagnostics.ts'
import { detectSourceOutputOverlaps } from './overlap-guard.ts'
import { IMPLICIT_CUSTOM_AGENT_SOURCE, resolveCustomAgents } from './sources.ts'
import type { CustomAgentSources } from './sources.ts'
import { planCustomAgentArtifacts } from './runtime-artifacts.ts'
import type { CustomAgentsPlan } from './runtime-artifacts.ts'

type CustomAgentsGeneratorOptions = {
  rootDir: string
  sources: CustomAgentSources | undefined
  /**
   * The user config's `extends` chain. Custom-agent sources declared by an
   * extended base (e.g. the neutral default's `.agents/agents`) must flow in
   * exactly like instruction and skill sources do, so a user config that only
   * `extends` a base still resolves the base's sources (fix #4).
   */
  extends?: string | string[]
  /**
   * The resolved enabled-harness set (resolveHarnessGate: explicit-enabled
   * included, explicit-disabled excluded). Both the surface gate and the reader
   * set for conflict detection derive from this (fix #1).
   */
  enabledHarnesses: Set<HarnessId>
  previousArtifacts: OwnedArtifact[]
}

/**
 * Merges inherited (base) custom-agent sources with the user's own, base first
 * so base dirs are scanned before user dirs, deduplicated by `resolveCustomAgents`
 * via its seen-path set. Mirrors how `resolveConfig`/`resolvePolicy` concatenate
 * inherited and user source arrays for instructions and skills.
 *
 * The tool-owned `.agentplan/agents` dir is ALWAYS prepended to the source list,
 * regardless of config: it is an implicit, always-on built-in source so agentplan
 * reads agents authored there even when no config (default or user) declares a
 * `customAgents` source. It is a single flat dir (never scoped/recursive) and is
 * deduped, so configuring it explicitly does not double it. Because it flows
 * through the merged source set, the overlap guard and the flat scanner cover it
 * automatically. The result is therefore always a non-empty list.
 * Generation supplies a diagnostics sink to reject unavailable bases; read-only
 * callers may omit it to inspect the sources that remain available.
 */
function mergeCustomAgentSources(
  rootDir: string,
  extendsValue: string | string[] | undefined,
  userSources: CustomAgentSources | undefined,
  diagnostics?: Diagnostic[],
): CustomAgentSources {
  const inherited = loadInheritedConfig(
    rootDir,
    extendsValue,
    diagnostics,
  ).customAgentSources

  const configured = [...inherited, ...(userSources ?? [])]

  return [
    IMPLICIT_CUSTOM_AGENT_SOURCE,
    ...configured.filter((source) => source !== IMPLICIT_CUSTOM_AGENT_SOURCE),
  ]
}

type CustomAgentsResult = CustomAgentsPlan & {
  diagnostics: Diagnostic[]
  /** Count of canonical agents resolved, for list/doctor projection. */
  agentCount: number
}

/**
 * Resolves and plans the custom-agents surface. When no source is configured or
 * no agent resolves, returns an empty plan (no agent file materializes), matching
 * the gating rule "writing agent definitions is only meaningful when agents
 * exist". Parse and uniqueness diagnostics are merged with planning diagnostics.
 */
function generateCustomAgents(
  options: CustomAgentsGeneratorOptions,
): CustomAgentsResult {
  const diagnostics: Diagnostic[] = []
  const mergedSources = mergeCustomAgentSources(
    options.rootDir,
    options.extends,
    options.sources,
    diagnostics,
  )

  // Safety gate (runs before any scan or plan): a configured SOURCE dir must
  // never overlap a managed OUTPUT dir, or agentplan would read AND write the
  // same folder and could clobber the user's source files. On any overlap,
  // return a fully empty plan WITHOUT scanning sources or planning removals, so
  // a (possibly deleted) source file is never mistaken for a stale owned output
  // and removed.
  diagnostics.push(
    ...detectSourceOutputOverlaps({
      rootDir: options.rootDir,
      sources: mergedSources,
    }),
  )

  if (hasErrors(diagnostics)) {
    return {
      operations: emptyOperations(),
      ledger: [],
      diagnostics,
      activeSurfaceIds: [],
      targetStatuses: [],
      agentCount: 0,
    }
  }

  const resolved = resolveCustomAgents({
    rootDir: options.rootDir,
    sources: mergedSources,
  })

  // The planner runs even with zero resolved agents: that is how stale files
  // from a previous run get removed when the last source agent is deleted. With
  // no agents and no previous custom-agent ledger entries it produces an empty
  // plan, so no agent file materializes (the gating rule still holds).
  const plan = planCustomAgentArtifacts({
    agents: resolved.agents,
    enabledHarnesses: options.enabledHarnesses,
    previousArtifacts: options.previousArtifacts,
  })

  return {
    ...plan,
    diagnostics: [...diagnostics, ...resolved.diagnostics, ...plan.diagnostics],
    agentCount: resolved.agents.length,
  }
}

export { generateCustomAgents, mergeCustomAgentSources }
export type { CustomAgentsGeneratorOptions, CustomAgentsResult }
