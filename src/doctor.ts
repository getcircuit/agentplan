import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { CANONICAL_INSTRUCTIONS_ID } from './artifacts/instruction-ledger.ts'
import { GENERATED_HEADER } from './instructions.ts'
import type { InstructionContents } from './instructions.ts'
import {
  resolveHarnesses,
  HARNESSES,
  detectStaleHarnessConfigPaths,
} from './harnesses.ts'
import type { AgentId } from './agents/contract.ts'
import { isAgentId } from './agents/index.ts'
import type { TargetPreference } from './gate.ts'
import { parseOwnedArtifacts } from './artifacts/ledger.ts'
import type {
  ArtifactLedgerRecord,
  OwnedArtifact,
  OwnedEntryArtifact,
} from './artifacts/ledger.ts'
import {
  doctorOwnedArtifactsOnDisk,
  doctorOwnedEntriesOnDisk,
} from './artifacts/doctor.ts'
import type {
  OwnedEntryDiskState,
  OwnedEntryDoctorRow,
  OwnedEntryStrategyResolver,
} from './artifacts/doctor.ts'
import { hashText, parseJsonc } from './validation.ts'
import { MANAGED_MARKER, managedPackageHash } from './managed-packages.ts'
import { list } from './list.ts'
import type { Lock, ResolvedInstructionSource } from './lock.ts'
import { loadInheritedConfig } from './declared-config.ts'
import { SETTINGS_OWNED_ENTRIES_LEDGER_PREFIX } from './settings/settings-owned-entry.ts'
import {
  error as diagError,
  warning as diagWarning,
  hasErrors,
} from './diagnostics.ts'
import type { Diagnostic, DiagnosticFix } from './diagnostics.ts'
import {
  UserFacingError,
  detectInstalledTargets,
  expectedInstructionContents,
  planMcpCapabilities,
} from './generate.ts'
import type { McpCapabilityPlan } from './generate.ts'
import { guardMaterializableSources } from './guard-materializable-sources.ts'
import { resolveOwnedEntryStrategy as defaultOwnedEntryStrategy } from './owned-entry-resolver.ts'
import { scanManagedEntryForSecrets } from './mcp/owned-entry-secrets.ts'
import { OWNED_ENTRY_MCP_TARGET_BY_ID } from './mcp/owned-entry-targets.ts'
import { gitTracksPath } from './git-tracked.ts'
import type { GitTrackedProbe } from './git-tracked.ts'
import { MCP_OWNED_ENTRIES_LEDGER_PREFIX } from './mcp/targets.ts'
import { siblingGeneratedPath } from './paths.ts'
import {
  isPlainObject,
  validateUserConfig,
  validateUserConfigShape,
} from './config-shape.ts'

type ValidatorOptions = {
  configPath: string
  /** Pre-parsed config. undefined = read from disk, null = treat as missing. */
  preloadedConfig?: Record<string, unknown> | null
  /** Pre-parsed lock. undefined = read from disk, null = treat as missing. */
  preloadedLock?: Record<string, unknown> | null
  /** Pre-parsed schema. undefined = read from disk, null = treat as missing. */
  preloadedSchema?: Record<string, unknown> | null
  /**
   * Resolves the format strategy for an owned-entry record so doctor can judge
   * its managed entries on disk and scan them for secret literals. Defaults to
   * the production resolver for every registered owned-entry format. Tests
   * inject their own.
   */
  resolveOwnedEntryStrategy?: OwnedEntryStrategyResolver
  /**
   * Probes whether an owned-entry target file is tracked by git, gating the
   * generic secret scan and adapter doctor hooks (a secret only leaks from a
   * committed file). Defaults to the real `git ls-files` probe; tests inject a
   * deterministic one.
   */
  gitTracks?: GitTrackedProbe
  /** Reads a home-relative file for adapter doctor hooks. */
  readHomeFile?: (homeRelativePath: string) => string | undefined
}

type DoctorContext = {
  rootDir: string
  userConfigFilePath: string
  lockPath: string
  schemaPath: string
  agentsPath: string
}

/**
 * Output from instruction verification. Every check pushes into one shared
 * `diagnostics: Diagnostic[]` channel; severity (error vs warning), code,
 * source, and fix all live on the item. The CLI uses one renderer and one
 * exit-code rule (`hasErrors`) for every finding.
 */
type DoctorResult = {
  diagnostics: Diagnostic[]
}

const RUN_GENERATE: DiagnosticFix = {
  kind: 'run',
  command: 'agentplan generate',
}

function readJsonFile<T>(
  ctx: DoctorContext,
  filePath: string,
  diagnostics: Diagnostic[],
  label: string,
): T | null {
  const relativePath = path.relative(ctx.rootDir, filePath)

  if (!fs.existsSync(filePath)) {
    diagnostics.push(
      diagError('config-missing-file', `missing ${label}`, {
        source: relativePath,
        fix: RUN_GENERATE,
      }),
    )

    return null
  }

  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'))
  } catch (error) {
    diagnostics.push(
      diagError('config-malformed-json', `invalid JSON in ${relativePath}`, {
        source: relativePath,
        detail: error instanceof Error ? error.message : String(error),
      }),
    )

    return null
  }
}

function readJsoncFile<T>(
  ctx: DoctorContext,
  filePath: string,
  diagnostics: Diagnostic[],
  label: string,
): T | null {
  const relativePath = path.relative(ctx.rootDir, filePath)

  if (!fs.existsSync(filePath)) {
    diagnostics.push(
      diagError('config-missing-file', `missing ${label}`, {
        source: relativePath,
        fix: RUN_GENERATE,
      }),
    )

    return null
  }

  try {
    return parseJsonc<T>(fs.readFileSync(filePath, 'utf8'))
  } catch (error) {
    diagnostics.push(
      diagError('config-malformed-jsonc', `invalid JSONC in ${relativePath}`, {
        source: relativePath,
        detail: error instanceof Error ? error.message : String(error),
      }),
    )

    return null
  }
}

/**
 * Verifies the unified ownership ledger for every surface at once: each
 * owned artifact (instruction bridges, bridge symlinks, skill runtime
 * packages) must still match its recorded proof on disk, and instruction
 * bridges must carry the content the current config produces. This is the one
 * place artifact state is judged; the skills validator only cross-checks its
 * bookkeeping against this ledger.
 */
