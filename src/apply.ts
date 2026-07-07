// The write transaction for a generate run. The engine owns the ordering,
// the ownership-proven artifact writes, and the single ledger write at the
// end; the CLI's job ends at argv parsing and report formatting. Keeping the
// sequencing here means a second frontend cannot get it wrong.

import fs from 'node:fs'
import path from 'node:path'

import { materializeArtifacts } from './artifacts/materialize.ts'
import type {
  ArtifactOperations,
  ArtifactOutcome,
} from './artifacts/materialize.ts'
import {
  buildOwnedEntryLedgerRecord,
  executeOwnedEntryOperation,
} from './artifacts/owned-entry.ts'
import type {
  OwnedEntryOperation,
  OwnedEntryOutcome,
} from './artifacts/owned-entry.ts'
import type { SurfacePlan } from './artifacts/surface-plan.ts'
import { removeLegacySkillPackages } from './skills/runtime-artifacts.ts'
import type { SkillRuntimePlan } from './skills/runtime-artifacts.ts'
import { normalizedRelativePath, siblingGeneratedPath } from './paths.ts'
import type { GenerateResult } from './generate.ts'
import {
  computeManagedGitignoreEntries,
  reconcileManagedGitignore,
  stripManagedGitignore,
} from './gitignore-block.ts'
import type { GitignoreWriteResult } from './gitignore-block.ts'
import { warning } from './diagnostics.ts'
import type { Diagnostic } from './diagnostics.ts'
import { parseOwnedArtifacts } from './artifacts/ledger.ts'
import type { OwnedArtifact } from './artifacts/ledger.ts'
import { isRecord } from './validation.ts'
import { writeAtomic, writeIfChanged } from './write-atomic.ts'

/**
 * The slice of a skills generation result the transaction needs. Structural
 * on purpose: apply consumes outputs, it does not depend on how the skills
 * generator produces them.
 */
type SkillOutputs = {
  schema: { skillsProperty: Record<string, unknown> } | null
  runtime: SkillRuntimePlan
  dryRun?: boolean
}

/**
 * The slice of a custom-agents generation result the transaction needs:
 * artifact operations (file writes and stale removals) and the per-file
 * ownership ledger. Structural on purpose, like SkillOutputs.
 */
type CustomAgentsOutputs = {
  operations: ArtifactOperations
  ledger: OwnedArtifact[]
}

type ApplyResult = {
  /** Per-operation MCP outcomes, for reports that describe what happened. */
  mcpOutcomes: ArtifactOutcome[]
  /** Outcomes for harness surfaces (instruction copies, bridge symlinks). */
  harnessOutcomes: ArtifactOutcome[]
  /** Outcomes for the skills runtime (package symlinks, proxies, cleanup). */
  skillOutcomes: ArtifactOutcome[]
  /** Outcomes for the custom-agent files (per-harness writes, stale removals). */
  customAgentOutcomes: ArtifactOutcome[]
  /**
   * Per-file outcomes for grouped owned-entry operations (per-entry splices into
   * user-owned native config files). Empty for every run today: no production
   * surface emits owned-entry operations yet. Carried so a report can describe
   * per-entry results once a strategy-backed surface lands.
   */
  ownedEntryOutcomes: OwnedEntryOutcome[]
  /**
   * What happened to AGENTS.md: 'updated' when written or rewritten,
   * 'unchanged' when the desired content was already on disk, null when this
   * run produced no AGENTS.md content. AGENTS.md is not ledger-owned, so this
   * is a plain discriminated value rather than an ArtifactOutcome.
   */
  agentsOutcome: 'updated' | 'unchanged' | null
  /**
   * A warning when the managed `.gitignore` block could not be reconciled or
   * stripped because its markers are malformed (a stray or duplicate marker, a
   * lone marker, two blocks, or an out-of-order pair). The reconcile/strip fails
   * closed and leaves the file untouched; this diagnostic tells the user to
   * repair it by hand. null when the block was well-formed or absent.
   */
  gitignoreDiagnostic: Diagnostic | null
}

