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
import { resolveUserPath } from '../paths.ts'
import { resolveSourcePath } from '../skills/skill-helpers.ts'
import { candidateDir, detectOverlaps } from '../source-output-guard.ts'
import type { Diagnostic } from '../diagnostics.ts'
import type { LabeledCandidate } from '../source-output-guard.ts'
import type { CustomAgentSources } from './sources.ts'

/**
 * Resolves every configured custom-agent source pattern into labeled
 * candidates. A plain (non-glob) pattern resolves to its lexical absolute path
 * even when the dir does not exist yet, so a misconfiguration is caught before
 * the dir is created. A glob pattern resolves to the concrete existing matches
 * the scanner would use, so each real repo dir is validated individually.
 */
function sourceCandidates(
  rootDir: string,
  sources: CustomAgentSources | undefined,
): LabeledCandidate[] {
  const patterns = sources ?? []
  const candidates: LabeledCandidate[] = []

  for (const pattern of patterns) {
    if (pattern.includes('*')) {
      for (const dir of resolveSourcePath({ rootDir }, pattern)) {
        candidates.push({ label: dir, dir: candidateDir(dir) })
      }

      continue
    }

    const absolute = resolveUserPath(rootDir, pattern)

    candidates.push({ label: absolute, dir: candidateDir(absolute) })
  }

  return candidates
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
