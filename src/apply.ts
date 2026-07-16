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
  computeOwnedEntryEdit,
  declineWholeOperation,
  executeFileSteps,
} from './artifacts/owned-entry.ts'
import { deriveNativeFileLedger } from './artifacts/native-file-ledger.ts'
import type { NativeFileArtifact } from './artifacts/native-file-ledger.ts'
import type {
  FileStep,
  OwnedEntryOperation,
  OwnedEntryOutcome,
} from './artifacts/owned-entry.ts'
import {
  computeSettingsMergeEdit,
  declinedSettingsMergeEdit,
} from './settings/settings-merge.ts'
import type {
  SettingsArrayDeclined,
  SettingsMergeEdit,
  SettingsMergeOperation,
} from './settings/settings-merge.ts'
import { retainDatetimeDeclinedEntryHashes } from './settings/settings-plan.ts'
import type { SettingsEntriesRetention } from './settings/settings-plan.ts'
import type { SurfacePlan } from './artifacts/surface-plan.ts'
import {
  materializeManagedPackages,
  removeLegacySkillPackages,
} from './skills/runtime-artifacts.ts'
import type { SkillRuntimePlan } from './skills/runtime-artifacts.ts'
import {
  isCaseInsensitiveFilesystem,
  normalizedRelativePath,
  siblingGeneratedPath,
} from './paths.ts'
import type { GenerateResult } from './generate.ts'
import {
  computeManagedGitignoreEntries,
  reconcileManagedGitignore,
  stripManagedGitignore,
} from './gitignore-block.ts'
import type { GitignoreWriteResult } from './gitignore-block.ts'
import { error, warning } from './diagnostics.ts'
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

/**
 * The slice of the native-files surface the transaction needs. Unlike
 * custom-agents this carries NO plan-derived ledger: native files use normal
 * whole-file operations (standard executor) but an OUTCOME-based ledger, like
 * owned-entries — a declined squatter or a drifted file must not be recorded.
 * So `operations` executes through the standard surface loop, then the ledger
 * is rebuilt here from `desired`, `prior`, and the write/removal outcomes via
 * `deriveNativeFileLedger` (design-05 transition table). Structural on purpose.
 */
type NativeFilesOutputs = {
  operations: ArtifactOperations
  /** What the plan wanted to write; its proof is recorded only on success. */
  desired: NativeFileArtifact[]
  /** The prior lock's native-file records, for the retain/drop transitions. */
  prior: NativeFileArtifact[]
}

/**
 * The slice of the settings surface the transaction needs: the grouped owned-entry
 * operations that splice owned top-level keys into user-owned config files
 * (design-06). Structural on purpose, like the other surface slices. They ride
 * their OWN surface plan (surfaceId 'settings') in the pre-lock loop, executed
 * through the same owned-entry executor as the MCP operations and after them, so
 * on a co-hosted file (`.codex/config.toml`, `opencode.json`,
 * `.gemini/settings.json`) the MCP block is spliced first and the settings op
 * re-reads it and preserves it. The two surfaces own disjoint top-level key-spaces
 * of the one file (the cross-op disjointness check proves it), and each records a
 * distinct `settings-entries:<id>` / `mcp-entries:<id>` lock entry.
 */
type SettingsOutputs = {
  operations: OwnedEntryOperation[]
  /**
   * The array-element merge operations (design-08): array-containing owned keys
   * spliced by element provenance. They fold into the same per-file write as
   * `operations` through `executeFileSteps`, so a co-hosted file's array-free and
   * array-containing keys land in one transaction.
   */
  mergeOperations: SettingsMergeOperation[]
  /**
   * The prior whole-value hashes to RETAIN for datetime-pre-declined keys
   * (design-08 MAJOR). Merged into the settings ledger records AFTER the shared
   * owned-entry builder runs, so a pre-declined key agentplan still owns is never
   * orphaned while the shared owned-entry / MCP ledger path stays untouched.
   */
  datetimeRetentions: SettingsEntriesRetention[]
}

/**
 * An owned-entry outcome tagged with the surface that produced it: 'mcp' for a
 * managed MCP server block, 'settings' for managed top-level settings keys. Both
 * ride the one flat outcomes list, so this tag is what lets the report split them
 * back into their own report sections.
 */
