import fs from 'node:fs'
import path from 'node:path'

import {
  GENERATED_HEADER,
  resolveHarnesses,
  HARNESSES,
  detectStaleHarnessConfigPaths,
} from './harnesses.ts'
import type { AgentId } from './agents/index.ts'
import type { TargetPreference } from './gate.ts'
import { parseOwnedArtifacts } from './artifacts/ledger.ts'
import type { ArtifactLedgerRecord, OwnedArtifact } from './artifacts/ledger.ts'
import { doctorOwnedArtifactsOnDisk } from './artifacts/doctor.ts'
import { hashText, parseJsonc } from './validation.ts'
import { list } from './list.ts'
import type { Lock, ResolvedInstructionSource } from './lock.ts'
import { loadInheritedConfig } from './declared-config.ts'
import {
  error as diagError,
  warning as diagWarning,
  hasErrors,
} from './diagnostics.ts'
import type { Diagnostic, DiagnosticFix } from './diagnostics.ts'
import {
  UserFacingError,
  detectInstalledTargets,
  expectedContent,
  planMcpCapabilities,
} from './generate.ts'
import type { McpCapabilityPlan } from './generate.ts'
import { validateMcpOutputFamilyContent } from './agents/output-families.ts'
import { guardMaterializableSources } from './guard-materializable-sources.ts'
import { projectMcpDoctorState } from './mcp/state-projection.ts'
import { siblingGeneratedPath } from './paths.ts'
import { isPlainObject, validateUserConfig } from './config-shape.ts'

