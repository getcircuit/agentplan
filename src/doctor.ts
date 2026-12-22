import { UserFacingError } from './user-facing-error.ts'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
  CANONICAL_INSTRUCTIONS_ID,
  isInstructionLedgerId,
} from './artifacts/instruction-ledger.ts'
import { GENERATED_HEADER } from './instructions.ts'
import type { InstructionContents } from './instructions.ts'
import {
  resolveHarnesses,
  HARNESS_BRIDGES,
  detectStaleHarnessConfigPaths,
  occupiedSkillsBridgeWarning,
  planInstructionFiles,
  preservedBridgeWarning,
  readLinkTargetIfPresent,
  unownedBridgeWarning,
} from './harnesses.ts'
import type { InstructionFileTarget } from './harnesses.ts'
import type { HarnessId } from './agents/contract.ts'
import { harnessPreferencesForReading } from './gate-config.ts'
import type { HarnessPreference } from './gate.ts'
import type { OwnedArtifact, OwnedEntryArtifact } from './artifacts/ledger.ts'
import {
  doctorOwnedArtifactsOnDisk,
  doctorOwnedEntriesOnDisk,
} from './artifacts/doctor.ts'
import type {
  OwnedEntryDiskState,
  OwnedEntryDoctorRow,
  OwnedEntryStrategyResolver,
} from './artifacts/doctor.ts'
import { hashText, isRecord, parseJsonc } from './validation.ts'
import { markerOwnedPackageHash } from './managed-packages.ts'
import { buildHarnessBridges, list } from './list.ts'
import type { HarnessBridgeEntry, HarnessListEntry } from './list.ts'
import { loadInheritedConfig, readInheritedConfig } from './declared-config.ts'
import { SETTINGS_OWNED_ENTRIES_LEDGER_PREFIX } from './settings/settings-owned-entry.ts'
import {
  error as diagError,
  warning as diagWarning,
  hasErrors,
  ownedEntryLocationConflictDiagnostic,
} from './diagnostics.ts'
import type { Diagnostic, DiagnosticFix } from './diagnostics.ts'
import {
  detectInstalledHarnesses,
  expectedInstructionContents,
  planMcpCapabilities,
  resolvedConfigDiagnostics,
} from './generate.ts'
import type { McpCapabilityPlan } from './generate.ts'
import { guardMaterializableSources } from './guard-materializable-sources.ts'
import { isLock1x, lock1xTakeoverDetail } from './upgrade-from-1x/lock-1x.ts'
import { resolveOwnedEntryStrategy as defaultOwnedEntryStrategy } from './owned-entry-resolver.ts'
import { scanManagedEntryForSecrets } from './mcp/owned-entry-secrets.ts'
import { OWNED_ENTRY_MCP_TARGET_BY_ID } from './mcp/owned-entry-targets.ts'
import { gitTracksPath } from './git-tracked.ts'
import type { GitTrackedProbe } from './git-tracked.ts'
import { MCP_OWNED_ENTRIES_LEDGER_PREFIX } from './mcp/ledger-ids.ts'
import {
  isContainedRelativePath,
  isHomeFolder,
  siblingGeneratedPath,
} from './paths.ts'
import { parseUserConfig } from './config-shape.ts'
import {
  FOREIGN_LOCK_DETAIL,
  foreignLockVersionText,
  LOCK_SCHEMA_VERSION,
  lockOwnedArtifacts,
  parseLockDocument,
  readLock,
} from './lock.ts'
import type {
  LockDocument,
  LockRead,
  ResolvedInstructionSource,
} from './lock.ts'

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

/**
 * A file doctor read and parsed, holding whatever JSON value the file holds,
 * or null when the file is missing or does not parse. The reader reports
 * both of those itself, so a caller judges only the value.
 */
type ParsedFile = { value: unknown } | null

/**
 * The file a check judges: the preloaded value when one is given (null meaning
 * missing), otherwise what `read` returns.
 */
function preloadedOrRead(
  preloaded: Record<string, unknown> | null | undefined,
  read: () => ParsedFile,
): ParsedFile {
  if (preloaded === undefined) return read()

  return preloaded === null ? null : { value: preloaded }
}