type SurfacedOwnedEntryOutcome = OwnedEntryOutcome & { surfaceId: string }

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
   * Outcomes for the native-file surface (whole-file writes and stale removals).
   * Empty when no `nativeFiles` are configured and none were previously owned.
   */
  nativeFileOutcomes: ArtifactOutcome[]
  /**
   * Per-file outcomes for grouped owned-entry operations (per-entry splices into
   * user-owned native config files). Populated by the MCP surface and the
   * settings surface, which both emit owned-entry operations; consumed by the
   * change summary and report to describe per-entry results. Each outcome carries
   * the `surfaceId` ('mcp' or 'settings') of the surface that produced it, so the
   * report can render MCP entries and settings keys under their own headers
   * instead of lumping a settings write under the MCP section.
   */
  ownedEntryOutcomes: SurfacedOwnedEntryOutcome[]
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
  /**
   * One error per settings target whose owned-entry operation was DECLINED at the
   * file level (fileResult 'declined'): the file could not be parsed, a
   * containment guard refused it, or its layout prevented a clean per-key splice.
   * A declined settings write leaves the target's owned keys unwritten, so this
   * makes the failure LOUD instead of silent. Empty in the common case (applied,
   * unchanged, or a quiet per-key drift decline). Merged into the run's one
   * diagnostic channel by the caller, exactly like `gitignoreDiagnostic`.
   */
  settingsDeclinedDiagnostics: Diagnostic[]
  /**
   * One entry per array element the design-08 merge preserved and left to the
   * user instead of merging (a `user-squatter-collision` or an
   * `owned-element-removed`), tagged with the target file. The caller turns each
   * into a `settings-array-merge-declined` WARNING and the generate report groups
   * them under a "Settings array merge:" note. Empty in the common case (every
   * element merged cleanly). Never fatal.
   */
  settingsArrayMergeDeclined: (SettingsArrayDeclined & {
    rootRelativePath: string
  })[]
  /**
   * One entry per owned settings key the design-08 merge left untouched because
   * rewriting it would re-serialize a TOML datetime (losing precision/offset),
   * tagged with the target file. The caller turns each into a
   * `settings-array-merge-datetime-unsupported` WARNING. Empty in the common case
   * (no owned key touches a datetime). Never fatal.
   */
  settingsArrayMergeDatetimeDeclined: {
    rootRelativePath: string
    key: string
  }[]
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
 * (only when it was just created), the cross-surface disjointness preflight,
 * AGENTS.md, the MCP artifacts, the harness surfaces (instruction copies, bridge
 * symlinks), the custom-agent files, the native files, the skills runtime, the
 * unified lock, and the schema. The preflight runs BEFORE any output is written,
 * so a cross-surface path collision (e.g. a native `to` colliding with a
 * custom-agent output) aborts with nothing on disk. The lock write follows every artifact write,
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
  nativeFilesOutputs,
  settingsOutputs,
}: {
  configPath: string
  result: GenerateResult
  skillOutputs: SkillOutputs | null
  customAgentsOutputs?: CustomAgentsOutputs | null
  nativeFilesOutputs?: NativeFilesOutputs | null
  settingsOutputs?: SettingsOutputs | null
}): ApplyResult {
  if (result.dryRun) {
    throw new Error('applyGenerateOutputs requires a non-dry-run result')
  }

  const rootDir = path.dirname(path.resolve(configPath))

  if (result.configCreated && result.defaultConfigContent) {
    fs.mkdirSync(path.dirname(configPath), { recursive: true })
    writeAtomic(configPath, result.defaultConfigContent)
  }

  // The pre-lock materialized surfaces, in fixed write order: the surface plans
  // from generate (mcp, then harness) followed by custom agents, then native
  // files. Each surface runs through its own executor pass, so the operation
  // sequence is surface-major: a surface's removals and writes complete before
  // the next surface begins. Adding a future pre-lock surface is additive here.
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
    ...(nativeFilesOutputs
      ? [
          {
            // Native files are normal whole-file operations but an empty
            // plan-derived ledger: their records are built AFTER execution from
            // outcomes (deriveNativeFileLedger), so a declined squatter or a
            // drifted file is never recorded.
            surfaceId: 'native-files',
            operations: nativeFilesOutputs.operations,
            ledger: [],
            diagnostics: [],
          },
        ]
      : []),
    ...(settingsOutputs &&
    (settingsOutputs.operations.length > 0 ||
      settingsOutputs.mergeOperations.length > 0)
      ? [
          {
            // Settings ride their own surface slot AFTER the mcp surface, so on a
            // co-hosted file the mcp block is spliced before the settings keys.
            // No whole-file operations (settings never owns a file) and no
            // plan-derived ledger (its records are built after execution from
            // outcomes, in the shared owned-entry loop). The whole-value ops are
            // listed BEFORE the merge ops so, within one file, a key migrating from
            // array-free to array-containing is removed by the whole-value op
            // before the merge op adopts it.
            surfaceId: 'settings',
            operations: {
              ensureDirs: [],
              writes: [],
              removals: [],
              linkWrites: [],
              linkRemovals: [],
            },
            ledger: [],
            diagnostics: [],
            ownedEntryOperations: settingsOutputs.operations,
            settingsMergeOperations: settingsOutputs.mergeOperations,
          },
        ]
      : []),
  ]

  // Preflight BEFORE any output (including AGENTS.md) is written: a native-file
  // `to` colliding with a custom-agent output must abort with nothing on disk,
  // not after AGENTS.md has already landed. This assertion previously ran after
  // the AGENTS.md write below — a latent ordering bug, harmless only because the
  // existing surfaces were already disjoint. Hoisted above the write, with
  // native files folded into the checked set.
  //
  // The check case-FOLDS its keys when the workspace filesystem is
  // case-insensitive, but only when the native surface is active: that is the
  // only surface whose targets can alias a custom-agent output by case alone
  // (its `to` is a free-form config path, not a registry-derived one). Probing
  // otherwise would add an unconditional temp-file write to every run for no
  // gain, so a run without native files stays byte-for-byte identical to before.
  const caseInsensitive = nativeFilesOutputs
    ? isCaseInsensitiveFilesystem(rootDir)
    : false

  assertSurfacesDisjoint(
    collisionCheckSurfaces(preLockSurfaces, skillOutputs),
    caseInsensitive,
  )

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

  // Owned-entry operations are grouped by their target file and executed in ONE
  // containing-file write per file (design-04 "one containing-file write per
  // apply"), BEFORE the surface loop below. A co-hosted file — an MCP block AND
  // settings keys — thus lands in a single transaction instead of two sequential
  // writes, so a crash between the two ops can never leave it half-materialized.
  // The two surfaces write DISJOINT files from these owned-entry targets, so
  // hoisting the owned-entry writes out of the per-surface interleave changes no
  // bytes. The outcome of each operation is keyed by the operation's identity so
  // the ledger, outcomes list, and diagnostics below are still assembled in the
  // original surface-major order, unchanged from before.
  const { ownedByOperation, mergeByOperation } =
    executeOwnedEntryOperationsByFile(preLockSurfaces, rootDir)

  // Execute one surface at a time, in array order, collecting each surface's
  // whole-file outcomes directly from its own executor call, then reading back
  // each owned-entry operation's already-computed outcome (the grouped write
  // above). The owned-entry ledger records are built here, AFTER execution, from
  // the per-entry outcomes (only applied/unchanged entries are claimed), never
  // plan-derived like the whole-file ledger.
  const outcomesBySurface = new Map<string, ArtifactOutcome[]>()
  const ownedEntryOutcomes: SurfacedOwnedEntryOutcome[] = []
  const ownedEntryLedger: OwnedArtifact[] = []
  const settingsDeclinedDiagnostics: Diagnostic[] = []
  const settingsArrayMergeDeclined: (SettingsArrayDeclined & {
    rootRelativePath: string
  })[] = []
  const settingsArrayMergeDatetimeDeclined: {
    rootRelativePath: string
    key: string
  }[] = []

  for (const surface of preLockSurfaces) {
    outcomesBySurface.set(
      surface.surfaceId,
      materializeArtifacts({ operations: surface.operations, rootDir }),
    )

    for (const operation of surface.ownedEntryOperations ?? []) {
      const outcome = ownedByOperation.get(operation)

      // Every owned-entry operation was grouped and executed above; a miss means
      // the grouping and the surface loop disagree on the operation set.
      if (outcome === undefined) {
        throw new Error(
          `owned-entry operation for "${operation.rootRelativePath}" has no computed outcome`,
        )
      }

      ownedEntryOutcomes.push({ ...outcome, surfaceId: surface.surfaceId })

      // A settings write DECLINED at the file level wrote zero bytes for the
      // target's owned keys. Surface it loudly: without a diagnostic the keys
      // silently never land (the exact silent-failure class design-06's splicer
      // guards against). A per-KEY drift decline is expected and quiet — the
      // fileResult is 'declined' only for a whole-operation refusal.
      if (
        surface.surfaceId === 'settings' &&
        outcome.fileResult === 'declined'
      ) {
        settingsDeclinedDiagnostics.push(
          settingsWriteDeclinedDiagnostic(operation.rootRelativePath, outcome),
        )
      }

      const record = buildOwnedEntryLedgerRecord(operation, outcome)
      if (record) ownedEntryLedger.push(record)
    }

    // Array-element merge operations (design-08) ride the same tagged outcomes
    // list as the whole-value settings ops — their per-key outcome renders under
    // the same "Settings keys:" section — but carry two extra products: the
    // element-level `settings-array:<id>` lock record, and the disputed elements
    // preserved for the user (surfaced as warnings, never fatal).
    for (const operation of surface.settingsMergeOperations ?? []) {
      const edit = mergeByOperation.get(operation)

      if (edit === undefined) {
        throw new Error(
          `settings merge operation for "${operation.rootRelativePath}" has no computed outcome`,
        )
      }

      ownedEntryOutcomes.push({ ...edit.outcome, surfaceId: surface.surfaceId })

      if (edit.outcome.fileResult === 'declined') {
        settingsDeclinedDiagnostics.push(
          settingsWriteDeclinedDiagnostic(
            operation.rootRelativePath,
            edit.outcome,
          ),
        )
      }

      if (edit.record) ownedEntryLedger.push(edit.record)

      for (const declined of edit.declined) {
        settingsArrayMergeDeclined.push({
          ...declined,
          rootRelativePath: operation.rootRelativePath,
        })
      }

      for (const key of edit.datetimeDeclined) {
        settingsArrayMergeDatetimeDeclined.push({
          rootRelativePath: operation.rootRelativePath,
          key,
        })
      }
    }
  }

  // Settings-local (design-08 BLOCKER): carry each datetime-PRE-DECLINED whole-value
  // key's prior hash forward into the settings ledger records the shared builder
  // just produced, so a key agentplan still owns (its value is left untouched on
  // disk) is not orphaned by the outcome-rebuilt lock. The retain decision is
  // RE-PROVED against the live target here — a candidate is kept only when the
  // current on-disk value still hashes to the prior hash, so a value the user edited
  // after the datetime decline is DROPPED rather than blindly re-claimed. Retention
  // ids all carry the `settings-entries:` prefix, so MCP and custom-agent records are
  // never matched and remain byte-identical — the shared owned-entry / MCP ledger
  // path is untouched.
  if (settingsOutputs) {
    retainDatetimeDeclinedEntryHashes(
      ownedEntryLedger,
      settingsOutputs.datetimeRetentions,
      rootDir,
    )
  }

  const mcpOutcomes = outcomesBySurface.get('mcp') ?? []
  const harnessOutcomes = outcomesBySurface.get('harness') ?? []
  const customAgentOutcomes = outcomesBySurface.get('customAgents') ?? []
  const nativeFileOutcomes = outcomesBySurface.get('native-files') ?? []

  // The native-file ledger is built from execution OUTCOMES, not the plan: a
  // declined squatter or a drifted file must not be recorded, and a declined
  // update must retain its prior record (design-05 transition table). The
  // surface's own SurfacePlan.ledger is empty for exactly this reason.
  const nativeFileLedger = nativeFilesOutputs
    ? deriveNativeFileLedger(
        splitNativeFileOutcomes(nativeFilesOutputs, nativeFileOutcomes),
      )
    : []

  // A relinquished native file (dropped downstream or removed from config)
  // simply falls out of `nativeFileLedger`, so the managed `.gitignore` reconcile
  // below drops its entry. That change is already visible in the report's native
  // rows (a `removed` outcome), so no extra diagnostic is warranted: a dropped
  // record only leaves the ledger when its removal applied or the file was
  // already missing (design-05 transition table), i.e. the file is gone.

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
        // (which is plan-derived and carries no owned-entry records). A disabled
        // settings target rides this same channel: its owned keys become removals,
        // so its record is rebuilt from the removal outcomes (or absent when every
        // key left), exactly like every other surface — nothing is threaded past.
        ...ownedEntryLedger,
        // Native-file records are likewise outcome-derived (built above), so
        // they join the ledger here. Being in ledgerArtifacts also enrolls them
        // in the managed `.gitignore` reconcile below.
        ...nativeFileLedger,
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
    nativeFileOutcomes,
    ownedEntryOutcomes,
    agentsOutcome,
    gitignoreDiagnostic: gitignoreDiagnosticFor(gitignoreResult),
    settingsDeclinedDiagnostics,
    settingsArrayMergeDeclined,
    settingsArrayMergeDatetimeDeclined,
  }
}