function validateOwnedArtifacts(
  ctx: DoctorContext,
  lock: Record<string, unknown>,
  diagnostics: Diagnostic[],
  instructions: InstructionContents | null,
  resolveOwnedEntryStrategy: OwnedEntryStrategyResolver,
  gitTracks: GitTrackedProbe,
): void {
  const parsed = parseOwnedArtifacts(lock.artifacts)

  // Owned-entry records (per-server ownership inside user-owned native config
  // files) are judged per entry, not by a whole-file/symlink disk proof, so they
  // are split out and reported through validateOwnedEntries below.
  const ownedEntryRecords = parsed.filter(
    (entry): entry is OwnedEntryArtifact => entry.kind === 'owned-entries',
  )

  validateOwnedEntries(
    ctx,
    ownedEntryRecords,
    diagnostics,
    resolveOwnedEntryStrategy,
    gitTracks,
  )

  // MCP artifacts share the unified ledger but are judged solely by
  // validateMcpState (below), which understands user-owned preservation and the
  // output-family content checks. Excluding their `mcp:` ids here keeps that the
  // sole judge, so a hand-edited but valid MCP file does not also draw a generic
  // diverged/missing error from the on-disk proof check. Owned-entry records were
  // already split out above.
  const entries = parsed.filter(
    (entry) =>
      !entry.id.startsWith('mcp:') &&
      entry.kind !== 'owned-entries' &&
      entry.kind !== 'owned-array-entries',
  )

  if (entries.length === 0) return

  for (const issue of doctorOwnedArtifactsOnDisk(entries, ctx.rootDir)) {
    if (issue.state === 'missing') {
      diagnostics.push(
        diagError(
          'owned-artifact-missing',
          `missing managed artifact ${issue.entry.path}`,
          { source: issue.entry.path, fix: RUN_GENERATE },
        ),
      )
    } else if (issue.state === 'diverged') {
      diagnostics.push(
        diagError(
          'owned-artifact-diverged',
          `diverged managed artifact ${issue.entry.path}`,
          {
            source: issue.entry.path,
            detail:
              'Agentplan will not overwrite it automatically; restore the lock-owned content or remove it before regenerating.',
            fix: {
              kind: 'note',
              text: 'Restore the lock-owned content or remove the file before regenerating.',
            },
          },
        ),
      )
    } else if (issue.state === 'exec-drift') {
      diagnostics.push(
        diagError(
          'owned-artifact-exec-drift',
          `executable-bit drift on managed native file ${issue.entry.path}`,
          {
            source: issue.entry.path,
            detail:
              "The file content matches the lock, but its executable bit no longer matches the recorded state. A `git core.fileMode=false` clone or a manual chmod can cause this; re-run generate to restore the recorded mode, or update the source file's bit.",
            fix: RUN_GENERATE,
          },
        ),
      )
    } else {
      diagnostics.push(
        diagError(
          'owned-symlink-retargeted',
          `diverged managed symlink ${issue.entry.path}`,
          {
            source: issue.entry.path,
            detail: 'It no longer points at the managed target.',
            fix: {
              kind: 'note',
              text: 'Remove the symlink before regenerating if Agentplan should own it.',
            },
          },
        ),
      )
    }
  }

  // Each instruction bridge has its own audience composition. A ledger hash that
  // differs from that bridge's expected content means the bridge is stale.
  const instructionEntries = entries.filter(
    (entry) => entry.kind === 'file' && entry.id.startsWith('instructions:'),
  )

  if (instructionEntries.length > 0) {
    const expectedHashes = instructions
      ? new Map([
          ...Object.entries(HARNESSES).flatMap(([agentId, harness]) =>
            harness.instructions.map((bridge): [string, string] => [
              bridge.ledgerId,
              hashText(instructions.byAgent[agentId as AgentId]),
            ]),
          ),
          [CANONICAL_INSTRUCTIONS_ID, hashText(instructions.canonical)],
        ])
      : null

    if (expectedHashes !== null) {
      for (const entry of instructionEntries) {
        const expectedHash = expectedHashes.get(entry.id)

        if (
          entry.kind === 'file' &&
          expectedHash !== undefined &&
          entry.contentHash !== expectedHash
        ) {
          diagnostics.push(
            diagError(
              'owned-artifact-stale',
              `stale managed artifact ${entry.path}`,
              { source: entry.path, fix: RUN_GENERATE },
            ),
          )
        }
      }
    }
  }
}

/**
 * Reports the on-disk state of every managed owned-entry, per
 * {@link doctorOwnedEntriesOnDisk}. A `managed` entry is intact and silent; a
 * `drifted` entry warns that the user edited it (so it is theirs and updates
 * stop flowing, mirroring the whole-file MCP drift-preservation warning); an
 * `absent` entry warns it was removed out from under the lock (generate re-adds
 * it); a `file-unreadable` file warns doctor could not read it; a
 * `strategy-unresolvable` record warns this build has no format strategy for it
 * (the file may be perfectly healthy). Warnings, not errors: an owned-entry
 * file is the user's, so a divergence is a preservation event, never a
 * corrupted managed artifact. Every MCP and settings config surface emits these
 * records in production.
 *
 * Separately, the secrets gate runs over the same records: a secret-looking
 * literal inside a managed entry of a git-tracked file is an ERROR (design-04
 * "Secrets"), because it would leak into the user's git history.
 */
function validateOwnedEntries(
  ctx: DoctorContext,
  records: OwnedEntryArtifact[],
  diagnostics: Diagnostic[],
  resolveOwnedEntryStrategy: OwnedEntryStrategyResolver,
  gitTracks: GitTrackedProbe,
): void {
  if (records.length === 0) return

  for (const row of doctorOwnedEntriesOnDisk(
    records,
    ctx.rootDir,
    resolveOwnedEntryStrategy,
  )) {
    ownedEntryDiagnostic(row, diagnostics)
  }

  checkOwnedEntrySecrets(
    ctx,
    records,
    diagnostics,
    resolveOwnedEntryStrategy,
    gitTracks,
  )
}

