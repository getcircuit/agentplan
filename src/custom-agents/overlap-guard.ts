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
 * through the SAME resolver agent resolution uses (customAgentSourceGuardTargets):
 * every resolved source dir, every resolved agent file (so a file glob that
 * resolves INTO a managed output dir is caught — a literal-string comparison of
 * the pattern would miss it), and each pattern's literal path (so a source
 * pointing at an output that does not exist yet is still caught). Sharing the
 * resolver keeps this standalone guard from drifting from the top-level one.
 *
 * Each target is labeled by its concrete resolved path so a diagnostic names the
 * exact colliding dir/file (a glob source validates each concrete match). A file
 * glob into an output can therefore surface both its resolved file and its
 * literal pattern as separate findings; that is informative, not a bug.
 */
function sourceCandidates(
  rootDir: string,
  sources: CustomAgentSources | undefined,
): LabeledCandidate[] {
  return customAgentSourceGuardTargets(rootDir, sources).map((target) => ({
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
  return detectOverlaps({
    code: 'source-output-overlap',
    sources: sourceCandidates(rootDir, sources),
    outputs: materializedOutputs(rootDir),
    buildMessage: ({ sourceLabel, outputLabel, relation }) => ({
      summary: `Custom agent source ${sourceLabel} overlaps managed output ${outputLabel}`,
      detail:
        `SOURCE and MATERIALIZED directories must be disjoint (${relation}). ` +
        'Point sources.customAgents at a directory outside every harness ' +
        'agents output dir (the default is .agents/agents).',
    }),
  })
}

export { detectSourceOutputOverlaps }