/**
 * Groups every surface's owned-entry operations by their target file and runs the
 * file coordinator once per file, returning each operation's outcome keyed by the
 * operation's identity. Grouping by the resolved absolute path is what lets a
 * co-hosted file's MCP op and settings op — which live in two DIFFERENT surfaces —
 * share one containing-file write. Insertion order into each file's group is
 * surface-major (the surfaces are iterated in `preLockSurfaces` order, MCP before
 * settings), so the operations fold in exactly the order they used to execute in,
 * and each op sees the previous op's edit — identical to the old write-then-reread.
 */
/**
 * One heterogeneous file step's product, tagged so the caller routes it back to
 * the operation that produced it: a whole-value owned-entry outcome, or a
 * design-08 array-merge edit (which additionally carries its element record and
 * declined elements). Both fold into one per-file `executeFileSteps` write.
 */
type SettingsFilePayload =
  | {
      kind: 'owned'
      operation: OwnedEntryOperation
      outcome: OwnedEntryOutcome
    }
  | {
      kind: 'merge'
      operation: SettingsMergeOperation
      edit: SettingsMergeEdit
    }

/** The owned-entry file step: wraps `computeOwnedEntryEdit`, unchanged behavior. */
function ownedEntryFileStep(
  operation: OwnedEntryOperation,
): FileStep<SettingsFilePayload> {
  return {
    rootRelativePath: operation.rootRelativePath,
    declined: () => ({
      kind: 'owned',
      operation,
      outcome: declineWholeOperation(operation),
    }),
    compute: (content, canBirth) => {
      const edit = computeOwnedEntryEdit(operation, content, canBirth)
      return {
        payload: { kind: 'owned', operation, outcome: edit.outcome },
        nextContent: edit.nextContent,
      }
    },
  }
}