function readJsonFile(
  ctx: DoctorContext,
  filePath: string,
  diagnostics: Diagnostic[],
  label: string,
): ParsedFile {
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
    return { value: JSON.parse(fs.readFileSync(filePath, 'utf8')) }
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

function readJsoncFile(
  ctx: Pick<DoctorContext, 'rootDir'>,
  filePath: string,
  diagnostics: Diagnostic[],
  label: string,
): ParsedFile {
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
    return { value: parseJsonc<unknown>(fs.readFileSync(filePath, 'utf8')) }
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
  parsed: OwnedArtifact[],
  diagnostics: Diagnostic[],
  instructionFiles: InstructionFileTarget[] | null,
  resolveOwnedEntryStrategy: OwnedEntryStrategyResolver,
  gitTracks: GitTrackedProbe,
): void {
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

  // Owned-entry records were already split out above.
  const entries = parsed.filter(
    (entry) =>
      entry.kind !== 'owned-entries' && entry.kind !== 'owned-array-entries',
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
    } else if (issue.state === 'drifted') {
      diagnostics.push(
        diagError(
          'owned-artifact-drifted',
          `drifted managed artifact ${issue.entry.path}`,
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
          `executable-bit drift on managed harness file ${issue.entry.path}`,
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
          `drifted managed symlink ${issue.entry.path}`,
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
    (entry) => entry.kind === 'file' && isInstructionLedgerId(entry.id),
  )

  if (instructionEntries.length > 0) {
    // The same plan generate writes from, so a file a home link keeps is
    // expected to hold its reader's text.
    const expectedHashes = instructionFiles
      ? new Map(
          instructionFiles.map((file) => [
            file.ledgerId,
            hashText(file.content),
          ]),
        )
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
 * stop flowing); an
 * `absent` entry warns it was removed out from under the lock (generate re-adds
 * it); a `file-unreadable` file warns doctor could not read it; a
 * `strategy-unresolvable` record warns this build has no format strategy for it
 * (the file may be perfectly healthy). Warnings, not errors: an owned-entry
 * file is the user's, so a divergence is a preservation event, never a
 * corrupted managed artifact. Every MCP and settings config surface emits these
 * records in production.
 *
 * Separately, the secrets gate runs over the same records: a secret-looking
 * literal inside a managed entry of a git-tracked file is an ERROR, because it
 * would leak into the user's git history.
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
 * The secrets gate over owned-entry records. For every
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
      if (strategy.entryPlacement?.(doc, name) === 'conflict') continue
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
        text: `Use ${referenceExample} for this harness, or move the server to the harness's user-level config: agentplan writes one value to every harness, and each reads a different reference syntax.`,
      },
    },
  )
}

/**
 * The doctor wording for one owned-entry row, keyed on the record's ledger-id
 * surface so a drifted SETTINGS key reads as a settings key and a drifted MCP
 * entry reads as an MCP server entry. Both surfaces share the same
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

  if (row.state === 'location-conflict') {
    diagnostics.push(
      ownedEntryLocationConflictDiagnostic(row.record.path, row.name),
    )
  } else if (row.state === 'drifted') {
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

/**
 * Reports the lock's verdict from {@link parseLockDocument}, the one
 * classification every command reads. An unreadable lock is an error, because
 * generate, skills generate and clean refuse it. A lock a newer agentplan
 * wrote is an error, because no command of this version may rewrite it. An
 * older lock, such as agentplan 1.x's, is a warning that the next generate
 * resolves. A current lock's records are judged by the owned-artifact checks.
 */
function validateLock(
  parsed: LockDocument,
  rootDir: string,
  diagnostics: Diagnostic[],
): void {
  if (parsed.status === 'unreadable') {
    diagnostics.push(
      diagError(
        'lock-unreadable',
        'agentplan.lock.json is not a lock this version can read',
        {
          fix: {
            kind: 'note',
            text: 'Restore it from version control. Deleting it instead makes every MCP entry, settings key, custom agent, and harness file agentplan wrote yours.',
          },
        },
      ),
    )
  }

  if (parsed.status === 'newer-version') {
    diagnostics.push(
      diagError(
        'lock-schema-version',
        `agentplan.lock.json has ${foreignLockVersionText(parsed.schemaVersion)}`,
        {
          detail:
            'This version cannot read its ownership records, and no command of this version rewrites it.',
          fix: { kind: 'run', command: 'agentplan update' },
        },
      ),
    )
  }

  if (parsed.status === 'older-version') {
    diagnostics.push(
      diagWarning(
        'lock-schema-version',
        `agentplan.lock.json has ${foreignLockVersionText(parsed.schemaVersion)}; ignoring its ownership records until agentplan generate rewrites it`,
        {
          detail: isLock1x(parsed.document)
            ? lock1xTakeoverDetail(parsed.document, rootDir)
            : FOREIGN_LOCK_DETAIL,
          fix: RUN_GENERATE,
        },
      ),
    )
  }
}