/**
 * The shared warning for a malformed managed `.gitignore` block. Both the
 * generate path (here) and the clean path (clean.ts) raise the identical
 * diagnostic so the user sees one consistent repair instruction whichever
 * command surfaced the anomaly.
 */
function gitignoreMalformedWarning(): Diagnostic {
  return warning(
    'gitignore-block-malformed',
    'agentplan .gitignore block is malformed (stray or duplicate marker); left untouched, repair it manually',
    {
      detail:
        'The .gitignore must contain at most one "# BEGIN agentplan ... # END agentplan" pair. ' +
        'A stray, duplicate, or out-of-order marker (often the result of a merge that added the block twice) ' +
        'makes the managed region ambiguous, so agentplan left the file untouched rather than risk deleting your lines. ' +
        'Remove the extra markers so exactly one well-formed block remains, then run generate again.',
    },
  )
}

/**
 * Maps a reconcile/strip result to the diagnostic the caller should surface.
 * Only the fail-closed 'malformed' case is user-facing; the write outcomes are
 * already reflected in the change summary.
 */
function gitignoreDiagnosticFor(
  result: GitignoreWriteResult,
): Diagnostic | null {
  return result === 'malformed' ? gitignoreMalformedWarning() : null
}

/**
 * Applies a successful generate run to disk, in this order: the user config
 * (only when it was just created), AGENTS.md, the MCP artifacts, the harness
 * surfaces (instruction copies, bridge symlinks), the skills runtime, the
 * unified lock, and the schema. The lock write follows every artifact write,
 * including the skills runtime, so a crash in between leaves artifacts whose
 * byte-identical content the next run re-adopts, never a ledger that claims
 * files that were not written. This lock-written-last ordering is load-bearing
 * for the non-clobber ownership invariant and is pinned by a test, so do not
 * reorder the lock write earlier in this function.
 *
 * Recovery from a mid-run kill (the process dies after some artifacts are
 * written but before the lock lands) is simply to rerun `agentplan generate`:
 * the next run re-adopts the already-written artifacts as managed (their bytes
 * match what it would write, so they read as unchanged) and writes the lock that
 * records them. No partial state needs manual cleanup.
 */
