// Safety guard: a configured custom-agent SOURCE directory must never overlap
// a MATERIALIZED OUTPUT path (any location agentplan owns and rewrites or
// removes — not just custom-agent output dirs), or agentplan would read AND
// write the same location and could clobber or remove the user's source
// files. This module scopes the general source↔output overlap engine
// (../source-output-guard.ts) to the custom-agents source family, checked
// against EVERY materialized output in the registry (../materialized-outputs.ts).
//
// `generateCustomAgents` calls this directly (not only through the top-level
// `guardMaterializableSources` gate in generate-workspace.ts/doctor.ts) because
// it is also invoked standalone (doctor-custom-agents.ts), so a deleted or
// misconfigured source is never mistaken for a stale owned output and removed,
// regardless of entry point.

import { materializedOutputs } from '../materialized-outputs.ts'
import { candidateDir, detectOverlaps } from '../source-output-guard.ts'
import { customAgentSourceGuardTargets } from './sources.ts'
import type { Diagnostic } from '../diagnostics.ts'
import type { LabeledCandidate } from '../source-output-guard.ts'
import type { CustomAgentSources } from './sources.ts'

/**
 * Resolves every configured custom-agent source pattern into labeled candidates
 * through the SAME resolver agent resolution uses (customAgentSourceGuardTargets),
 * given the managed output paths so it can also flag an output a glob source WOULD
 * read before it exists. Each target is labeled by its concrete resolved path so a
 * diagnostic names the exact colliding dir/file (a glob source validates each
 * concrete match). Sharing the resolver keeps this standalone guard from drifting
 * from the top-level one.
 */
function sourceCandidates(
  rootDir: string,
  sources: CustomAgentSources | undefined,
  outputRelativePaths: string[],
): LabeledCandidate[] {
  return customAgentSourceGuardTargets(
    rootDir,
    sources,
    outputRelativePaths,
  ).map((target) => ({
    label: target,
    dir: candidateDir(target),
  }))
}

/**
 * Flags every overlap between a configured custom-agent source dir and a
 * managed materialized output path. Returns an error diagnostic per distinct
 * (source, output, relation) triple. An empty array means the configuration is
 * safe: sources and outputs are disjoint, so the scan/plan can proceed.
 */
function detectSourceOutputOverlaps({
  rootDir,
  sources,
}: {
  rootDir: string
  sources: CustomAgentSources | undefined
}): Diagnostic[] {
  const outputs = materializedOutputs(rootDir)

  return detectOverlaps({
    code: 'source-output-overlap',
    sources: sourceCandidates(
      rootDir,
      sources,
      outputs.map((o) => o.label),
    ),
    outputs,
    buildMessage: ({ sourceLabel, outputLabel, relation }) => ({
      summary: `Custom agent source ${sourceLabel} overlaps managed output ${outputLabel}`,
      detail:
        `SOURCE and MATERIALIZED directories must be disjoint (${relation}). ` +
        'Point sources.customAgents at a directory outside every harness ' +
        'agents output dir; the built-in source is .agentplan/agents.',
    }),
  })
}

export { detectSourceOutputOverlaps }
