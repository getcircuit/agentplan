// Doctor checks for the custom-agents surface. The generic owned-artifact
// ledger check (doctor.ts validateOwnedArtifacts) already verifies every
// `custom-agent:*` file still matches its recorded hash on disk, so this layer
// adds what that one cannot see: config-shape validation for sources.customAgents
// and a re-plan drift check confirming the lock's custom-agent ownership set
// matches what regenerating from current sources would own. State is projected,
// never persisted beyond the ledger.

import type { AgentId } from '../agents/contract.ts'
import type { OwnedArtifact } from '../artifacts/ledger.ts'
import { error as diagError } from '../diagnostics.ts'
import type { Diagnostic } from '../diagnostics.ts'
import { generateCustomAgents } from './generate.ts'
import type { CustomAgentSources } from './sources.ts'

type DoctorCustomAgentsResult = {
  diagnostics: Diagnostic[]
}

type DoctorCustomAgentsOptions = {
  rootDir: string
  sources: CustomAgentSources | undefined
  /** The user config's `extends` chain, so inherited sources resolve (fix #4). */
  extends?: string | string[]
  /** The resolved enabled-harness set (resolveAgentGate verdict, fix #1). */
  enabledTargets: Set<AgentId>
  previousArtifacts: OwnedArtifact[]
  /** The raw `sources.customAgents` config slice, for shape validation. */
  rawCustomAgentsSource: unknown
}

/**
 * Validates the `sources.customAgents` config slice shape. Custom-agent sources
 * are a flat list of source roots (global-only, no scoped concept), the same
 * shape as `sources.instructions`: when present it must be an array of strings.
 */
function validateSourceShape(raw: unknown, diagnostics: Diagnostic[]): void {
  if (raw === undefined) return
  if (!Array.isArray(raw)) {
    diagnostics.push(
      diagError(
        'config-shape-sources-custom-agents',
        'agentplan config "sources.customAgents" must be an array',
      ),
    )

    return
  }

  for (const [index, item] of raw.entries()) {
    if (typeof item !== 'string') {
      diagnostics.push(
        diagError(
          'config-shape-sources-custom-agents',
          `agentplan config sources.customAgents[${index}] must be a string`,
        ),
      )
    }
  }
}

/**
 * Re-plans the custom-agents surface and reports drift: every ownership id the
 * fresh plan wants but the lock lacks (a regenerate is owed), and every
 * `custom-agent:*` lock entry the fresh plan no longer wants (stale). This is
 * the same drift the generic ledger check would surface after a regenerate;
 * surfacing it here lets `doctor` flag the need before any write.
 */
function doctorCustomAgents(
  options: DoctorCustomAgentsOptions,
): DoctorCustomAgentsResult {
  const diagnostics: Diagnostic[] = []

  validateSourceShape(options.rawCustomAgentsSource, diagnostics)

  const result = generateCustomAgents({
    rootDir: options.rootDir,
    sources: options.sources,
    extends: options.extends,
    enabledTargets: options.enabledTargets,
    previousArtifacts: options.previousArtifacts,
  })

  // Surface parse, duplicate-name, reserved-file, and capability diagnostics.
  diagnostics.push(...result.diagnostics)

  const desiredIds = new Set(result.ledger.map((entry) => entry.id))
  const lockedIds = new Set(
    options.previousArtifacts
      .filter((entry) => entry.id.startsWith('custom-agent:'))
      .map((entry) => entry.id),
  )

  for (const id of desiredIds) {
    if (!lockedIds.has(id)) {
      diagnostics.push(
        diagError(
          'custom-agent-target-skipped',
          `custom agent artifact not yet generated: ${id}`,
          {
            fix: { kind: 'run', command: 'agentplan generate' },
          },
        ),
      )
    }
  }

  for (const id of lockedIds) {
    if (!desiredIds.has(id)) {
      diagnostics.push(
        diagError(
          'custom-agent-target-skipped',
          `stale custom agent ownership in lock: ${id}`,
          {
            fix: { kind: 'run', command: 'agentplan generate' },
          },
        ),
      )
    }
  }

  return { diagnostics }
}

export { doctorCustomAgents }
export type { DoctorCustomAgentsOptions, DoctorCustomAgentsResult }