function applyGenerateOutputs({
  configPath,
  result,
  skillOutputs,
  customAgentsOutputs,
}: {
  configPath: string
  result: GenerateResult
  skillOutputs: SkillOutputs | null
  customAgentsOutputs?: CustomAgentsOutputs | null
}): ApplyResult {
  if (result.dryRun) {
    throw new Error('applyGenerateOutputs requires a non-dry-run result')
  }

  const rootDir = path.dirname(path.resolve(configPath))

  if (result.configCreated && result.defaultConfigContent) {
    fs.mkdirSync(path.dirname(configPath), { recursive: true })
    writeAtomic(configPath, result.defaultConfigContent)
  }

  let agentsOutcome: 'updated' | 'unchanged' | null = null

  if (result.agentsContent !== null) {
    const agentsPath = path.join(rootDir, 'AGENTS.md')
    const previousContent = fs.existsSync(agentsPath)
      ? fs.readFileSync(agentsPath, 'utf8')
      : null

    // Write only when the content actually changed so the reported outcome and
    // the file's mtime both stay truthful.
    if (previousContent === result.agentsContent) {
      agentsOutcome = 'unchanged'
    } else {
      writeAtomic(agentsPath, result.agentsContent)
      agentsOutcome = 'updated'
    }
  }

  // The pre-lock materialized surfaces, in fixed write order: the surface plans
  // from generate (mcp, then harness) followed by custom agents. Each surface
  // runs through its own executor pass, so the operation sequence is
  // surface-major: a surface's removals and writes complete before the next
  // surface begins. Adding a future pre-lock surface is additive to this array.
  const preLockSurfaces: SurfacePlan[] = [
    ...result.surfacePlans,
    ...(customAgentsOutputs
      ? [
          {
            surfaceId: 'customAgents',
            operations: customAgentsOutputs.operations,
            ledger: customAgentsOutputs.ledger,
            diagnostics: [],
          },
        ]
      : []),
  ]

  assertSurfacesDisjoint(collisionCheckSurfaces(preLockSurfaces, skillOutputs))

  // Execute one surface at a time, in array order, collecting each surface's
  // outcomes directly from its own executor call. A surface's whole-file
  // operations run first, then its grouped owned-entry operations (per-entry
  // splices into user-owned native config files); both share the surface's
  // transaction slot, so the surface-major ordering holds for both kinds. The
  // owned-entry ledger records are built here, AFTER execution, from the
  // per-entry outcomes (only applied/unchanged entries are claimed), never
  // plan-derived like the whole-file ledger.
  const outcomesBySurface = new Map<string, ArtifactOutcome[]>()
  const ownedEntryOutcomes: OwnedEntryOutcome[] = []
  const ownedEntryLedger: OwnedArtifact[] = []

  for (const surface of preLockSurfaces) {
    outcomesBySurface.set(
      surface.surfaceId,
      materializeArtifacts({ operations: surface.operations, rootDir }),
    )

    for (const operation of surface.ownedEntryOperations ?? []) {
      const outcome = executeOwnedEntryOperation(operation, rootDir)
      ownedEntryOutcomes.push(outcome)

      const record = buildOwnedEntryLedgerRecord(operation, outcome)
      if (record) ownedEntryLedger.push(record)
    }
  }

  const mcpOutcomes = outcomesBySurface.get('mcp') ?? []
  const harnessOutcomes = outcomesBySurface.get('harness') ?? []
  const customAgentOutcomes = outcomesBySurface.get('customAgents') ?? []

  // Materialize the skills runtime before the lock so the lock is written only
  // after every artifact it claims is on disk. The lock already records the
  // skills runtime ledger, so writing it first would leave a ledger claiming
  // skill artifacts that a failed skills apply never created.
  const skillOutcomes =
    skillOutputs && !skillOutputs.dryRun
      ? applySkillRuntime(rootDir, skillOutputs.runtime)
      : []

  // The unified artifacts ledger holds every surface's ownership records:
  // harness entries from the instructions engine, skill entries from the
  // skills planner, and custom-agent file entries from the custom-agents
  // planner. Built before the lock write so the same set drives both the lock
  // and the `.gitignore` reconcile (the owned paths are known once here).
  const ledgerArtifacts = result.lock
    ? [
        ...result.lock.artifacts,
        ...(skillOutputs
          ? ownedSkillLedger(skillOutputs.runtime.ledger, skillOutcomes)
          : []),
        ...(customAgentsOutputs ? customAgentsOutputs.ledger : []),
        // Owned-entry records are built from post-execution outcomes above, so
        // they are appended here rather than sourced from result.lock.artifacts
        // (which is plan-derived and carries no owned-entry records).
        ...ownedEntryLedger,
      ]
    : []

  if (result.lock !== null) {
    const lockPath = siblingGeneratedPath(configPath, 'lock.json')
    const lock = {
      ...result.lock,
      artifacts: ledgerArtifacts,
    }

    // Skip the write when the lock bytes are unchanged so a no-op generate (one
    // that materialized nothing) does not churn the lock's mtime and contradict
    // its own "No changes" report. collectChanges already ignores the lock and
    // schema, so a stable run reports no change; this keeps the files in step.
    writeIfChanged(lockPath, `${JSON.stringify(lock, null, 2)}\n`)
  }

  const schemaPath = siblingGeneratedPath(configPath, 'schema.json')

  if (result.schema !== null) {
    writeIfChanged(
      schemaPath,
      `${JSON.stringify(
        withSkillsSchemaProperty(result.schema, skillOutputs),
        null,
        2,
      )}\n`,
    )
  }

  // The managed `.gitignore` block, reconciled AFTER the lock and schema are on
  // disk (the owned paths are settled). The owned set is the ledger artifacts
  // plus the three files agentplan always writes at the root (AGENTS.md, the
  // lock, the schema), which are not ledger-owned but must still be ignored.
  // writeIfChanged keeps a settled tree from churning the file. When the flag is
  // off we STRIP any block a prior run left, so toggling it off cleans up.
  let gitignoreResult: GitignoreWriteResult

  if (result.manageGitignore) {
    const lockPath = siblingGeneratedPath(configPath, 'lock.json')
    // Each path is made absolute first (AGENTS.md is root-relative; the lock and
    // schema are already absolute) so path.relative measures from rootDir, never
    // from a process.cwd() that may sit elsewhere (e.g. `.acme-workspace`).
    const alwaysWritten = [
      path.join(rootDir, 'AGENTS.md'),
      lockPath,
      schemaPath,
    ].map((filePath) =>
      normalizedRelativePath(path.relative(rootDir, filePath)),
    )

    const entries = computeManagedGitignoreEntries([
      ...ledgerArtifacts.map((artifact) => artifact.path),
      ...alwaysWritten,
    ])

    gitignoreResult = reconcileManagedGitignore(rootDir, entries)
  } else {
    gitignoreResult = stripManagedGitignore(rootDir)
  }

  return {
    mcpOutcomes,
    harnessOutcomes,
    skillOutcomes,
    customAgentOutcomes,
    ownedEntryOutcomes,
    agentsOutcome,
    gitignoreDiagnostic: gitignoreDiagnosticFor(gitignoreResult),
  }
}