/**
 * The secrets gate over owned-entry records (design-04 "Secrets"). For every
 * record whose target file is tracked by git and whose format strategy resolves,
 * each MANAGED entry currently on disk is scanned for secret-looking literals; a
 * finding is an error naming the value path, with the env-indirection fix. Only
 * managed entries are scanned — a user's own cohabiting server is never inspected.
 *
 * The on-disk value is used (not the lock hash) so the check sees exactly what is
 * committed. A drifted entry is skipped: it is the user's now, no longer a managed
 * entry agentplan is responsible for. A non-git-tracked file is skipped: a secret
 * there cannot leak into history, so the gate stays quiet.
 */
function checkOwnedEntrySecrets(
  ctx: DoctorContext,
  records: OwnedEntryArtifact[],
  diagnostics: Diagnostic[],
  resolveOwnedEntryStrategy: OwnedEntryStrategyResolver,
  gitTracks: GitTrackedProbe,
): void {
  for (const record of records) {
    // The generic MCP secrets scan judges MCP server entries only. A settings
    // record (`settings-entries:<id>`) resolves to a strategy too now, so skip it
    // by prefix here — settings values are not env-referencing server configs and
    // the surface lookup below is keyed on the `mcp-entries:` id.
    if (!record.id.startsWith(MCP_OWNED_ENTRIES_LEDGER_PREFIX)) continue
    if (!gitTracks(ctx.rootDir, record.path)) continue

    const strategy = resolveOwnedEntryStrategy(record)
    if (!strategy) continue

    // Env indirection is judged by THIS record's harness syntax only: another
    // harness's syntax is an ordinary literal here. Derived from the record's
    // `mcp-entries:<id>` id via the same registry the resolver reads; a record
    // whose surface is not registered has no strategy either (the resolver
    // failed above), so this lookup cannot miss once the strategy resolved.
    const surface = OWNED_ENTRY_MCP_TARGET_BY_ID.get(
      record.id.slice(MCP_OWNED_ENTRIES_LEDGER_PREFIX.length),
    )
    if (!surface) continue
    // Only surfaces with documented string-reference syntax run the generic
    // scanner. A surface with structurally different indirection can attach an
    // adapter doctor hook instead.
    const { secretReference } = surface
    if (!secretReference) continue

    let doc: unknown
    try {
      doc = strategy.parse(
        fs.readFileSync(path.join(ctx.rootDir, record.path), 'utf8'),
      )
    } catch {
      doc = undefined
    }
    if (doc === undefined) continue

    for (const name of Object.keys(record.entries).sort()) {
      const value = strategy.extractEntryValue(doc, name)
      if (value === undefined) continue
      // Only judge an entry that is still ours: a drifted entry (whose on-disk
      // value no longer hashes to the ledger) is the user's, out of scope.
      if (strategy.hashCanonicalValue(value) !== record.entries[name]) continue

      for (const finding of scanManagedEntryForSecrets(
        value,
        secretReference.pattern,
      )) {
        diagnostics.push(
          ownedEntrySecretDiagnostic(
            record.path,
            name,
            finding,
            secretReference.example,
          ),
        )
      }
    }
  }
}

/** The error for one secret literal found inside a managed owned-entry. */
function ownedEntrySecretDiagnostic(
  filePath: string,
  serverName: string,
  finding: { valuePath: string; reason: 'key-name' | 'high-entropy' },
  referenceExample: string,
): Diagnostic {
  const location = `${filePath} :: ${serverName}.${finding.valuePath}`
  const why =
    finding.reason === 'key-name'
      ? 'its key names a credential slot'
      : 'the value looks like a raw credential'

  return diagError(
    'mcp-owned-entry-secret-literal',
    `possible secret literal in managed MCP entry ${location}`,
    {
      source: filePath,
      detail:
        `agentplan manages this MCP server entry inside ${filePath}, a git-tracked file, ` +
        `and ${why}. A literal secret committed here leaks into your git history. ` +
        `Move it to an environment variable and reference it as ${referenceExample}.`,
      fix: {
        kind: 'note',
        text: `Replace the literal with ${referenceExample}, then regenerate.`,
      },
    },
  )
}

/**
 * The doctor wording for one owned-entry row, keyed on the record's ledger-id
 * surface so a drifted SETTINGS key reads as a settings key and a drifted MCP
 * entry reads as an MCP server entry (design-06). Both surfaces share the same
 * owned-entry engine and the same diagnostic codes; only the human-facing nouns
 * differ. `noun` is the subject ("managed settings key" / "managed MCP entry"),
 * `owned` is what agentplan owns ("settings key" / "server entry"), and `unit` is
 * the thing to restore or remove ("key" / "entry").
 */
function ownedEntrySurfaceWording(record: OwnedEntryArtifact): {
  noun: string
  owned: string
  unit: string
} {
  return record.id.startsWith(SETTINGS_OWNED_ENTRIES_LEDGER_PREFIX)
    ? { noun: 'managed settings key', owned: 'settings key', unit: 'key' }
    : { noun: 'managed MCP entry', owned: 'server entry', unit: 'entry' }
}

/** The diagnostic for one owned-entry doctor row, or none for an intact entry. */
function ownedEntryDiagnostic(
  row: OwnedEntryDoctorRow,
  diagnostics: Diagnostic[],
): void {
  const label = `${row.record.path} :: ${row.name}`
  const { noun, owned, unit } = ownedEntrySurfaceWording(row.record)

  if (row.state === 'drifted') {
    diagnostics.push(
      diagWarning(
        'owned-entry-drifted',
        `${noun} ${label} was edited and is now preserved as yours`,
        {
          source: row.record.path,
          detail: `agentplan owns this ${owned} only while it matches the lock. You edited it, so it is yours now and updates stop flowing to it. Restore the lock-owned value or remove the ${unit} to hand ownership back.`,
        },
      ),
    )
  } else if (row.state === 'absent') {
    diagnostics.push(
      diagWarning(
        'owned-entry-absent',
        `${noun} ${label} is missing from the file`,
        {
          source: row.record.path,
          fix: RUN_GENERATE,
          detail: `The lock records agentplan owning this ${owned}, but it is not in the file — removed by hand, or a failed write. Re-run generate to rewrite it, or drop the ${unit} from your config if you no longer want it.`,
        },
      ),
    )
  } else if (row.state === 'file-unreadable') {
    diagnostics.push(
      diagWarning(
        'owned-entry-unreadable',
        `cannot read ${noun} ${label}: its file is missing or does not parse`,
        {
          source: row.record.path,
          fix: RUN_GENERATE,
          detail: `The lock records agentplan owning this ${owned}, but its file is missing or does not parse, so its state cannot be judged. Re-run generate to rewrite the file, or restore and repair it by hand if you edited it.`,
        },
      ),
    )
  } else if (row.state === 'strategy-unresolvable') {
    diagnostics.push(
      diagWarning(
        'owned-entry-strategy-unresolvable',
        `cannot judge ${noun} ${label}: this build has no format strategy for its file`,
        {
          source: row.record.path,
          detail:
            'The lock records per-entry ownership in this file, but this agentplan build cannot read its format. The file itself may be perfectly healthy; it is preserved untouched. Upgrade to a build that manages this format to re-judge it.',
        },
      ),
    )
  }
}