/**
 * Reports the lock states `skills generate` refuses: an unreadable lock, one
 * a newer agentplan wrote, and one an older agentplan wrote. `skills generate`
 * cannot rebuild ownership from an older lock, so that finding, a warning in
 * `doctor`, is an error here; its fix is still a full `agentplan generate`. A
 * missing or current lock yields nothing.
 */
function doctorSkillsLock(configPath: string): DoctorResult {
  const read = readLock(siblingGeneratedPath(configPath, 'lock.json'))

  if (read.status === 'missing' || read.status === 'current') {
    return { diagnostics: [] }
  }

  const diagnostics: Diagnostic[] = []

  validateLock(read, path.dirname(path.resolve(configPath)), diagnostics)

  return {
    diagnostics: diagnostics.map((diagnostic) => ({
      ...diagnostic,
      severity: 'error' as const,
    })),
  }
}

function validateSchema(schema: unknown, diagnostics: Diagnostic[]): void {
  if (!isRecord(schema)) {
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
  ownedArtifacts: OwnedArtifact[],
  diagnostics: Diagnostic[],
): void {
  const isRecorded = ownedArtifacts.some(
    (record) => record.id === CANONICAL_INSTRUCTIONS_ID,
  )
  // A config in the home folder writes each agent's home file, not AGENTS.md.
  if (isRecorded || isHomeFolder(ctx.rootDir)) return

  if (!fs.existsSync(ctx.agentsPath)) {
    diagnostics.push(
      diagError('agents-md-missing', 'missing AGENTS.md', {
        source: 'AGENTS.md',
        fix: RUN_GENERATE,
      }),
    )

    return
  }

  if (!isRegularFile(ctx.agentsPath)) {
    diagnostics.push(
      diagError('agents-md-not-managed', 'AGENTS.md is not a regular file', {
        source: 'AGENTS.md',
      }),
    )

    return
  }

  const content = fs.readFileSync(ctx.agentsPath, 'utf8')

  if (!content.startsWith(GENERATED_HEADER)) {
    diagnostics.push(
      diagError(
        'agents-md-not-managed',
        'AGENTS.md is not a generated file (missing agentplan header)',
        { source: 'AGENTS.md' },
      ),
    )
  }
}

/** Reports an MCP config the planner rejects as `mcp-config-invalid`. */
function validateMcpState(
  ctx: DoctorContext,
  diagnostics: Diagnostic[],
  detectedHarnesses: Set<HarnessId>,
): void {
  let result: McpCapabilityPlan
  try {
    result = planMcpCapabilities({
      configPath: ctx.userConfigFilePath,
      detectedHarnesses,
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

  checkDesiredMcpLocationConflicts(
    ctx.rootDir,
    result.ownedEntryTargets,
    diagnostics,
  )
}

/**
 * Reports collisions for configured entries even when neither location is owned.
 * The lock check separately covers entries the config no longer declares.
 */
function checkDesiredMcpLocationConflicts(
  rootDir: string,
  targets: McpCapabilityPlan['ownedEntryTargets'],
  diagnostics: Diagnostic[],
): void {
  for (const target of targets) {
    if (!target.enabled || target.emittedServers.length === 0) continue
    const strategy = OWNED_ENTRY_MCP_TARGET_BY_ID.get(
      target.surfaceId,
    )?.createStrategy()
    if (!strategy?.entryPlacement) continue

    let doc: unknown
    try {
      const filePath = path.join(rootDir, target.artifactPath)
      if (!fs.lstatSync(filePath).isFile()) continue
      doc = strategy.parse(fs.readFileSync(filePath, 'utf8'))
    } catch {
      continue
    }
    if (doc === undefined) continue

    for (const name of target.emittedServers) {
      if (strategy.entryPlacement(doc, name) !== 'conflict') continue
      const warning = ownedEntryLocationConflictDiagnostic(
        target.artifactPath,
        name,
      )
      if (
        !diagnostics.some(
          ({ code, summary }) =>
            code === warning.code && summary === warning.summary,
        )
      ) {
        diagnostics.push(warning)
      }
    }
  }
}

/**
 * Merges the root `harnesses` gate from base (extends) and user config, mirroring
 * generation. Structural validation of the values is the config-shape pass's
 * job; here we only need the merged map to resolve which bridges are active.
 */
function resolveHarnessesConfig(
  ctx: DoctorContext,
  config: Record<string, unknown>,
): Record<string, HarnessPreference> {
  return harnessPreferencesForReading(
    loadInheritedConfig(ctx.rootDir, config.extends).harnesses,
    config.harnesses,
  )
}

/**
 * Verifies that active harness instruction bridges and skills bridge symlinks
 * exist, and that each instruction bridge is one agentplan wrote. `ownedArtifacts`
 * is null without a lock this version wrote, which records no bridge yet.
 */
function validateHarnessBridges(
  ctx: DoctorContext,
  config: Record<string, unknown> | null,
  diagnostics: Diagnostic[],
  detectedHarnesses: Set<HarnessId>,
  ownedArtifacts: OwnedArtifact[] | null,
): void {
  const harnesses = config ? resolveHarnessesConfig(ctx, config) : {}
  const resolved = resolveHarnesses(harnesses, detectedHarnesses)

  const atHome = isHomeFolder(ctx.rootDir)
  const checkedInstructions = new Set<string>()

  for (const [name, resolution] of Object.entries(resolved)) {
    const surface = HARNESS_BRIDGES[name]

    if (!resolution.active) continue

    const placedInstructions = atHome
      ? surface.homeInstructions
      : surface.instructions

    for (const bridge of placedInstructions) {
      if (checkedInstructions.has(bridge.ledgerId)) continue
      checkedInstructions.add(bridge.ledgerId)
      const filePath = path.join(ctx.rootDir, bridge.path)

      if (!fs.existsSync(filePath)) {
        diagnostics.push(
          diagWarning(
            'bridge-instruction-missing',
            `active harness ${name} is missing instruction file`,
            { source: bridge.path, fix: RUN_GENERATE },
          ),
        )

        continue
      }

      const isRecorded = ownedArtifacts?.some(
        (record) => record.kind === 'file' && record.path === bridge.path,
      )

      if (ownedArtifacts && !isRecorded && isRegularFile(filePath)) {
        const looksGenerated = fs
          .readFileSync(filePath, 'utf8')
          .startsWith(GENERATED_HEADER)

        diagnostics.push(
          looksGenerated
            ? preservedBridgeWarning(bridge.path)
            : unownedBridgeWarning(bridge.path),
        )
      }
    }

    for (const bridge of surface.skills) {
      if (bridge.homeOnly && !atHome) continue
      const bridgePath = path.join(ctx.rootDir, bridge.path)
      const linkTarget = readLinkTargetIfPresent(bridgePath)

      if (linkTarget === bridge.target) continue

      // A link still pointing where the lock recorded is agentplan's, and the
      // next generate points it at the current target.
      const isRecordedLink = ownedArtifacts?.some(
        (record) =>
          record.kind === 'symlink' &&
          record.id === bridge.ledgerId &&
          record.linkTarget === linkTarget,
      )

      if (isRecordedLink) continue

      if (linkTarget !== null || fs.existsSync(bridgePath)) {
        diagnostics.push(
          occupiedSkillsBridgeWarning(bridge.path, bridge.target),
        )
      } else if (fs.existsSync(path.dirname(bridgePath))) {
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
  detectedHarnesses: Set<HarnessId>,
): void {
  for (const stale of detectStaleHarnessConfigPaths(detectedHarnesses)) {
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
            )}, but ~/${stale.expectedPath}, where agentplan expects its config, is absent. ${stale.label} may have moved its config, so agentplan may stop detecting it.`,
          fix: {
            kind: 'note',
            text: `Set harnesses.${stale.harnessId} to "enabled" or "disabled" in agentplan.jsonc so generate does not depend on detection. If ${stale.label} now keeps its config elsewhere, report the new location at https://github.com/getcircuit/agentplan/issues.`,
          },
        },
      ),
    )
  }
}

/** Reads one adapter-requested file below the user's home directory. */
function readHomeFileDefault(homeRelativePath: string): string | undefined {
  if (!isContainedRelativePath(homeRelativePath)) return undefined

  try {
    return fs.readFileSync(path.join(os.homedir(), homeRelativePath), 'utf8')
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
  ownedArtifacts: OwnedArtifact[],
  diagnostics: Diagnostic[],
  readHomeFile: (homeRelativePath: string) => string | undefined,
  gitTracks: GitTrackedProbe,
): void {
  for (const record of ownedArtifacts) {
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

/**
 * Reads and validates agentplan.jsonc for doctor, once for every surface: its
 * keys and shape through `parseUserConfig`, its `extends` bases through
 * `loadInheritedConfig`, its `harnesses` and `mcp` sections through
 * `resolvedConfigDiagnostics`, and the check that no source overlaps an output.
 * `canPlan` says whether the config is sound enough to plan from.
 */
function doctorConfig(
  configPath: string,
  preloadedConfig?: Record<string, unknown> | null,
): {
  userConfig: Record<string, unknown> | null
  canPlan: boolean
  diagnostics: Diagnostic[]
} {
  const userConfigFilePath = path.resolve(configPath)
  const rootDir = path.dirname(userConfigFilePath)
  const diagnostics: Diagnostic[] = []
  const file = preloadedOrRead(preloadedConfig, () =>
    readJsoncFile(
      { rootDir },
      userConfigFilePath,
      diagnostics,
      'agentplan config',
    ),
  )

  if (!file) {
    if (preloadedConfig === null) {
      diagnostics.push(
        diagWarning('config-not-loaded', 'missing agentplan config'),
      )
    }

    return { userConfig: null, canPlan: false, diagnostics }
  }

  const userConfig = isRecord(file.value) ? file.value : null
  const parsed = parseUserConfig(file.value)

  diagnostics.push(...parsed.diagnostics)
  if (!parsed.config) return { userConfig, canPlan: false, diagnostics }

  const inherited = readInheritedConfig(rootDir, parsed.config.extends)
  const contractDiagnostics: Diagnostic[] = [...inherited.diagnostics]

  if (!hasErrors(contractDiagnostics)) {
    contractDiagnostics.push(
      ...resolvedConfigDiagnostics(configPath, parsed.config, inherited.layer),
    )
  }
  diagnostics.push(...contractDiagnostics)

  if (hasErrors(contractDiagnostics)) {
    return { userConfig, canPlan: false, diagnostics }
  }

  // A configured source must never overlap a materialized output path. Doctor
  // checks this before the lock, schema, AGENTS.md and bridge checks, which all
  // assume sources and outputs are disjoint.
  const guardDiagnostics = guardMaterializableSources(
    rootDir,
    userConfig,
    inherited.layer,
  )

  diagnostics.push(...guardDiagnostics)

  return {
    userConfig,
    canPlan: !hasErrors(guardDiagnostics),
    diagnostics,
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

  const config = doctorConfig(options.configPath, options.preloadedConfig)
  const diagnostics: Diagnostic[] = [...config.diagnostics]
  const { userConfig, canPlan: configCanPlan } = config

  // Validate lock.
  const lockFile = preloadedOrRead(options.preloadedLock, () =>
    readJsonFile(ctx, ctx.lockPath, diagnostics, 'agentplan.lock.json'),
  )

  let expected: InstructionContents | null = null
  if (userConfig || lockFile) {
    try {
      expected = expectedInstructionContents(options.configPath)
    } catch {
      // Config errors are reported by the config validation path above.
    }
  }

  // Probe host detection once, then thread it through the instruction plan,
  // the bridge check and the MCP plan so none re-walks the filesystem.
  const detectedHarnesses = userConfig
    ? detectInstalledHarnesses()
    : new Set<HarnessId>()
  const instructionPlan = expected
    ? planInstructionFiles({
        rootDir: ctx.rootDir,
        canonicalContent: expected.canonical,
        instructionContentByHarness: expected.byHarness,
        harnesses: resolveHarnesses(
          userConfig ? resolveHarnessesConfig(ctx, userConfig) : {},
          detectedHarnesses,
        ),
      })
    : null
  const instructionFiles = instructionPlan?.files ?? null

  // The plan's warnings, such as an agent reading another agent's text through
  // a home link, are problems doctor reports too; its notices only describe
  // what generate writes.
  diagnostics.push(
    ...(instructionPlan?.diagnostics ?? []).filter(
      (diagnostic) => diagnostic.severity !== 'notice',
    ),
  )

  // Only a lock this version wrote carries ownership records to check.
  const ownedArtifacts = lockOwnedArtifacts(lockFile?.value)

  if (lockFile) {
    validateLock(parseLockDocument(lockFile.value), ctx.rootDir, diagnostics)
    validateOwnedArtifacts(
      ctx,
      ownedArtifacts,
      diagnostics,
      instructionFiles,
      resolveStrategy,
      gitTracks,
    )
    validateConfigDoctorHooks(
      ctx,
      ownedArtifacts,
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
  const schemaFile = preloadedOrRead(options.preloadedSchema, () =>
    readJsonFile(ctx, ctx.schemaPath, diagnostics, 'agentplan.schema.json'),
  )

  if (schemaFile) {
    validateSchema(schemaFile.value, diagnostics)
  } else if (options.preloadedSchema === null) {
    diagnostics.push(
      diagWarning('schema-not-loaded', 'missing agentplan.schema.json', {
        fix: RUN_GENERATE,
      }),
    )
  }

  // Validate AGENTS.md.
  validateAgentsFile(ctx, ownedArtifacts, diagnostics)

  if (userConfig && expected) diagnostics.push(...expected.diagnostics)

  // Only a generated AGENTS.md, one that starts with the generated header, is
  // compared with the rendered output; a file without the header is the user's.
  // The text comes from the plan generate writes from: a home config writes no
  // AGENTS.md unless a home link reads it, and then fills it with that
  // reader's text.
  const agentsFile = instructionFiles?.find(
    (file) => file.ledgerId === CANONICAL_INSTRUCTIONS_ID,
  )

  if (
    agentsFile?.active &&
    isRegularFile(ctx.agentsPath) &&
    !diagnostics.some((d) => d.severity === 'error')
  ) {
    const actual = fs.readFileSync(ctx.agentsPath, 'utf8')

    if (actual.startsWith(GENERATED_HEADER) && actual !== agentsFile.content) {
      diagnostics.push(
        diagError(
          'agents-md-stale',
          'AGENTS.md content is out of sync with sources',
          { source: 'AGENTS.md', fix: RUN_GENERATE },
        ),
      )
    }
  }

  if (userConfig) {
    validateHarnessBridges(
      ctx,
      userConfig,
      diagnostics,
      detectedHarnesses,
      parseLockDocument(lockFile?.value).status === 'current'
        ? ownedArtifacts
        : null,
    )
    validateHarnessConfigPaths(diagnostics, detectedHarnesses)
    if (configCanPlan) {
      validateMcpState(ctx, diagnostics, detectedHarnesses)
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
  kind: 'file' | 'symlink' | 'harness-file' | 'package'
  ownerProof: string
  diskProof: string | null
  match: boolean
}

/**
 * The machine-readable `doctor --json` payload: the same facts doctor already
 * computes, shaped as one object for a no-telemetry tool's "paste your
 * doctor --json" debugging surface. `schemaVersion` is the lock's recorded
 * version (null when the lock is missing or unreadable); `sources` and
 * `harnesses` is the `list` harness inventory; `artifacts` pairs each owned
 * artifact's recorded proof against its current on-disk proof; `verdict`
 * mirrors the text-mode footer and exit code. `reportError` is present only
 * when the full dry-run (source resolution / MCP planning) could not complete
 * because the config is invalid: the report is still emitted, deriving
 * `sources` from the parsed lock and each harness's bridge status from its
 * `artifacts` ledger (without `enabled`/`reason`), and this field carries the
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

/**
 * One harness in the doctor report. `enabled` and `reason` are absent when the
 * config could not be resolved; detection and bridge status never need it.
 */
type DoctorHarnessReport = HarnessBridgeEntry &
  Partial<Pick<HarnessListEntry, 'enabled' | 'reason'>>

type DoctorReport = {
  configPath: string
  schemaVersion: number | null
  sources: ResolvedInstructionSource[]
  harnesses: DoctorHarnessReport[]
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
 * entry (a proof map, not a single string) and are reported separately; they
 * are filtered before reaching here.
 */
function readArtifactDiskProof(
  entry: Exclude<
    OwnedArtifact,
    { kind: 'owned-entries' | 'owned-array-entries' }
  >,
  rootDir: string,
): string | null {
  const absolutePath = path.join(rootDir, entry.path)

  // A harness file's whole-file ownership proof is a content hash, exactly like a
  // plain file; only its exec-bit reconciliation differs, which this content
  // report does not cover.
  if (entry.kind === 'file' || entry.kind === 'harness-file') {
    try {
      if (!fs.lstatSync(absolutePath).isFile()) return null

      return hashText(fs.readFileSync(absolutePath, 'utf8'))
    } catch {
      return null
    }
  }

  if (entry.kind === 'package') return markerOwnedPackageHash(absolutePath)

  try {
    return fs.readlinkSync(absolutePath)
  } catch {
    return null
  }
}

/** The lock's resolved instruction sources, or none unless it is this version's lock. */
function lockSources(lockRead: LockRead): ResolvedInstructionSource[] {
  return lockRead.status === 'current' ? lockRead.sources : []
}

/**
 * Each harness's live detection and bridge status from the lock's `artifacts`
 * ledger, for when the config cannot be resolved.
 */
function lockHarnesses(
  lockRead: LockRead,
  rootDir: string,
): DoctorHarnessReport[] {
  return buildHarnessBridges(
    lockRead.status === 'current' ? lockRead.artifacts : [],
    detectInstalledHarnesses(),
    isHomeFolder(rootDir),
  )
}

/** The `schemaVersion` a lock file declares, or null when it has none. */
function lockSchemaVersion(lockRead: LockRead): number | null {
  if (lockRead.status === 'current') return LOCK_SCHEMA_VERSION
  if (
    lockRead.status === 'older-version' ||
    lockRead.status === 'newer-version'
  ) {
    return lockRead.schemaVersion
  }

  return null
}

/**
 * Builds the {@link DoctorReport} for `doctor --json`. Reuses {@link list} for
 * the resolved sources and harness inventory and the same owned-artifact ledger the
 * text validators read, so the JSON surface and the text diagnostics describe
 * one underlying state. The verdict is derived from the passed diagnostics so
 * the JSON `ok`/counts match the text footer and the command's exit code.
 *
 * `list()` re-runs the MCP planning dry-run, which throws a UserFacingError
 * when the config is invalid — the exact unhealthy case doctor exists for.
 * That throw is caught here (mirroring the tolerance `validateMcpState` uses in
 * text mode) so the JSON surface still emits one object: `sources` falls back
 * to the already-parsed lock, `harnesses` reports which bridges the
 * `artifacts` ledger records, and `reportError` carries the failure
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

  // A lock that is missing, unreadable or from another version lists no
  // artifacts; the diagnostics already carry the "run generate" finding.
  const lockRead = readLock(lockPath)

  let sources: ResolvedInstructionSource[]
  let harnesses: DoctorHarnessReport[]
  let reportError: string | undefined

  try {
    const listed = list({ configPath: resolved })

    sources = listed?.sources ?? lockSources(lockRead)
    harnesses =
      listed?.harnesses ?? lockHarnesses(lockRead, path.dirname(resolved))
  } catch (error) {
    // The dry-run generate that `list` runs threw (an invalid config raises a
    // UserFacingError). Fall back to the lock's own resolved sources and its
    // recorded bridges so the report stays complete, and capture the failure rather than letting
    // it escape and leave stdout empty.
    sources = lockSources(lockRead)
    harnesses = lockHarnesses(lockRead, path.dirname(resolved))
    reportError = error instanceof Error ? error.message : String(error)
  }

  const parsedArtifacts =
    lockRead.status === 'current' ? lockRead.artifacts : []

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
    schemaVersion: lockSchemaVersion(lockRead),
    sources,
    harnesses,
    artifacts,
    ownedEntries,
    diagnostics,
    verdict: { ok: !hasErrors(diagnostics), errors, warnings },
    ...(reportError !== undefined ? { reportError } : {}),
  }
}

export { buildDoctorReport, doctor, doctorConfig, doctorSkillsLock }
export type {
  DoctorArtifactReport,
  DoctorHarnessReport,
  DoctorOwnedEntryReport,
  DoctorReport,
}