/**
 * Fails loudly when two pre-lock surfaces target the same artifact path.
 * Per-surface execution already keeps outcomes correctly attributed, but a
 * cross-surface path collision is a real bug: two surfaces would each claim
 * ownership of the same file and race to write it. Surfaces own disjoint path
 * spaces by design, so a collision means a planning mistake, not a tolerable
 * case.
 */
/**
 * The surface set the collision check must cover. The skills runtime
 * materializes through its own executor pass (applySkillRuntime), not the
 * preLockSurfaces loop, so it never rode along in the disjointness check even
 * though its artifact paths must be disjoint from every other surface: a harness
 * bridge or custom-agent file that writes where a skill symlink lands would
 * clobber it and corrupt the ownership ledger. Fold its plan in here so the
 * check sees it — the runtime is still materialized separately.
 */
function collisionCheckSurfaces(
  preLockSurfaces: SurfacePlan[],
  skillOutputs: SkillOutputs | null,
): SurfacePlan[] {
  if (!skillOutputs) return preLockSurfaces

  return [
    ...preLockSurfaces,
    {
      surfaceId: 'skills',
      operations: skillOutputs.runtime.operations,
      ledger: skillOutputs.runtime.ledger,
      diagnostics: [],
    },
  ]
}

function assertSurfacesDisjoint(surfaces: SurfacePlan[]): void {
  const ownerByPath = new Map<string, string>()

  for (const surface of surfaces) {
    for (const artifactPath of surfacePaths(surface)) {
      const existingOwner = ownerByPath.get(artifactPath)

      if (existingOwner !== undefined && existingOwner !== surface.surfaceId) {
        throw new Error(
          `Surface path collision: "${artifactPath}" is targeted by both ` +
            `surface "${existingOwner}" and surface "${surface.surfaceId}". ` +
            'Each pre-lock surface must own a disjoint set of artifact paths.',
        )
      }

      ownerByPath.set(artifactPath, surface.surfaceId)
    }

    assertOwnedEntryPathsDisjointWithinSurface(surface)
  }
}

/**
 * Fails loudly when ONE surface targets the same file both as a whole-file
 * artifact and as an owned-entry operation (or via two owned-entry operations).
 * The cross-surface check above cannot see this: it keys ownership by surfaceId,
 * so a same-surface duplicate sails through. But the two kinds contradict each
 * other on the same path — a whole-file write claims every byte (`mcp:<id>`)
 * while an owned-entry operation promises the user owns the file and agentplan
 * only its entries (`mcp-entries:<id>`). Letting both run would whole-file-write
 * the file, splice it, and double-claim it under both ledger ids, breaking the
 * design-04 ownership inversion. Two owned-entry operations for one file are
 * equally a planning bug: all managed entries for a file must be grouped into a
 * single operation, never independent edits. Paths are normalized so a spelling
 * variant (`./opencode.json`) cannot dodge the comparison.
 */