/** Validates the instruction lock structure: schema version, sources array, and harness entries. */
function validateLock(lock: unknown, diagnostics: Diagnostic[]): void {
  if (!isPlainObject(lock)) {
    diagnostics.push(
      diagError(
        'lock-shape-root',
        'agentplan.lock.json must contain an object',
      ),
    )

    return
  }

  if (lock.schemaVersion !== 1) {
    // A foreign schemaVersion is stale, not broken: agentplan.jsonc and its lock
    // are per-checkout state shared across branch switches, so a lock a newer
    // version wrote (a future schemaVersion bump) must not hard-fail an older
    // checkout's doctor. Warn and point at regenerate, matching the unknown-key
    // tolerance and the documented round-trip-green policy (lifecycle.md).
    diagnostics.push(
      diagWarning(
        'lock-schema-version',
        'agentplan.lock.json has an unrecognized schemaVersion (this version writes 1); treating the lock as stale',
        { fix: RUN_GENERATE },
      ),
    )
  }

  if (!isPlainObject(lock.instructions)) {
    diagnostics.push(
      diagError(
        'lock-shape-instructions',
        'agentplan.lock.json instructions must be an object',
      ),
    )
  } else {
    const instructions = lock.instructions as Record<string, unknown>

    if (!Array.isArray(instructions.sources)) {
      diagnostics.push(
        diagError(
          'lock-shape-instructions-sources',
          'agentplan.lock.json instructions.sources must be an array',
        ),
      )
    } else {
      for (const [index, source] of (
        instructions.sources as unknown[]
      ).entries()) {
        if (!isPlainObject(source)) {
          diagnostics.push(
            diagError(
              'lock-shape-instructions-source-entry',
              `agentplan.lock.json instructions.sources[${index}] must be an object`,
            ),
          )
          continue
        }

        if (typeof source.path !== 'string') {
          diagnostics.push(
            diagError(
              'lock-shape-instructions-source-path',
              `agentplan.lock.json instructions.sources[${index}].path must be a string`,
            ),
          )
        }

        if (source.origin !== 'base' && source.origin !== 'user') {
          diagnostics.push(
            diagError(
              'lock-shape-instructions-source-origin',
              `agentplan.lock.json instructions.sources[${index}].origin must be "base" or "user"`,
            ),
          )
        }

        if (source.targets !== undefined) {
          if (
            !Array.isArray(source.targets) ||
            source.targets.length === 0 ||
            !source.targets.every(
              (target) =>
                typeof target === 'string' &&
                isAgentId(target) &&
                HARNESSES[target]?.instructions.length > 0,
            ) ||
            new Set(source.targets).size !== source.targets.length
          ) {
            diagnostics.push(
              diagError(
                'lock-shape-instructions-source-targets',
                `agentplan.lock.json instructions.sources[${index}].targets must be a non-empty, duplicate-free array of agents with dedicated instruction bridges`,
              ),
            )
          }
        }
      }
    }
  }

  if (lock.harnesses !== undefined && !isPlainObject(lock.harnesses)) {
    diagnostics.push(
      diagError(
        'lock-shape-harnesses',
        'agentplan.lock.json harnesses must be an object',
      ),
    )
  }
}

function validateSchema(schema: unknown, diagnostics: Diagnostic[]): void {
  if (!isPlainObject(schema)) {
    diagnostics.push(
      diagError(
        'schema-shape-root',
        'agentplan.schema.json must contain an object',
      ),
    )

    return
  }

  if (schema.$schema !== 'https://json-schema.org/draft/2020-12/schema') {
    diagnostics.push(
      diagError(
        'schema-shape-draft',
        'agentplan.schema.json must declare JSON Schema draft 2020-12',
        { fix: RUN_GENERATE },
      ),
    )
  }

  if (schema.type !== 'object') {
    diagnostics.push(
      diagError(
        'schema-shape-type',
        'agentplan.schema.json must validate a JSON object',
        { fix: RUN_GENERATE },
      ),
    )
  }
}

/** Reports whether a path is a regular file, without following a symlink. */
function isRegularFile(absolutePath: string): boolean {
  try {
    return fs.lstatSync(absolutePath).isFile()
  } catch {
    return false
  }
}

/**
 * Checks that AGENTS.md exists as a regular file with the generation header.
 * A lock that records AGENTS.md has it checked with the other managed files
 * instead, so its missing or edited file is reported once.
 */
function validateAgentsFile(
  ctx: DoctorContext,
  lock: Record<string, unknown> | null,
  diagnostics: Diagnostic[],
): void {
  const isRecorded = parseOwnedArtifacts(lock?.artifacts).some(
    (record) => record.id === CANONICAL_INSTRUCTIONS_ID,
  )
  if (isRecorded) return

  if (!fs.existsSync(ctx.agentsPath)) {
    diagnostics.push(
      diagError('agents-missing', 'missing AGENTS.md', {
        source: 'AGENTS.md',
        fix: RUN_GENERATE,
      }),
    )

    return
  }

  if (!isRegularFile(ctx.agentsPath)) {
    diagnostics.push(
      diagError('agents-not-managed', 'AGENTS.md is not a regular file', {
        source: 'AGENTS.md',
      }),
    )

    return
  }

  const content = fs.readFileSync(ctx.agentsPath, 'utf8')

  if (!content.startsWith(GENERATED_HEADER)) {
    diagnostics.push(
      diagError(
        'agents-not-managed',
        'AGENTS.md is not a generated file (missing agentplan header)',
        { source: 'AGENTS.md' },
      ),
    )
  }
}