/** The array-merge file step (design-08): wraps `computeSettingsMergeEdit`. */
function settingsMergeFileStep(
  operation: SettingsMergeOperation,
): FileStep<SettingsFilePayload> {
  return {
    rootRelativePath: operation.rootRelativePath,
    declined: () => ({
      kind: 'merge',
      operation,
      edit: declinedSettingsMergeEdit(operation),
    }),
    compute: (content, canBirth) => {
      const edit = computeSettingsMergeEdit(operation, content, canBirth)
      return {
        payload: { kind: 'merge', operation, edit },
        nextContent: edit.nextContent,
      }
    },
  }
}

/**
 * Groups every surface's owned-entry AND array-merge operations by their target
 * file and runs the file coordinator once per file, returning each operation's
 * product keyed by the operation's identity. Grouping by the resolved absolute
 * path is what lets a co-hosted file's MCP op, settings whole-value op, and
 * settings merge op — which live across surfaces — share ONE containing-file
 * write. Insertion order per file is surface-major, and WITHIN the settings
 * surface the whole-value ops precede the merge ops, so a key migrating between
 * the two shapes is removed before it is re-adopted (design-08). Each step sees
 * the previous step's in-memory edit, identical to the old write-then-reread.
 */
function executeOwnedEntryOperationsByFile(
  surfaces: SurfacePlan[],
  rootDir: string,
): {
  ownedByOperation: Map<OwnedEntryOperation, OwnedEntryOutcome>
  mergeByOperation: Map<SettingsMergeOperation, SettingsMergeEdit>
} {
  const stepsByFile = new Map<string, FileStep<SettingsFilePayload>[]>()

  const pushStep = (
    rootRelativePath: string,
    step: FileStep<SettingsFilePayload>,
  ): void => {
    const key = path.join(rootDir, rootRelativePath)
    const group = stepsByFile.get(key)
    if (group) group.push(step)
    else stepsByFile.set(key, [step])
  }

  for (const surface of surfaces) {
    for (const operation of surface.ownedEntryOperations ?? []) {
      pushStep(operation.rootRelativePath, ownedEntryFileStep(operation))
    }
    for (const operation of surface.settingsMergeOperations ?? []) {
      pushStep(operation.rootRelativePath, settingsMergeFileStep(operation))
    }
  }

  const ownedByOperation = new Map<OwnedEntryOperation, OwnedEntryOutcome>()
  const mergeByOperation = new Map<SettingsMergeOperation, SettingsMergeEdit>()

  for (const steps of stepsByFile.values()) {
    for (const payload of executeFileSteps(steps, rootDir)) {
      if (payload.kind === 'owned') {
        ownedByOperation.set(payload.operation, payload.outcome)
      } else {
        mergeByOperation.set(payload.operation, payload.edit)
      }
    }
  }

  return { ownedByOperation, mergeByOperation }
}