type ValidatorOptions = {
  configPath: string
  /** Pre-parsed config. undefined = read from disk, null = treat as missing. */
  preloadedConfig?: Record<string, unknown> | null
  /** Pre-parsed lock. undefined = read from disk, null = treat as missing. */
  preloadedLock?: Record<string, unknown> | null
  /** Pre-parsed schema. undefined = read from disk, null = treat as missing. */
  preloadedSchema?: Record<string, unknown> | null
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
 * owned artifact (instruction copies, bridge symlinks, skill runtime
 * packages) must still match its recorded proof on disk, and instruction
 * copies must carry the content the current config produces. This is the one
 * place artifact state is judged; the skills validator only cross-checks its
 * bookkeeping against this ledger.
 */
function validateOwnedArtifacts(
  ctx: DoctorContext,
  lock: Record<string, unknown>,
  diagnostics: Diagnostic[],
  configPath: string,
): void {
  // MCP artifacts share the unified ledger but are judged solely by
  // validateMcpState (below), which understands user-owned preservation and the
  // output-family content checks. Excluding their `mcp:` ids here keeps that the
  // sole judge, so a hand-edited but valid MCP file does not also draw a generic
  // diverged/missing error from the on-disk proof check.
  const entries = parseOwnedArtifacts(lock.artifacts).filter(
    (entry) => !entry.id.startsWith('mcp:'),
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

  // Instruction copies mirror AGENTS.md, so a ledger hash that differs from
  // the currently expected content means the copy is stale, not edited.
  const instructionEntries = entries.filter(
    (entry) => entry.kind === 'file' && entry.id.startsWith('instructions:'),
  )

  if (instructionEntries.length > 0) {
    let expectedHash: string | null = null

    try {
      expectedHash = hashText(expectedContent(configPath).content)
    } catch {
      // Config errors are reported by the config validation path.
    }

    if (expectedHash !== null) {
      for (const entry of instructionEntries) {
        if (entry.kind === 'file' && entry.contentHash !== expectedHash) {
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

/** Checks that AGENTS.md exists and has a recognized generation header (current or legacy). */
function validateAgentsFile(
  ctx: DoctorContext,
  diagnostics: Diagnostic[],
): void {
  if (!fs.existsSync(ctx.agentsPath)) {
    diagnostics.push(
      diagError('agents-missing', 'missing AGENTS.md', {
        source: 'AGENTS.md',
        fix: RUN_GENERATE,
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

function validateMcpArtifactOutput(
  target: McpCapabilityPlan['mcpPlan']['targets'][number],
  content: string,
): string[] {
  return validateMcpOutputFamilyContent(target.outputFamily, content)
}

function readMcpArtifactOutputErrors(
  artifactPath: string,
  target: McpCapabilityPlan['mcpPlan']['targets'][number],
): string[] {
  try {
    if (!fs.statSync(artifactPath).isFile()) {
      return ['is not a file']
    }

    return validateMcpArtifactOutput(
      target,
      fs.readFileSync(artifactPath, 'utf8'),
    )
  } catch (error) {
    return [
      `cannot read: ${error instanceof Error ? error.message : String(error)}`,
    ]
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

  checkMcpOrphanedArtifacts(ctx, result.mcpPlan.orphanedArtifacts, diagnostics)

  for (const target of result.mcpPlan.targets) {
    const relPath = target.rootRelativePath
    const artifactPath = path.join(ctx.rootDir, relPath)
    const exists = fs.existsSync(artifactPath)
    const projection = projectMcpDoctorState({ exists, relPath, target })

    for (const message of projection.messages) {
      if (message.severity === 'error') {
        diagnostics.push(
          diagError(`mcp-${message.code}`, message.message, {
            source: relPath,
            fix: RUN_GENERATE,
          }),
        )
      } else {
        diagnostics.push(
          diagWarning(`mcp-${message.code}`, message.message, {
            source: relPath,
          }),
        )
      }
    }

    if (!exists) {
      continue
    }

    // Content validation applies only to artifacts with a lock ownership
    // record: those are the files whose bytes Agentplan wrote (or whose
    // managed content the user has since edited, where the validation
    // explains how it broke). Files without a record belong to the user, and
    // judging them against the managed output subset produced persistent
    // false "malformed" warnings for perfectly valid hand-written configs.
    if (!target.previousContentHash) {
      continue
    }

    const outputErrors = readMcpArtifactOutputErrors(artifactPath, target)

    if (outputErrors.length > 0) {
      diagnostics.push(
        diagError(
          'mcp-artifact-malformed',
          `malformed managed MCP artifact ${relPath}`,
          {
            source: relPath,
            detail: outputErrors.join('; '),
            fix: RUN_GENERATE,
          },
        ),
      )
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

/** Verifies that active harness instruction copies and skills bridge symlinks exist. */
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

/** Verifies that generated AGENTS.md, lock, and schema match the current config and sources. */
function doctor(options: ValidatorOptions): DoctorResult {
  const userConfigFilePath = path.resolve(options.configPath)
  const ctx: DoctorContext = {
    userConfigFilePath,
    rootDir: path.dirname(userConfigFilePath),
    lockPath: siblingGeneratedPath(userConfigFilePath, 'lock.json'),
    schemaPath: siblingGeneratedPath(userConfigFilePath, 'schema.json'),
    agentsPath: path.join(path.dirname(userConfigFilePath), 'AGENTS.md'),
  }

  const diagnostics: Diagnostic[] = []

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
    validateUserConfig(userConfig, diagnostics)

    // Safety gate, run early (before the lock/schema/AGENTS.md/bridge checks
    // below, all of which assume sources and outputs are disjoint): a
    // configured source must never overlap a materialized output path. Doctor
    // must catch this exactly like generate does, or a dangerous config could
    // sit undetected between generate runs.
    diagnostics.push(...guardMaterializableSources(ctx.rootDir, userConfig))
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

  if (lock) {
    validateLock(lock, diagnostics)
    validateOwnedArtifacts(ctx, lock, diagnostics, options.configPath)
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
  validateAgentsFile(ctx, diagnostics)

  // Re-run source resolution so doctor sees the same warnings generate would
  // emit (no-instruction-sources, missing source files, etc.). The drift
  // comparison below is gated on the absence of prior errors; the diagnostics
  // surfacing is not, because the operator benefits from knowing the config
  // would produce an empty AGENTS.md even when other things are also wrong.
  let expected: { content: string; diagnostics: Diagnostic[] } | null = null

  if (userConfig) {
    try {
      expected = expectedContent(options.configPath)
      for (const diagnostic of expected.diagnostics) {
        diagnostics.push(diagnostic)
      }
    } catch {
      // Config errors are reported by the config validation path above.
    }
  }

  // Check for content drift (AGENTS.md matches expected output).
  // Skip for legacy-generated files since they were created by the old tool.
  if (
    expected &&
    fs.existsSync(ctx.agentsPath) &&
    !diagnostics.some((d) => d.severity === 'error')
  ) {
    const actual = fs.readFileSync(ctx.agentsPath, 'utf8')

    if (actual.startsWith(GENERATED_HEADER) && actual !== expected.content) {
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
    validateMcpState(ctx, diagnostics, detectedTargets)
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
  kind: 'file' | 'symlink'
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
type DoctorReport = {
  configPath: string
  schemaVersion: number | null
  sources: ResolvedInstructionSource[]
  harnesses: Record<string, { active: boolean; reason: string }>
  artifacts: DoctorArtifactReport[]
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

/** Computes the current on-disk proof for one owned artifact, or null when absent. */
function readArtifactDiskProof(
  entry: OwnedArtifact,
  rootDir: string,
): string | null {
  const absolutePath = path.join(rootDir, entry.path)

  if (entry.kind === 'file') {
    try {
      if (!fs.lstatSync(absolutePath).isFile()) return null

      return hashText(fs.readFileSync(absolutePath, 'utf8'))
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

  const artifacts = lock
    ? parseOwnedArtifacts(lock.artifacts).map((entry) => {
        const ownerProof =
          entry.kind === 'file' ? entry.contentHash : entry.linkTarget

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
    : []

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
    diagnostics,
    verdict: { ok: !hasErrors(diagnostics), errors, warnings },
    ...(reportError !== undefined ? { reportError } : {}),
  }
}

export { doctor, buildDoctorReport }
export type { DoctorReport, DoctorArtifactReport }