/**
 * Reports orphaned MCP lock entries: paths the lock once owned at a location
 * that is no longer the current surface path (relocated or removed surfaces).
 * When the file still exists on disk and its content still matches the
 * recorded hash, generate would remove it; doctor warns the operator to
 * rerun generate to clean up. Files that are already gone or have drifted
 * content are not reported (nothing left to clean / no longer agentplan's).
 */
function checkMcpOrphanedArtifacts(
  ctx: DoctorContext,
  orphaned: ArtifactLedgerRecord[],
  diagnostics: Diagnostic[],
): void {
  for (const entry of orphaned) {
    if (!entry.contentHash) continue
    const artifactPath = path.join(ctx.rootDir, entry.artifactPath)
    let diskContent: string

    try {
      diskContent = fs.readFileSync(artifactPath, 'utf8')
    } catch {
      continue
    }

    if (hashText(diskContent) !== entry.contentHash) continue
    diagnostics.push(
      diagWarning(
        'mcp-stale-orphaned-artifact',
        `stale agentplan-owned MCP artifact at old path ${entry.artifactPath}`,
        {
          source: entry.artifactPath,
          detail:
            'This file was written by agentplan at a path that is no longer the current surface location. It will be removed by agentplan generate.',
          fix: RUN_GENERATE,
        },
      ),
    )
  }
}

function validateMcpState(
  ctx: DoctorContext,
  diagnostics: Diagnostic[],
  detectedTargets: Set<AgentId>,
): void {
  let result: McpCapabilityPlan

  try {
    result = planMcpCapabilities({
      configPath: ctx.userConfigFilePath,
      detectedTargets,
    })
  } catch (error) {
    if (error instanceof UserFacingError) {
      diagnostics.push(
        diagError('mcp-config-invalid', error.message, { fix: RUN_GENERATE }),
      )

      return
    }

    throw error
  }

  checkMcpOrphanedArtifacts(ctx, result.orphanedMcpArtifacts, diagnostics)

  // Owned-entry lock diagnostics raised by MCP planning must
  // reach doctor's report, since those surfaces are outside the generic
  // owned-artifact checks: a deferred Case C migration (an unparseable
  // owned-entry config file whose whole-file record could not be split), and a
  // stale whole-file claim over an owned-entry path (a malformed/renamed id the
  // migration cannot recognize; generate preserves the file and drops the claim).
  for (const diagnostic of result.diagnostics) {
    if (
      diagnostic.code === 'mcp-owned-entry-migration-deferred' ||
      diagnostic.code === 'mcp-owned-entry-stale-claim'
    ) {
      diagnostics.push(diagnostic)
    }
  }
}

/**
 * Merges the root `targets` gate from base (extends) and user config, mirroring
 * generation. Structural validation of the values is the config-shape pass's
 * job; here we only need the merged map to resolve which bridges are active.
 */
function resolveTargetsConfig(
  ctx: DoctorContext,
  config: Record<string, unknown>,
): Record<string, TargetPreference> {
  // Resolve and merge every base reached via `extends` (string or array),
  // mirroring generation's single-level merge. Unreadable bases are skipped;
  // validation of extends is not this function's responsibility.
  const baseTargets = loadInheritedConfig(ctx.rootDir, config.extends).targets

  const userTargets = isPlainObject(config.targets) ? config.targets : undefined
  const merged: Record<string, TargetPreference> = {}

  for (const [key, value] of Object.entries({
    ...baseTargets,
    ...userTargets,
  })) {
    if (value === 'enabled' || value === 'disabled') {
      merged[key] = value
    }
  }

  return merged
}

/** Verifies that active harness instruction bridges and skills bridge symlinks exist. */
function validateHarnessBridges(
  ctx: DoctorContext,
  config: Record<string, unknown> | null,
  diagnostics: Diagnostic[],
  detectedTargets: Set<AgentId>,
): void {
  const targets = config ? resolveTargetsConfig(ctx, config) : {}
  const resolved = resolveHarnesses(targets, detectedTargets)

  for (const [name, resolution] of Object.entries(resolved)) {
    const surface = HARNESSES[name]

    if (!surface || !resolution.active) continue

    for (const bridge of surface.instructions) {
      const filePath = path.join(ctx.rootDir, bridge.path)

      if (!fs.existsSync(filePath)) {
        diagnostics.push(
          diagWarning(
            'bridge-instruction-missing',
            `active harness ${name} is missing instruction file`,
            { source: bridge.path, fix: RUN_GENERATE },
          ),
        )
      }
    }

    for (const bridge of surface.skills) {
      const bridgePath = path.join(ctx.rootDir, bridge.path)

      try {
        fs.readlinkSync(bridgePath)
      } catch {
        if (fs.existsSync(path.dirname(bridgePath))) {
          diagnostics.push(
            diagWarning(
              'bridge-skills-missing',
              `active harness ${name} is missing skills bridge`,
              { source: bridge.path, fix: RUN_GENERATE },
            ),
          )
        }
      }
    }
  }
}

/**
 * Warns when a DETECTED harness's primary hardcoded config location is absent on
 * disk, i.e. the adapter's assumption about where the vendor keeps its config
 * looks stale (moved or renamed upstream). Conservative by construction: it only
 * fires for a harness detected through a SECONDARY signal while its primary path
 * is gone, so a normally-installed harness never trips it, and a fresh workspace
 * with no artifacts yet never trips it (detection reads the host home, not the
 * repo). See {@link detectStaleHarnessConfigPaths}.
 */