/**
 * The loud diagnostic for a settings owned-entry operation that was declined at
 * the file level. Names the target file and the owned keys that failed to land,
 * so the user knows exactly what was NOT written and why. The affected keys are
 * every desired entry (a whole-operation decline touches nothing, so all of them
 * are unwritten).
 */
function settingsWriteDeclinedDiagnostic(
  rootRelativePath: string,
  outcome: OwnedEntryOutcome,
): Diagnostic {
  const keys = outcome.entries.map((entry) => entry.name)
  const keyList = keys.length > 0 ? keys.join(', ') : '(none)'

  return error(
    'settings-write-declined',
    `settings keys could not be written to "${rootRelativePath}"`,
    {
      source: rootRelativePath,
      detail:
        `agentplan owns these keys there but the write was declined, so they were left unwritten: ${keyList}. ` +
        'The target could not be parsed, or its layout prevents a clean per-key splice ' +
        '(for example an owned object key whose sub-table is split across other tables in the file). ' +
        'Consolidate the affected table(s) into one contiguous block, then re-run generate.',
    },
  )
}

/**
 * Splits the native-file surface's raw outcomes into the write-outcome and
 * removal-outcome lists {@link deriveNativeFileLedger} expects, translating the
 * executor's `rootRelativePath` to the ledger's `path`. A write outcome is any
 * outcome whose path the plan intended to write (`desired`); a removal outcome
 * is any outcome whose path the plan scheduled for removal. The two sets are
 * disjoint by construction (the planner never both writes and removes a path).
 */
