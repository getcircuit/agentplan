// Doctor checks for the custom-agents surface. The generic owned-artifact
// ledger check (doctor.ts validateOwnedArtifacts) already verifies every
// `custom-agent:*` file still matches its recorded hash on disk, so this layer
// adds what that one cannot see: config-shape validation for sources.customAgents
// and a re-plan drift check confirming the lock's custom-agent ownership set
// matches what regenerating from current sources would own. State is projected,
// never persisted beyond the ledger.

import { type AgentId } from '../agents/index.ts'
import { type OwnedArtifact } from '../artifacts/ledger.ts'
import { type Diagnostic, error as diagError } from '../diagnostics.ts'
import { isRecord } from '../validation.ts'
import { generateCustomAgents } from './generate.ts'
import { type CustomAgentSources } from './sources.ts'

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
 * are global-only: `global` must be an array, and any other key (notably the
 * removed `scoped`) is an unknown-key error. There is no compatibility path for
 * `scoped`.
 */
function validateSourceShape(raw: unknown, diagnostics: Diagnostic[]): void {
  if (raw === undefined) return
  if (!isRecord(raw)) {
    diagnostics.push(
      diagError(
        'custom-agent-config-unknown-key',
        'agentplan config "sources.customAgents" must be an object',
      ),
    )
    return
  }
  for (const key of Object.keys(raw)) {
    if (key !== 'global') {
      diagnostics.push(
        diagError(
          'custom-agent-config-unknown-key',
          `agentplan config "sources.customAgents" has unknown key: ${key}`,
        ),
      )
    }
  }
  if (raw.global !== undefined && !Array.isArray(raw.global)) {
    diagnostics.push(
      diagError(
        'custom-agent-config-unknown-key',
        'agentplan config "sources.customAgents.global" must be an array',
      ),
    )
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