function validateHarnessConfigPaths(
  diagnostics: Diagnostic[],
  detectedTargets: Set<AgentId>,
): void {
  for (const stale of detectStaleHarnessConfigPaths(detectedTargets)) {
    diagnostics.push(
      diagWarning(
        'harness-config-path-stale',
        `detected harness ${stale.label} is missing its expected config location ~/${stale.expectedPath}`,
        {
          source: `~/${stale.expectedPath}`,
          detail: `${stale.label} was detected via ${stale.presentPaths
            .map((relative) => `~/${relative}`)
            .join(
              ', ',
            )}, but the config location agentplan assumes (~/${stale.expectedPath}) is absent. The vendor may have moved or renamed it, so this harness adapter's hardcoded path likely needs updating.`,
          fix: {
            kind: 'note',
            text: `Verify where ${stale.label} now stores its config and update the adapter's globalConfigPaths in src/agents/index.ts if the vendor path changed.`,
          },
        },
      ),
    )
  }
}

/** Reads one adapter-requested file below the user's home directory. */
function readHomeFileDefault(homeRelativePath: string): string | undefined {
  const normalizedPath = path.normalize(homeRelativePath)
  if (
    path.isAbsolute(homeRelativePath) ||
    normalizedPath === '..' ||
    normalizedPath.startsWith(`..${path.sep}`)
  ) {
    return undefined
  }

  try {
    return fs.readFileSync(path.join(os.homedir(), normalizedPath), 'utf8')
  } catch {
    return undefined
  }
}

/**
 * Runs adapter-owned checks for managed MCP config files. Core supplies only
 * generic config facts; the adapter owns the provider-specific interpretation.
 */
function validateConfigDoctorHooks(
  ctx: DoctorContext,
  lock: Record<string, unknown>,
  diagnostics: Diagnostic[],
  readHomeFile: (homeRelativePath: string) => string | undefined,
  gitTracks: GitTrackedProbe,
): void {
  for (const record of parseOwnedArtifacts(lock.artifacts)) {
    if (
      record.kind !== 'owned-entries' ||
      !record.id.startsWith(MCP_OWNED_ENTRIES_LEDGER_PREFIX)
    ) {
      continue
    }

    const target = OWNED_ENTRY_MCP_TARGET_BY_ID.get(
      record.id.slice(MCP_OWNED_ENTRIES_LEDGER_PREFIX.length),
    )
    if (target?.doctor === undefined || target.artifactPath !== record.path) {
      continue
    }

    const strategy = target.createStrategy()
    const managedEntries: Record<string, unknown> = {}
    try {
      const doc = strategy.parse(
        fs.readFileSync(path.join(ctx.rootDir, target.artifactPath), 'utf8'),
      )
      for (const name of Object.keys(record.entries)) {
        const value = strategy.extractEntryValue(doc, name)
        if (value !== undefined) managedEntries[name] = value
      }
    } catch {
      // Other doctor checks report unreadable or malformed managed files. The
      // adapter hook still runs so checks independent of file contents survive.
    }

    diagnostics.push(
      ...target.doctor({
        rootDir: ctx.rootDir,
        artifactPath: target.artifactPath,
        managedEntries,
        gitTracked: gitTracks(ctx.rootDir, target.artifactPath),
        readHomeFile,
      }),
    )
  }
}

function doctor(options: ValidatorOptions): DoctorResult {
  const userConfigFilePath = path.resolve(options.configPath)
  const ctx: DoctorContext = {
    userConfigFilePath,
    rootDir: path.dirname(userConfigFilePath),
    lockPath: siblingGeneratedPath(userConfigFilePath, 'lock.json'),
    schemaPath: siblingGeneratedPath(userConfigFilePath, 'schema.json'),
    agentsPath: path.join(path.dirname(userConfigFilePath), 'AGENTS.md'),
  }

  // The production resolver maps every registered owned-entry record to its
  // declared format strategy. Tests may inject a resolver at this I/O seam.
  const resolveStrategy =
    options.resolveOwnedEntryStrategy ?? defaultOwnedEntryStrategy
  const gitTracks = options.gitTracks ?? gitTracksPath

  const diagnostics: Diagnostic[] = []
  let configCanPlan = false

  // Validate user config.
  const userConfig =
    options.preloadedConfig === undefined
      ? readJsoncFile<Record<string, unknown>>(
          ctx,
          ctx.userConfigFilePath,
          diagnostics,
          'agentplan config',
        )
      : options.preloadedConfig

  if (userConfig) {
    const planDiagnostics: Diagnostic[] = []
    const inheritedDiagnostics: Diagnostic[] = []

    validateUserConfig(userConfig, diagnostics)
    validateUserConfigShape(userConfig, planDiagnostics)
    if (!hasErrors(planDiagnostics)) {
      loadInheritedConfig(ctx.rootDir, userConfig.extends, inheritedDiagnostics)
    }
    diagnostics.push(...inheritedDiagnostics)
    configCanPlan =
      !hasErrors(planDiagnostics) && !hasErrors(inheritedDiagnostics)

    // Safety gate, run early (before the lock/schema/AGENTS.md/bridge checks
    // below, all of which assume sources and outputs are disjoint): a
    // configured source must never overlap a materialized output path. Doctor
    // must catch this exactly like generate does, or a dangerous config could
    // sit undetected between generate runs.
    if (configCanPlan) {
      const guardDiagnostics = guardMaterializableSources(
        ctx.rootDir,
        userConfig,
      )

      diagnostics.push(...guardDiagnostics)
      configCanPlan = !hasErrors(guardDiagnostics)
    }
  } else if (options.preloadedConfig === null) {
    diagnostics.push(
      diagWarning('config-not-loaded', 'missing agentplan config'),
    )
  }

  // Validate lock.
  const lock =
    options.preloadedLock === undefined
      ? readJsonFile<Record<string, unknown>>(
          ctx,
          ctx.lockPath,
          diagnostics,
          'agentplan.lock.json',
        )
      : options.preloadedLock

  let expected: InstructionContents | null = null
  if (userConfig || lock) {
    try {
      expected = expectedInstructionContents(options.configPath)
    } catch {
      // Config errors are reported by the config validation path above.
    }
  }

  if (lock) {
    validateLock(lock, diagnostics)
    validateOwnedArtifacts(
      ctx,
      lock,
      diagnostics,
      expected,
      resolveStrategy,
      gitTracks,
    )
    validateConfigDoctorHooks(
      ctx,
      lock,
      diagnostics,
      options.readHomeFile ?? readHomeFileDefault,
      gitTracks,
    )
  } else if (options.preloadedLock === null) {
    diagnostics.push(
      diagWarning('lock-not-loaded', 'missing agentplan.lock.json', {
        fix: RUN_GENERATE,
      }),
    )
  }

  // Validate schema.
  const schema =
    options.preloadedSchema === undefined
      ? readJsonFile<Record<string, unknown>>(
          ctx,
          ctx.schemaPath,
          diagnostics,
          'agentplan.schema.json',
        )
      : options.preloadedSchema

  if (schema) {
    validateSchema(schema, diagnostics)
  } else if (options.preloadedSchema === null) {
    diagnostics.push(
      diagWarning('schema-not-loaded', 'missing agentplan.schema.json', {
        fix: RUN_GENERATE,
      }),
    )
  }

  // Validate AGENTS.md.
  validateAgentsFile(ctx, lock ?? null, diagnostics)

  if (userConfig && expected) diagnostics.push(...expected.diagnostics)

  // Check for content drift (AGENTS.md matches expected output).
  // Skip for legacy-generated files since they were created by the old tool.
  if (
    expected &&
    isRegularFile(ctx.agentsPath) &&
    !diagnostics.some((d) => d.severity === 'error')
  ) {
    const actual = fs.readFileSync(ctx.agentsPath, 'utf8')

    if (actual.startsWith(GENERATED_HEADER) && actual !== expected.canonical) {
      diagnostics.push(
        diagError(
          'agents-drift',
          'AGENTS.md content is out of sync with sources',
          { source: 'AGENTS.md', fix: RUN_GENERATE },
        ),
      )
    }
  }

  // Probe host detection once, then thread it through the bridge check and the
  // MCP plan so neither re-walks the filesystem per agent.
  if (userConfig) {
    const detectedTargets = detectInstalledTargets()

    validateHarnessBridges(ctx, userConfig, diagnostics, detectedTargets)
    validateHarnessConfigPaths(diagnostics, detectedTargets)
    if (configCanPlan) {
      validateMcpState(ctx, diagnostics, detectedTargets)
    }
  }

  return { diagnostics }
}