function splitNativeFileOutcomes(
  outputs: NativeFilesOutputs,
  outcomes: ArtifactOutcome[],
): {
  prior: NativeFileArtifact[]
  desired: NativeFileArtifact[]
  writeOutcomes: { path: string; result: ArtifactOutcome['result'] }[]
  removalOutcomes: { path: string; result: ArtifactOutcome['result'] }[]
} {
  const desiredPaths = new Set(outputs.desired.map((record) => record.path))
  const removalPaths = new Set(
    outputs.operations.removals.map((removal) => removal.rootRelativePath),
  )

  const writeOutcomes: { path: string; result: ArtifactOutcome['result'] }[] =
    []
  const removalOutcomes: { path: string; result: ArtifactOutcome['result'] }[] =
    []

  for (const outcome of outcomes) {
    const translated = {
      path: outcome.rootRelativePath,
      result: outcome.result,
    }
    if (desiredPaths.has(outcome.rootRelativePath)) {
      writeOutcomes.push(translated)
    } else if (removalPaths.has(outcome.rootRelativePath)) {
      removalOutcomes.push(translated)
    }
  }

  return {
    prior: outputs.prior,
    desired: outputs.desired,
    writeOutcomes,
    removalOutcomes,
  }
}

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

/**
 * The comparison key for one artifact path in the disjointness check: the path
 * canonicalized (`path.posix.normalize` over forward slashes), and case-FOLDED
 * when the workspace filesystem is case-insensitive. On macOS/Windows (default
 * case-insensitive) `.cursor/agents/Scout.md` and `.cursor/agents/scout.md` are
 * the SAME physical file, so two surfaces targeting those spellings collide and
 * must be caught here — otherwise one write declines (the other surface already
 * occupies the physical path) and its plan-derived ledger claims a file that was
 * never written. On a case-sensitive filesystem the spellings are genuinely
 * distinct files, so folding is off and behavior is unchanged.
 */