function assertOwnedEntryPathsDisjointWithinSurface(
  surface: SurfacePlan,
): void {
  const ownedOperations = surface.ownedEntryOperations ?? []

  if (ownedOperations.length === 0) return

  const { operations } = surface
  const wholeFilePaths = new Set(
    [
      ...operations.writes.map((write) => write.rootRelativePath),
      ...operations.removals.map((removal) => removal.rootRelativePath),
      ...operations.linkWrites.map((write) => write.rootRelativePath),
      ...operations.linkRemovals.map((removal) => removal.rootRelativePath),
    ].map((artifactPath) => path.normalize(artifactPath)),
  )

  const seenOwnedPaths = new Set<string>()

  for (const operation of ownedOperations) {
    const normalized = path.normalize(operation.rootRelativePath)

    if (wholeFilePaths.has(normalized)) {
      throw new Error(
        `Surface path collision: "${operation.rootRelativePath}" is targeted ` +
          `by surface "${surface.surfaceId}" both as a whole-file artifact and ` +
          'as an owned-entry operation. A file is either wholly owned or ' +
          'user-owned with managed entries, never both.',
      )
    }

    if (seenOwnedPaths.has(normalized)) {
      throw new Error(
        `Surface path collision: "${operation.rootRelativePath}" appears in ` +
          `two owned-entry operations of surface "${surface.surfaceId}". All ` +
          'managed entries for one file must be grouped into a single operation.',
      )
    }

    seenOwnedPaths.add(normalized)
  }
}

/**
 * The root-relative paths a surface touches as outcome-producing work: whole-file
 * writes, removals, link writes, and link removals, plus each grouped owned-entry
 * operation's target file. ensureDirs produce no outcomes, so they are ignored.
 *
 * Owned-entry paths join the same collision space at FILE granularity: exactly
 * one surface may own a given file's managed entries (design-04). A sibling
 * surface writing DIFFERENT files beside it — the codex custom-agents surface
 * writes `.codex/agents/*.toml` next to the codex MCP surface's
 * `.codex/config.toml` — has disjoint paths and keeps passing; only two surfaces
 * naming the same path collide.
 */
function surfacePaths(surface: SurfacePlan): string[] {
  const { operations } = surface
  return [
    ...operations.writes.map((write) => write.rootRelativePath),
    ...operations.removals.map((removal) => removal.rootRelativePath),
    ...operations.linkWrites.map((write) => write.rootRelativePath),
    ...operations.linkRemovals.map((removal) => removal.rootRelativePath),
    ...(surface.ownedEntryOperations ?? []).map(
      (operation) => operation.rootRelativePath,
    ),
  ]
}

/**
 * The skills-only transaction, used by `agentplan skills generate`: execute
 * the runtime plans, refresh the skill-owned ledger entries in the
 * already-written lock, and merge the skill schema property, without disturbing
 * the rest of the generated files.
 */
function applySkillOutputs(
  configPath: string,
  skillOutputs: SkillOutputs,
): void {
  const rootDir = path.dirname(path.resolve(configPath))

  const skillOutcomes = skillOutputs.dryRun
    ? []
    : applySkillRuntime(rootDir, skillOutputs.runtime)

  const lockPath = siblingGeneratedPath(configPath, 'lock.json')

  if (fs.existsSync(lockPath)) {
    const lock: unknown = JSON.parse(fs.readFileSync(lockPath, 'utf8'))

    if (isRecord(lock)) {
      // Replace only the skill-owned ledger entries; harness entries written
      // by the full generate stay untouched.
      const keptArtifacts = (
        Array.isArray(lock.artifacts) ? lock.artifacts : []
      ).filter(
        (entry) =>
          !isRecord(entry) ||
          typeof entry.id !== 'string' ||
          !entry.id.startsWith('skill:'),
      )

      // Skip the rewrite when the merged lock is byte-identical, so a skills
      // generate that changes nothing leaves the lock's mtime untouched.
      writeIfChanged(
        lockPath,
        `${JSON.stringify(
          {
            ...lock,
            artifacts: [
              ...keptArtifacts,
              ...ownedSkillLedger(skillOutputs.runtime.ledger, skillOutcomes),
            ],
          },
          null,
          2,
        )}\n`,
      )
    }
  }

  const schemaPath = siblingGeneratedPath(configPath, 'schema.json')

  if (skillOutputs.schema && fs.existsSync(schemaPath)) {
    const schema: unknown = JSON.parse(fs.readFileSync(schemaPath, 'utf8'))

    if (isRecord(schema)) {
      writeIfChanged(
        schemaPath,
        `${JSON.stringify(
          withSkillsSchemaProperty(schema, { schema: skillOutputs.schema }),
          null,
          2,
        )}\n`,
      )
    }
  }
}