/**
 * One artifact's recorded proof versus its current on-disk proof. For files the
 * proof is a content hash; for symlinks it is the exact link target. `disk` is
 * null when nothing readable exists at the path. `match` is true when the disk
 * proof equals the recorded owner proof (the artifact is intact).
 */
type DoctorArtifactReport = {
  id: string
  path: string
  kind: 'file' | 'symlink' | 'native-file' | 'package'
  ownerProof: string
  diskProof: string | null
  match: boolean
}

/**
 * The machine-readable `doctor --json` payload: the same facts doctor already
 * computes, shaped as one object for a no-telemetry tool's "paste your
 * doctor --json" debugging surface. `schemaVersion` is the lock's recorded
 * version (null when the lock is missing or unreadable); `sources` and
 * `harnesses` come from the resolved lock; `artifacts` pairs each owned
 * artifact's recorded proof against its current on-disk proof; `verdict`
 * mirrors the text-mode footer and exit code. `reportError` is present only
 * when the full dry-run (source resolution / MCP planning) could not complete
 * because the config is invalid: the report is still emitted, deriving
 * `sources`/`harnesses` from the parsed lock, and this field carries the
 * failure so the JSON surface never goes silent on the exact unhealthy case
 * the command exists for.
 */
/**
 * One managed owned-entry's recorded proof versus its on-disk state, the
 * per-entry analogue of {@link DoctorArtifactReport} for entries agentplan
 * spliced into user-owned native config files. `path` is `file :: entryName`;
 * `ownerProof` is the ledger's recorded canonical hash; `state` is the on-disk
 * verdict per {@link OwnedEntryDiskState} — `file-unreadable` (a disk problem)
 * stays distinct from `strategy-unresolvable` (this build cannot read the
 * format; the file may be healthy); `match` is true only when the entry is
 * intact.
 */
type DoctorOwnedEntryReport = {
  id: string
  path: string
  kind: 'owned-entry'
  ownerProof: string
  state: OwnedEntryDiskState
  match: boolean
}

type DoctorReport = {
  configPath: string
  schemaVersion: number | null
  sources: ResolvedInstructionSource[]
  harnesses: Record<string, { active: boolean; reason: string }>
  artifacts: DoctorArtifactReport[]
  /**
   * Per-entry rows for owned-entry records (managed servers inside user-owned
   * native config files). Empty for every run today: no production surface emits
   * owned-entry records. Kept separate from `artifacts` because an owned entry's
   * proof is per-entry, not a whole-file/symlink proof this pairs against disk.
   */
  ownedEntries: DoctorOwnedEntryReport[]
  /**
   * The findings behind the verdict counts, so a `--json` consumer gets the full
   * story from stdout alone: each diagnostic's severity, stable code, message,
   * and fix. Without this the JSON reported only `verdict.warnings: N` and the
   * actual warnings lived only in the human stderr stream.
   */
  diagnostics: Diagnostic[]
  verdict: { ok: boolean; errors: number; warnings: number }
  reportError?: string
}

/**
 * Computes the current on-disk proof for one whole-file or symlink owned
 * artifact, or null when absent. Owned-entry records prove ownership per server
 * entry (a proof map, not a single string) and are reported separately once
 * their design-04 increment lands; they are filtered before reaching here.
 */
function readArtifactDiskProof(
  entry: Exclude<
    OwnedArtifact,
    { kind: 'owned-entries' | 'owned-array-entries' }
  >,
  rootDir: string,
): string | null {
  const absolutePath = path.join(rootDir, entry.path)

  // A native file's whole-file ownership proof is a content hash, exactly like a
  // plain file; only its exec-bit reconciliation differs, which this content
  // report does not cover.
  if (entry.kind === 'file' || entry.kind === 'native-file') {
    try {
      if (!fs.lstatSync(absolutePath).isFile()) return null

      return hashText(fs.readFileSync(absolutePath, 'utf8'))
    } catch {
      return null
    }
  }

  if (entry.kind === 'package') {
    try {
      if (!fs.lstatSync(absolutePath).isDirectory()) return null

      const marker = JSON.parse(
        fs.readFileSync(path.join(absolutePath, MANAGED_MARKER), 'utf8'),
      ) as { schemaVersion?: unknown; packageSha256?: unknown }
      const packageSha256 = managedPackageHash(absolutePath)

      return marker.schemaVersion === 1 &&
        marker.packageSha256 === packageSha256
        ? packageSha256
        : null
    } catch {
      return null
    }
  }

  try {
    return fs.readlinkSync(absolutePath)
  } catch {
    return null
  }
}