function collisionKey(artifactPath: string, caseInsensitive: boolean): string {
  const normalized = path.posix.normalize(normalizedRelativePath(artifactPath))

  return caseInsensitive ? normalized.toLowerCase() : normalized
}

/**
 * Fails loudly when two pre-lock surfaces collide on the filesystem. Two kinds of
 * ownership are checked in one pass: whole-file paths (writes, removals, links)
 * must have exactly one owning surface; owned-entry operations may co-host a file
 * (an MCP block plus settings keys, design-06) only when their top-level
 * key-spaces are disjoint, and may never coincide with a whole-file path. A
 * collision means a planning mistake, not a tolerable case, so it throws before
 * any byte is written. Case-folded when the workspace filesystem is
 * case-insensitive so a spelling variant cannot dodge the comparison.
 */
function assertSurfacesDisjoint(
  surfaces: SurfacePlan[],
  caseInsensitive = false,
): void {
  // Whole-file paths first: exactly ONE surface may wholly own a given path.
  // Built across every surface before the owned-entry pass so an owned-entry op
  // can be checked against every whole-file claim regardless of surface order.
  const wholeFileOwnerByPath = new Map<string, string>()

  for (const surface of surfaces) {
    for (const artifactPath of wholeFilePaths(surface)) {
      const key = collisionKey(artifactPath, caseInsensitive)
      const existingOwner = wholeFileOwnerByPath.get(key)

      if (existingOwner !== undefined && existingOwner !== surface.surfaceId) {
        throw new Error(
          `Surface path collision: "${artifactPath}" is targeted by both ` +
            `surface "${existingOwner}" and surface "${surface.surfaceId}". ` +
            'Each pre-lock surface must own a disjoint set of artifact paths.',
        )
      }

      wholeFileOwnerByPath.set(key, surface.surfaceId)
    }
  }

  // Owned-entry operations, composed by (file, top-level key-space). Design-06
  // widened "exactly ONE surface owns a file's managed entries" to "disjoint by
  // (file, key-space)": the MCP surface owns the `mcpServers`/`mcp`/`mcp_servers`
  // block while a settings surface owns OTHER top-level keys of the same file, so
  // two owned-entry ops legitimately co-host one path — but only when their
  // top-level footprints do not overlap. Same-file overlap (two ops claiming one
  // top-level key) is still a planning bug and throws. An owned-entry path may
  // never coincide with a whole-file path: a file is either wholly owned or
  // user-owned with managed entries, never both.
  const ownedKeyOwnerByPath = new Map<string, Map<string, string>>()

  for (const surface of surfaces) {
    // Both whole-value owned-entry ops AND array-merge ops (design-08) claim
    // top-level keys of a user-owned file; they must be disjoint from each other,
    // from an MCP block, and from a whole-file path. The two share the (file,
    // key-space) rule, so they compose into one claim list per surface.
    for (const claim of ownedKeyClaims(surface)) {
      const key = collisionKey(claim.rootRelativePath, caseInsensitive)

      const wholeFileOwner = wholeFileOwnerByPath.get(key)
      if (wholeFileOwner !== undefined) {
        throw new Error(
          `Surface path collision: "${claim.rootRelativePath}" is targeted ` +
            `by surface "${surface.surfaceId}" as an owned-entry operation and ` +
            `by surface "${wholeFileOwner}" as a whole-file artifact. A file is ` +
            'either wholly owned or user-owned with managed entries, never both.',
        )
      }

      const claimedKeys =
        ownedKeyOwnerByPath.get(key) ?? new Map<string, string>()

      for (const topLevelKey of claim.topLevelKeys) {
        const previousOwner = claimedKeys.get(topLevelKey)
        if (previousOwner !== undefined) {
          throw new Error(
            `Surface path collision: top-level key "${topLevelKey}" of ` +
              `"${claim.rootRelativePath}" is claimed by two owned-entry ` +
              `operations (surfaces "${previousOwner}" and ` +
              `"${surface.surfaceId}"). Co-hosted owned-entry operations on one ` +
              'file must own disjoint top-level keys.',
          )
        }
        claimedKeys.set(topLevelKey, surface.surfaceId)
      }

      ownedKeyOwnerByPath.set(key, claimedKeys)
    }
  }
}