/** Returns the schema with the skills property merged in, when there is one. */
function withSkillsSchemaProperty(
  schema: Record<string, unknown>,
  skillOutputs: { schema: SkillOutputs['schema'] } | null,
): Record<string, unknown> {
  if (!skillOutputs?.schema || !isRecord(schema.properties)) {
    return schema
  }

  return {
    ...schema,
    properties: {
      ...schema.properties,
      skills: skillOutputs.schema.skillsProperty,
    },
  }
}

/**
 * The skill ledger entries agentplan actually owns after apply: an entry is
 * kept only when its runtime operation did not DECLINE. A declined op means a
 * user-owned file, dir, or symlink blocked the write, so recording the entry
 * would make the lock falsely claim ownership of the user's path — which a
 * later doctor or clean run would then act on. Correlated by root-relative path
 * (`OwnedArtifact.path` === `ArtifactOutcome.rootRelativePath`).
 */
function ownedSkillLedger(
  ledger: OwnedArtifact[],
  outcomes: ArtifactOutcome[],
): OwnedArtifact[] {
  const declined = new Set(
    outcomes
      .filter((outcome) => outcome.result === 'declined')
      .map((outcome) => outcome.rootRelativePath),
  )

  return ledger.filter((entry) => !declined.has(entry.path))
}

/**
 * Executes the skills runtime plan: legacy package cleanup, then the ops.
 * Returns one outcome per change so the generate report can describe the
 * skills runtime symmetrically with the other surfaces. Legacy package
 * removals are surfaced as applied 'remove' outcomes.
 */
function applySkillRuntime(
  rootDir: string,
  runtime: SkillRuntimePlan,
): ArtifactOutcome[] {
  const legacyRemoved = removeLegacySkillPackages(
    rootDir,
    runtime.legacyRemovals,
  )

  const legacyOutcomes: ArtifactOutcome[] = legacyRemoved.map((path) => ({
    rootRelativePath: path,
    operation: 'remove',
    result: 'applied',
  }))

  const runtimeOutcomes = materializeArtifacts({
    operations: runtime.operations,
    rootDir,
  })

  return [...legacyOutcomes, ...runtimeOutcomes]
}

/**
 * Reads the previous ownership ledger from the lock's artifacts section, for
 * callers outside the instructions engine (the skills generator). Entries
 * missing their proof field are reporting residue and are dropped.
 */
function readLockOwnedArtifacts(configPath: string): OwnedArtifact[] {
  const lockPath = siblingGeneratedPath(configPath, 'lock.json')

  if (!fs.existsSync(lockPath)) return []
  try {
    const lock: unknown = JSON.parse(fs.readFileSync(lockPath, 'utf8'))

    // Route through the canonical parser so the same root-containment guard
    // (parseOwnedArtifacts drops paths that escape the root) applies here as
    // in the instructions engine; a second hand-rolled parser previously
    // omitted that guard, letting a crafted lock path remove a file outside
    // the workspace during cleanup.
    return parseOwnedArtifacts(isRecord(lock) ? lock.artifacts : undefined)
  } catch {
    return []
  }
}

export {
  applyGenerateOutputs,
  applySkillOutputs,
  assertSurfacesDisjoint,
  collisionCheckSurfaces,
  ownedSkillLedger,
  readLockOwnedArtifacts,
}
export type { ApplyResult, CustomAgentsOutputs, SkillOutputs }
