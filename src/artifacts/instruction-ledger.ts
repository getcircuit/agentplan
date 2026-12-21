import type { OwnedArtifact } from './ledger.ts'
import type { ArtifactOutcome } from './materialize.ts'

/** Canonical instructions share the same file ownership as harness bridges. */
export const CANONICAL_INSTRUCTIONS_ID = 'instructions:canonical'

/**
 * The lock id for a project instruction file, such as `instructions:claude-code`
 * for CLAUDE.md. Derived from the surface's own `surfaceId`, not the adapter
 * id, so one adapter can own several instruction files.
 */
export function instructionLedgerId(surfaceId: string): string {
  return `instructions:${surfaceId}`
}

/**
 * The lock id for a surface's user-level instruction file, such as
 * `instructions-home:codex` for ~/.codex/AGENTS.md. Kept apart from the
 * project id so a home config never claims a project record.
 */
export function homeInstructionLedgerId(surfaceId: string): string {
  return `instructions-home:${surfaceId}`
}

/** Whether a lock id names an instruction file, in a project or at home. */
export function isInstructionLedgerId(id: string): boolean {
  return id.startsWith('instructions:') || id.startsWith('instructions-home:')
}

/** Historical and desired file claims for one instruction generation. */
export type InstructionOwnership = {
  prior: Extract<OwnedArtifact, { kind: 'file' }>[]
  desired: Extract<OwnedArtifact, { kind: 'file' }>[]
}

/** Records successful writes, retaining historical proof on every decline. */
export function deriveInstructionLedger(
  ownership: InstructionOwnership,
  outcomes: ArtifactOutcome[],
): OwnedArtifact[] {
  const desiredByPath = new Map(
    ownership.desired.map((entry) => [entry.path, entry]),
  )
  const priorByPath = new Map(
    ownership.prior.map((entry) => [entry.path, entry]),
  )
  const outcomeByPath = new Map(
    outcomes.map((outcome) => [outcome.rootRelativePath, outcome]),
  )
  const ledger: OwnedArtifact[] = []

  for (const filePath of new Set([
    ...priorByPath.keys(),
    ...desiredByPath.keys(),
  ])) {
    const desired = desiredByPath.get(filePath)
    const prior = priorByPath.get(filePath)
    const outcome = outcomeByPath.get(filePath)
    if (
      desired &&
      outcome?.operation === 'write' &&
      (outcome.result === 'applied' || outcome.result === 'unchanged')
    ) {
      ledger.push(desired)
    } else if (
      prior &&
      !(
        outcome?.operation === 'remove' &&
        (outcome.result === 'applied' || outcome.result === 'missing')
      )
    ) {
      ledger.push(prior)
    }
  }
  return ledger
}