/** Reads the lock's resolved `instructions.sources`, tolerating a missing/foreign shape. */
function lockSources(
  lock: Record<string, unknown> | null,
): ResolvedInstructionSource[] {
  const sources = (lock?.instructions as Lock['instructions'] | undefined)
    ?.sources

  return Array.isArray(sources) ? sources : []
}

/** Reads the lock's recorded `harnesses` map, tolerating a missing/foreign shape. */
function lockHarnesses(
  lock: Record<string, unknown> | null,
): Record<string, { active: boolean; reason: string }> {
  const harnesses = lock?.harnesses

  return isPlainObject(harnesses)
    ? (harnesses as Record<string, { active: boolean; reason: string }>)
    : {}
}

/**
 * Builds the {@link DoctorReport} for `doctor --json`. Reuses {@link list} for
 * the resolved sources and harnesses and the same owned-artifact ledger the
 * text validators read, so the JSON surface and the text diagnostics describe
 * one underlying state. The verdict is derived from the passed diagnostics so
 * the JSON `ok`/counts match the text footer and the command's exit code.
 *
 * `list()` re-runs the MCP planning dry-run, which throws a UserFacingError
 * when the config is invalid — the exact unhealthy case doctor exists for.
 * That throw is caught here (mirroring the tolerance `validateMcpState` uses in
 * text mode) so the JSON surface still emits one object: `sources`/`harnesses`
 * fall back to the already-parsed lock, and `reportError` carries the failure
 * as structured data. Text-mode doctor already recorded the invalid-config
 * diagnostic, so the verdict and exit code stay health-appropriate.
 */
function buildDoctorReport(
  configPath: string,
  diagnostics: Diagnostic[],
  resolveStrategy: OwnedEntryStrategyResolver = defaultOwnedEntryStrategy,
): DoctorReport {
  const resolved = path.resolve(configPath)
  const rootDir = path.dirname(resolved)
  const lockPath = siblingGeneratedPath(resolved, 'lock.json')

  let lock: Record<string, unknown> | null = null

  try {
    lock = JSON.parse(fs.readFileSync(lockPath, 'utf8')) as Record<
      string,
      unknown
    >
  } catch {
    // A missing or unreadable lock leaves schemaVersion null and the artifact
    // list empty; the diagnostics already carry the "run generate" finding.
  }

  let sources: ResolvedInstructionSource[]
  let harnesses: Record<string, { active: boolean; reason: string }>
  let reportError: string | undefined

  try {
    const listed = list({ configPath: resolved })

    sources = listed?.sources ?? lockSources(lock)
    harnesses = listed?.harnesses ?? lockHarnesses(lock)
  } catch (error) {
    // The dry-run generate that `list` runs threw (an invalid config raises a
    // UserFacingError). Fall back to the lock's own resolved sources/harnesses
    // so the report stays complete, and capture the failure rather than letting
    // it escape and leave stdout empty.
    sources = lockSources(lock)
    harnesses = lockHarnesses(lock)
    reportError = error instanceof Error ? error.message : String(error)
  }

  const parsedArtifacts = lock ? parseOwnedArtifacts(lock.artifacts) : []

  const artifacts: DoctorArtifactReport[] = parsedArtifacts
    // Owned-entry records carry a per-server proof map, not a single
    // whole-file/symlink proof this report pairs against disk; they are reported
    // per entry in `ownedEntries` below.
    .filter(
      (
        entry,
      ): entry is Exclude<
        OwnedArtifact,
        { kind: 'owned-entries' | 'owned-array-entries' }
      > =>
        entry.kind !== 'owned-entries' && entry.kind !== 'owned-array-entries',
    )
    .map((entry) => {
      const ownerProof =
        entry.kind === 'symlink'
          ? entry.linkTarget
          : entry.kind === 'package'
            ? entry.packageSha256
            : entry.contentHash

      const diskProof = readArtifactDiskProof(entry, rootDir)

      return {
        id: entry.id,
        path: entry.path,
        kind: entry.kind,
        ownerProof,
        diskProof,
        match: diskProof === ownerProof,
      }
    })

  // Per-entry rows for owned-entry records, judged on disk through the resolved
  // strategy (none in production, so every entry reads `strategy-unresolvable`).
  // One row per managed entry, keyed `file :: entryName`, so the JSON surface
  // reports each entry's fate the way `artifacts` reports whole files.
  const ownedEntryRecords = parsedArtifacts.filter(
    (entry): entry is OwnedEntryArtifact => entry.kind === 'owned-entries',
  )

  const ownedEntries: DoctorOwnedEntryReport[] = doctorOwnedEntriesOnDisk(
    ownedEntryRecords,
    rootDir,
    resolveStrategy,
  ).map((row) => ({
    id: row.record.id,
    path: `${row.record.path} :: ${row.name}`,
    kind: 'owned-entry',
    ownerProof: row.record.entries[row.name],
    state: row.state,
    match: row.state === 'managed',
  }))

  const errors = diagnostics.filter((d) => d.severity === 'error').length
  const warnings = diagnostics.filter((d) => d.severity === 'warning').length

  return {
    configPath: resolved,
    schemaVersion:
      lock && typeof lock.schemaVersion === 'number'
        ? lock.schemaVersion
        : null,
    sources,
    harnesses,
    artifacts,
    ownedEntries,
    diagnostics,
    verdict: { ok: !hasErrors(diagnostics), errors, warnings },
    ...(reportError !== undefined ? { reportError } : {}),
  }
}

export { doctor, buildDoctorReport }
export type { DoctorArtifactReport, DoctorOwnedEntryReport, DoctorReport }