/**
 * Every (file, top-level key-space) claim a surface makes through a per-entry
 * splice: its whole-value owned-entry operations AND its array-merge operations
 * (design-08). Both own top-level keys of a user-owned file and share the
 * disjointness rule, so the check treats them uniformly. Array-free and
 * array-containing keys of one file never overlap by construction (the planner
 * splits on shape), so a settings file's two ops are always disjoint here.
 */
function ownedKeyClaims(
  surface: SurfacePlan,
): { rootRelativePath: string; topLevelKeys: string[] }[] {
  return [
    ...(surface.ownedEntryOperations ?? []).map((operation) => ({
      rootRelativePath: operation.rootRelativePath,
      topLevelKeys: ownedEntryTopLevelKeys(operation),
    })),
    ...(surface.settingsMergeOperations ?? []).map((operation) => ({
      rootRelativePath: operation.rootRelativePath,
      topLevelKeys: operation.desired.map((desire) => desire.key),
    })),
  ]
}

/**
 * The TOP-LEVEL keys one owned-entry operation CLAIMS (writes) in its file — the
 * unit the co-hosting disjointness check compares. A nested container
 * (`mcpServers`/`mcp`/`mcp_servers`) occupies exactly its first path segment
 * however many entries live inside it, so an MCP op's footprint is that single
 * block key. A root container (`containerPath` is `[]`, the settings surface)
 * claims each UPSERT as its own top-level key; a REMOVAL relinquishes a key rather
 * than claiming it, so it is excluded — this is what lets a settings key MIGRATE
 * between the whole-value path (which removes it) and the design-08 array-merge
 * path (which adopts it) in one run without a false self-collision, the two ops
 * folding remove-then-add in order. Read from the strategy's `containerPath`, the
 * single source of truth for placement.
 */
function ownedEntryTopLevelKeys(operation: OwnedEntryOperation): string[] {
  const { containerPath } = operation.strategy
  if (containerPath.length > 0) return [containerPath[0]]
  return operation.desiredEntries
    .filter((entry) => !entry.removed)
    .map((entry) => entry.name)
}

/**
 * The root-relative paths a surface WHOLLY owns as outcome-producing work:
 * whole-file writes, removals, link writes, and link removals. ensureDirs produce
 * no outcomes, so they are ignored. Owned-entry operations are deliberately
 * EXCLUDED — they never own a whole file (design-04), and their disjointness is
 * judged at (file, key-space) granularity in the owned-entry pass above, not by
 * whole-path ownership. A sibling surface writing DIFFERENT files beside an
 * owned-entry file (the codex custom-agents surface's `.codex/agents/*.toml` next
 * to the codex MCP surface's `.codex/config.toml`) is disjoint and keeps passing.
 */
function wholeFilePaths(surface: SurfacePlan): string[] {
  const { operations } = surface
  return [
    ...operations.writes.map((write) => write.rootRelativePath),
    ...operations.removals.map((removal) => removal.rootRelativePath),
    ...operations.linkWrites.map((write) => write.rootRelativePath),
    ...operations.linkRemovals.map((removal) => removal.rootRelativePath),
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
    let lock: unknown
    try {
      lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'))
    } catch {
      lock = null
    }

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
    let schema: unknown
    try {
      schema = JSON.parse(fs.readFileSync(schemaPath, 'utf8'))
    } catch {
      schema = null
    }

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

  const packageOutcomes = materializeManagedPackages({
    rootDir,
    writes: runtime.packageWrites,
    removals: runtime.packageRemovals,
  })

  const runtimeOutcomes = materializeArtifacts({
    operations: runtime.operations,
    rootDir,
  })

  return [...legacyOutcomes, ...packageOutcomes, ...runtimeOutcomes]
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
export type {
  ApplyResult,
  CustomAgentsOutputs,
  NativeFilesOutputs,
  SettingsOutputs,
  SkillOutputs,
  SurfacedOwnedEntryOutcome,
}
