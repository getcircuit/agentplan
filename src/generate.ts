import { UserFacingError } from './user-facing-error.ts'
import { writeAtomic } from './write-atomic.ts'
import fs from 'node:fs'
import path from 'node:path'

import {
  isHarnessInstalled,
  planHarnessArtifacts,
  resolveHarnesses,
} from './harnesses.ts'
import type { HarnessResolution } from './harnesses.ts'
import {
  HARNESSES,
  HARNESS_IDS,
  appliesAtLocation,
  assertRegistryWritePathsContained,
  mcpSurfaces,
} from './agents/index.ts'
import type { HarnessId } from './agents/contract.ts'
import {
  configLayer,
  loadInheritedConfig,
  readInheritedConfig,
} from './declared-config.ts'
import type {
  ConfigLayer,
  InheritedConfig,
  InstructionExclusion,
  InstructionSource,
} from './declared-config.ts'
import { renderInstructions, resolveInstructions } from './instructions.ts'
import type { InstructionContents, InstructionMatch } from './instructions.ts'
import { scopedHarnessRefusals } from './instruction-config.ts'
import {
  error as diagError,
  hasErrors,
  warning as diagWarning,
} from './diagnostics.ts'
import type { Diagnostic } from './diagnostics.ts'
import { resolveMcpConfig } from './mcp/config.ts'
import { resolveHarnessGate } from './gate.ts'
import type { HarnessPreference } from './gate.ts'
import { enabledHarnesses, resolveRootHarnesses } from './gate-config.ts'
import {
  buildOwnedEntryMcpPlan,
  projectOwnedEntryMcpTargets,
} from './mcp/owned-entry-planner.ts'
import type { OwnedEntryTargetProjection } from './mcp/owned-entry-planner.ts'
import { emptyOperations } from './artifacts/materialize.ts'
import type { OwnedArtifact } from './artifacts/ledger.ts'
import type { SurfacePlan } from './surface-plan.ts'
import type { InstructionOwnership } from './artifacts/instruction-ledger.ts'
import type { McpConfig } from './mcp/validator.ts'
import { isHomeFolder, resolveUserPath, siblingGeneratedPath } from './paths.ts'
import {
  FOREIGN_LOCK_DETAIL,
  foreignLockVersionText,
  LOCK_SCHEMA_VERSION,
  newerLockRefusal,
  readLock,
  unreadableLockRefusal,
} from './lock.ts'
import type { Lock, ResolvedInstructionSource } from './lock.ts'
import { parseJsonc } from './validation.ts'
import type { UserConfig } from './user-config-contract.ts'
import { parseUserConfig } from './config-shape.ts'
import {
  lock1xTakeoverDetail,
  takeOverLock1x,
} from './upgrade-from-1x/lock-1x.ts'
import userConfigJsonSchema from './user-config.schema.json' with { type: 'json' }

// Types

type GeneratorOptions = {
  configPath: string
  dryRun?: boolean
  /**
   * Host detection result, computed once per command and threaded in so the
   * read paths (doctor, list) that already detect for their own surfaces do not
   * re-probe the filesystem inside generate. Omit to detect here.
   */
  detectedHarnesses?: Set<HarnessId>
  /**
   * Pre-parsed, pre-validated user config, threaded by `generateWorkspace` so a
   * single full-generate run reads `agentplan.jsonc` exactly once and every
   * surface is built from the same bytes (no read-then-edit-then-read TOCTOU).
   * `exists: false` means the file was absent, which still drives the
   * default-config-creation path. Omit entirely and generate reads + validates
   * the file itself, so direct callers keep working unchanged.
   */
  userConfigSnapshot?: UserConfigSnapshot
}

/** A user config read once and validated, or the marker that the file is absent. */
type UserConfigSnapshot =
  | { exists: true; config: UserConfig; inherited: InheritedConfig }
  | { exists: false }

type GeneratorContext = {
  rootDir: string
  userConfigPath: string
}

type ResolvedConfig = {
  instructionSources: InstructionSource[]
  instructionExclusions: InstructionExclusion[]
  /** The unified root gate, keyed by HarnessId, validated and merged. */
  harnesses: Record<string, HarnessPreference>
  mcp: McpConfig
}

type PackageCapabilityPlan = {
  harnesses: Record<string, HarnessResolution>
  /** Harnesses detected as installed on this machine. */
  detectedHarnesses: Set<HarnessId>
}

type McpCapabilityPlan = {
  configPath: string
  mcp: McpConfig
  /** The root `harnesses` gate, validated and merged over the `extends` chain. */
  harnesses: Record<string, HarnessPreference>
  /**
   * Owned-entry surface projections (opencode, Gemini, ...). Every MCP surface
   * is owned-entry, so list and report views read desired/materialized state
   * from here.
   */
  ownedEntryTargets: OwnedEntryTargetProjection[]
  diagnostics: Diagnostic[]
}

/** Structured output from instruction generation for the CLI to write. */
type GenerateResult = {
  dryRun: boolean
  /**
   * Every signal this run produces, in one structured channel. Severity,
   * code, summary, source, and fix all live on the item. The CLI renders
   * via `emitDiagnostics`, exit codes derive from `hasErrors`, and the JSON
   * shape stays full-fidelity for downstream consumers.
   */
  diagnostics: Diagnostic[]
  /** Instruction ownership is committed only after file execution succeeds. */
  instructionOwnership: InstructionOwnership
  /** Lock data. Null on dry run. */
  lock: Lock | null
  /** Schema data. Null on dry run. */
  schema: Record<string, unknown> | null
  /** Harness resolution, for reporting which bridges are active and why. */
  harnesses: Record<string, HarnessResolution>
  /**
   * Each materialized surface's apply-time operations, ownership ledger, and
   * diagnostics, in fixed write order (mcp, then harness). Apply merges these
   * into one executor pass; adding a future surface is additive here.
   */
  surfacePlans: SurfacePlan[]
  /** Normalized MCP config after base/user resolution. */
  mcp: McpConfig
  /** Harness ids whose tool was detected installed, for surfaces gated on detection. */
  detectedHarnesses: Set<HarnessId>
  /** Harness ids the root `harnesses` gate explicitly set to disabled. */
  disabledHarnesses: Set<string>
  /**
   * The resolved enabled-harness set: for every harness id, resolveHarnessGate's
   * verdict (explicit `harnesses.<id> = "enabled"` wins over detection; explicit
   * "disabled" loses; otherwise detection decides). The custom-agents surface
   * gates on THIS so an explicitly enabled but undetected harness still
   * materializes and still counts as a cross-reader for conflict detection.
   */
  enabledHarnesses: Set<HarnessId>
  /**
   * The prior ownership records this run planned against: the current lock's,
   * or those taken over from an older lock. The surfaces generateWorkspace
   * plans outside this function read these too, so every surface agrees.
   */
  previousArtifacts: OwnedArtifact[]
}

// Utilities

function resolveContextPath(ctx: GeneratorContext, filePath: string): string {
  return resolveUserPath(ctx.rootDir, filePath)
}

/**
 * Reads the user config file through the read schema, or returns null when the
 * file is absent. Throws a UserFacingError naming every shape problem.
 */
function readUserConfigFile(ctx: GeneratorContext): UserConfig | null {
  const absolutePath = resolveContextPath(ctx, ctx.userConfigPath)

  if (!fs.existsSync(absolutePath)) return null

  return userConfigFromText(
    fs.readFileSync(absolutePath, 'utf8'),
    ctx.userConfigPath,
  )
}

/**
 * Parses user config text and checks it against the read schema. Throws a
 * UserFacingError naming every shape problem, attributed to `configPath`.
 */
function userConfigFromText(text: string, configPath: string): UserConfig {
  const { config, diagnostics } = parseUserConfig(parseJsonc<unknown>(text))

  if (config === null) {
    const summary = diagnostics.map((d) => d.summary).join('\n')

    throw new UserFacingError(
      `invalid agentplan config in ${configPath}\n${summary}`,
    )
  }

  return config
}

/**
 * The user config `generate` runs on: the threaded snapshot when one is given
 * (read + validated once upstream), otherwise a fresh read of the file. Returns
 * null for an absent file, which the caller turns into the config-creation path.
 */
function resolveExistingUserConfig(
  ctx: GeneratorContext,
  snapshot: UserConfigSnapshot | undefined,
): UserConfig | null {
  if (snapshot !== undefined) {
    return snapshot.exists ? snapshot.config : null
  }

  return readUserConfigFile(ctx)
}

// Config loading and merging

function loadUserConfig(ctx: GeneratorContext): UserConfig {
  return readUserConfigFile(ctx) ?? { sources: { instructions: [] } }
}

/**
 * Merges base and user config. Instruction sources are concatenated and
 * deduplicated. Skill sources are merged per category. The root `harnesses` gate
 * and the `mcp` server map are merged with user values overriding base values
 * per key, then validated.
 */
function resolveConfig(
  ctx: GeneratorContext,
  userConfig: UserConfig,
  inherited: ConfigLayer,
): ResolvedConfig {
  const user = configLayer(userConfig)

  const harnessesResult = resolveRootHarnesses(
    inherited.harnesses,
    userConfig.harnesses,
  )

  if (!harnessesResult.ok) {
    throw configResolutionError(
      ctx,
      userConfig,
      harnessesResult.source,
      harnessesResult.errors,
      'harnesses',
    )
  }

  const mcpResult = resolveMcpConfig(inherited.mcp, userConfig.mcp)

  if (!mcpResult.ok) {
    throw configResolutionError(
      ctx,
      userConfig,
      mcpResult.source,
      mcpResult.errors,
      'MCP config',
    )
  }

  const instructionSources = [...inherited.instructions, ...user.instructions]
  const instructionExclusions = [
    ...inherited.instructionExclusions,
    ...user.instructionExclusions,
  ]

  const scopeError = ownInstructionFileError(ctx, [
    ...instructionSources,
    ...instructionExclusions,
  ])

  if (scopeError !== null) throw new UserFacingError(scopeError)

  return {
    instructionSources,
    instructionExclusions,
    harnesses: harnessesResult.value,
    mcp: mcpResult.value,
  }
}

/**
 * Loads the inherited config for a read-only view such as the dashboard or the
 * MCP plan `list` reports. A missing or rejected base becomes a warning and its
 * content is skipped, so the view still shows the rest. The CLI commands that
 * read bases fail on such a base before they get here (see
 * `configContractDiagnostics`); writing commands use
 * `validatedInheritedLayer`, which rejects the same config.
 */
function loadInheritedConfigForReading(
  ctx: GeneratorContext,
  extendsValue: unknown,
  diagnostics: Diagnostic[],
): ConfigLayer {
  const baseDiagnostics: Diagnostic[] = []
  const inherited = loadInheritedConfig(
    ctx.rootDir,
    extendsValue,
    baseDiagnostics,
  )

  for (const diagnostic of baseDiagnostics) {
    diagnostics.push({ ...diagnostic, severity: 'warning' })
  }

  return inherited
}

/**
 * Reads the user config for a diagnostics view, or returns null when it cannot
 * be read; the config check reports that failure on its own.
 */
function userConfigForDiagnostics(configPath: string): UserConfig | null {
  try {
    return loadUserConfig({
      rootDir: path.dirname(path.resolve(configPath)),
      userConfigPath: path.resolve(configPath),
    })
  } catch {
    return null
  }
}

/**
 * Checks that a parsed config's root `harnesses` gate and `mcp` servers
 * resolve over its extends bases, as generate requires before it plans.
 * Returns one error for each section that does not resolve, naming the file
 * that carries the problem. A base that fails to load contributes nothing
 * here; {@link readInheritedConfig} reports it.
 */
function resolvedConfigDiagnostics(
  configPath: string,
  userConfig: UserConfig,
  inherited: ConfigLayer,
): Diagnostic[] {
  const ctx: GeneratorContext = {
    rootDir: path.dirname(path.resolve(configPath)),
    userConfigPath: path.resolve(configPath),
  }
  const diagnostics: Diagnostic[] = []
  const harnesses = resolveRootHarnesses(
    inherited.harnesses,
    userConfig.harnesses,
  )

  if (!harnesses.ok) {
    const { message } = configResolutionError(
      ctx,
      userConfig,
      harnesses.source,
      harnesses.errors,
      'harnesses',
    )

    diagnostics.push(diagError('config-harnesses-invalid', message))
  }

  const mcp = resolveMcpConfig(inherited.mcp, userConfig.mcp)

  if (!mcp.ok) {
    const { message } = configResolutionError(
      ctx,
      userConfig,
      mcp.source,
      mcp.errors,
      'MCP config',
    )

    diagnostics.push(diagError('mcp-config-invalid', message))
  }

  const user = configLayer(userConfig)
  const scopeError = ownInstructionFileError(ctx, [
    ...inherited.instructions,
    ...user.instructions,
    ...inherited.instructionExclusions,
    ...user.instructionExclusions,
  ])

  if (scopeError !== null) {
    diagnostics.push(diagError('config-shape-sources-instructions', scopeError))
  }

  return diagnostics
}

/**
 * Returns every reason generate would reject a config before planning: its
 * extends bases ({@link readInheritedConfig}), then, when they load,
 * its `harnesses` and `mcp` sections and the harnesses its instruction
 * entries name ({@link resolvedConfigDiagnostics}).
 * Returns nothing when the config itself cannot be read.
 */
function configContractDiagnostics(configPath: string): Diagnostic[] {
  const userConfig = userConfigForDiagnostics(configPath)

  if (!userConfig) return []

  const inherited = readInheritedConfig(
    path.dirname(path.resolve(configPath)),
    userConfig.extends,
  )

  if (hasErrors(inherited.diagnostics)) return inherited.diagnostics

  return [
    ...inherited.diagnostics,
    ...resolvedConfigDiagnostics(configPath, userConfig, inherited.layer),
  ]
}

/**
 * Returns the problems found loading a config's extends bases, all as
 * warnings, for the dashboard and the `list` report, which show a broken base
 * as an issue next to the rest of the state. Returns nothing when the config
 * itself cannot be read.
 */
function inheritedConfigWarnings(configPath: string): Diagnostic[] {
  const userConfig = userConfigForDiagnostics(configPath)

  if (!userConfig) return []

  return readInheritedConfig(
    path.dirname(path.resolve(configPath)),
    userConfig.extends,
  ).diagnostics.map((diagnostic) => ({ ...diagnostic, severity: 'warning' }))
}

/**
 * Returns the bases' layer for a writing command, adding the problems found
 * loading them to `diagnostics`. Throws a UserFacingError naming each base
 * that is missing, malformed or rejected.
 */
function validatedInheritedLayer(
  inherited: InheritedConfig,
  diagnostics: Diagnostic[],
): ConfigLayer {
  diagnostics.push(...inherited.diagnostics)

  if (hasErrors(inherited.diagnostics)) {
    throw new UserFacingError(
      `invalid agentplan extends config\n${inherited.diagnostics
        .filter((diagnostic) => diagnostic.severity === 'error')
        .map(
          (diagnostic) =>
            `${diagnostic.source ?? 'extends'}: ${diagnostic.summary}`,
        )
        .join('\n')}`,
    )
  }

  return inherited.layer
}

/**
 * The error message for instruction entries that name a harness this config's
 * location gives no instruction file of its own ({@link scopedHarnessRefusals}),
 * or null when none do. Each entry is blamed on the config or extends base that
 * declared it.
 */
function ownInstructionFileError(
  ctx: GeneratorContext,
  entries: { pattern: string; harnesses: HarnessId[] | null; layer: string }[],
): string | null {
  const atHome = isHomeFolder(ctx.rootDir)
  const problemsByFile = new Map<string, string[]>()

  for (const entry of entries) {
    const file =
      entry.layer === 'self'
        ? ctx.userConfigPath
        : resolveContextPath(ctx, entry.layer)
    const refusals = scopedHarnessRefusals(entry.harnesses ?? [], atHome).map(
      (refusal) => `${entry.pattern}: ${refusal}`,
    )

    if (refusals.length > 0) {
      problemsByFile.set(file, [
        ...(problemsByFile.get(file) ?? []),
        ...refusals,
      ])
    }
  }

  if (problemsByFile.size === 0) return null

  return [...problemsByFile]
    .map(
      ([file, problems]) =>
        `invalid sources.instructions in ${file}\n${problems.join('\n')}`,
    )
    .join('\n')
}

/**
 * Builds a UserFacingError that blames the file actually carrying the broken
 * block: a base-only failure would otherwise send the user hunting through
 * their own config.
 */
function configResolutionError(
  ctx: GeneratorContext,
  userConfig: UserConfig,
  source: 'base' | 'merged',
  errors: Array<{ path: string; message: string }>,
  label: string,
): UserFacingError {
  const details = errors
    .map((error) => `${error.path}: ${error.message}`)
    .join('\n')

  // When several bases are extended the first one is the blame target for a
  // base-level failure; a single string base resolves to itself.
  const baseRelative = Array.isArray(userConfig.extends)
    ? userConfig.extends[0]
    : userConfig.extends

  const sourcePath =
    source === 'base' && baseRelative
      ? resolveContextPath(ctx, baseRelative)
      : ctx.userConfigPath

  return new UserFacingError(`invalid ${label} in ${sourcePath}\n${details}`)
}

function buildPackageCapabilityPlan(
  resolved: ResolvedConfig,
  detectedHarnesses: Set<HarnessId>,
): PackageCapabilityPlan {
  return {
    harnesses: resolveHarnesses(resolved.harnesses, detectedHarnesses),
    detectedHarnesses,
  }
}

/**
 * Probes which harnesses appear installed on this machine, keyed by harness id.
 * Detection is per-harness, independent of which surfaces a harness owns: a
 * harness with only an instruction bridge must be detectable too. The
 * MCP planner gates each surface by its harness's `targetId`, so this per-harness
 * set drives detection defaults directly. This is the single place generation
 * reads the host filesystem for detection; the registry and the planner stay
 * free of host-fs probing.
 */
function detectInstalledHarnesses(): Set<HarnessId> {
  const detected = new Set<HarnessId>()

  for (const harness of HARNESSES) {
    if (isHarnessInstalled(harness.detection)) {
      detected.add(harness.id)
    }
  }

  return detected
}

// Lock

/**
 * Assembles the unified instruction lock from resolved sources and the bridge
 * ledger. The unified `artifacts[]` ledger carries every surface's ownership:
 * this run's skill bridge symlinks lead, and apply derives instruction file
 * claims from execution outcomes and appends them alongside owned-entry MCP,
 * skills, and custom-agent entries.
 */
function buildLock(
  resolvedSources: InstructionMatch[],
  harnessLedger: OwnedArtifact[],
): Lock {
  return {
    schemaVersion: LOCK_SCHEMA_VERSION,
    instructions: {
      sources: resolvedSources.map((source) => {
        const entry: ResolvedInstructionSource = {
          path: source.path,
          origin: source.layer === 'self' ? 'user' : 'base',
        }

        if (source.matchedBy) {
          entry.matchedBy = source.matchedBy
        }
        if (source.harnesses) {
          entry.harnesses = source.harnesses
        }

        return entry
      }),
    },
    artifacts: [...harnessLedger],
  }
}

/**
 * The prior lock's ownership as this run may use it. A lock this version wrote
 * grants its records. An older lock adds a `lock-schema-version` warning and
 * grants the records src/upgrade-from-1x translates from it, each proved by
 * what is on disk now so this run overwrites it, or none when it translates
 * nothing. An unreadable lock or one a newer agentplan wrote throws a
 * {@link UserFacingError} before anything is planned, because this run would
 * replace it with a lock that drops every record it held.
 *
 * `trustsGeneratedHeader` is true only when there is no lock at all. Once a
 * lock exists, only its records prove ownership: a header-marked file it does
 * not record may hold the user's edits, and a fresh lock written by this run
 * would otherwise turn the header into proof on the next run.
 */
function previousOwnership(
  ctx: GeneratorContext,
  diagnostics: Diagnostic[],
): { artifacts: OwnedArtifact[]; trustsGeneratedHeader: boolean } {
  const lockPath = siblingGeneratedPath(ctx.userConfigPath, 'lock.json')
  const read = readLock(lockPath)

  if (read.status === 'unreadable') {
    throw new UserFacingError(
      `${unreadableLockRefusal(lockPath)} No files were written.`,
    )
  }
  if (read.status === 'newer-version') {
    throw new UserFacingError(
      `${newerLockRefusal(lockPath, read.schemaVersion)} No files were written.`,
    )
  }
  if (read.status === 'older-version') {
    const takenOver = takeOverLock1x(read.document, ctx.rootDir)
    const versionText = `agentplan.lock.json has ${foreignLockVersionText(read.schemaVersion)}`

    diagnostics.push(
      takenOver === null
        ? diagWarning(
            'lock-schema-version',
            `${versionText}; rebuilding ownership from scratch`,
            {
              detail: FOREIGN_LOCK_DETAIL,
              fix: {
                kind: 'note',
                text: 'Delete each file or entry reported as preserved that agentplan should manage again, then rerun agentplan generate.',
              },
            },
          )
        : diagWarning(
            'lock-schema-version',
            `${versionText}; taking over and overwriting what it records`,
            {
              detail: lock1xTakeoverDetail(read.document, ctx.rootDir),
              fix: {
                kind: 'note',
                text: 'Review the changes with git diff, and move any edit you want to keep into the sources agentplan generates from.',
              },
            },
          ),
    )

    return { artifacts: takenOver ?? [], trustsGeneratedHeader: false }
  }

  return {
    artifacts: read.status === 'current' ? read.artifacts : [],
    trustsGeneratedHeader: read.status === 'missing',
  }
}

/**
 * Runs each MCP surface's per-surface runtime diagnostics (`collectDiagnostics`)
 * against the servers that surface actually materializes. Every MCP surface is
 * owned-entry now, so the emitting-server set is derived from the
 * same inputs the owned-entry planner materializes from — the surface's gate
 * plus its registry mapper — never from the whole-file plan (which is
 * permanently empty and previously left these collectors unreachable: Claude
 * Code's pending-approval notice and opencode's remote-OAuth warning went dark).
 *
 * A server is "emitting" for a surface when it is enabled AND the surface's
 * owned-entry mapper produces a value for it. Also passes omitted names so an
 * adapter can explain when its format cannot represent a server.
 */
function collectHarnessMcpDiagnostics(
  mcp: McpConfig,
  harnesses: Record<string, HarnessPreference>,
  detectedHarnesses: Set<HarnessId>,
  atHome: boolean,
): Diagnostic[] {
  const diagnostics: Diagnostic[] = []

  for (const { harness, surface } of mcpSurfaces()) {
    if (!appliesAtLocation(surface, atHome)) continue
    if (!surface.collectDiagnostics) continue

    const gate = resolveHarnessGate(
      harness.id,
      harnesses,
      detectedHarnesses.has(harness.id),
    )
    if (gate.value !== 'enabled') continue

    const servers = Object.entries(mcp.servers)
      .filter(
        ([name, server]) =>
          server.enabled && surface.mapServer(server, name) !== undefined,
      )
      .map(([name, server]) => ({ name, server }))

    const omittedServers = Object.entries(mcp.servers)
      .filter(([name, server]) => surface.mapServer(server, name) === undefined)
      .map(([name]) => name)
    diagnostics.push(...surface.collectDiagnostics({ servers, omittedServers }))
  }

  return diagnostics
}

// Schema

/**
 * The `agentplan.schema.json` contract editors use, before skill autocomplete
 * is merged in. Generated from the valibot user config schema by
 * `yarn gen:config-schema`; a fresh copy each call, so callers may change it.
 */
function buildUserSchema(): Record<string, unknown> {
  return structuredClone(userConfigJsonSchema)
}

/**
 * Builds the starter `agentplan.jsonc` that `generate` writes when no config
 * exists. It lists every registered harness in `harnesses`: "enabled" when the
 * harness was detected on this machine, "disabled" otherwise. Listing each one
 * keeps the committed file from depending on the next person's home directory,
 * because an omitted harness falls back to that person's detection.
 */
function defaultUserConfigTemplate(
  detectedHarnesses: Set<HarnessId>,
  schemaFileName: string,
): string {
  const harnessLines = HARNESS_IDS.map((harnessId, index) => {
    const preference = detectedHarnesses.has(harnessId) ? 'enabled' : 'disabled'
    const separator = index < HARNESS_IDS.length - 1 ? ',' : ''

    return `    "${harnessId}": "${preference}"${separator}`
  })

  return [
    '{',
    `  "$schema": ${JSON.stringify(`./${schemaFileName}`)},`,
    '  "sources": {',
    '    "instructions": [],',
    '    "skills": {',
    '      "global": [],',
    '      "scoped": []',
    '    }',
    '  },',
    '  "skills": {},',
    '  "harnesses": {',
    ...harnessLines,
    '  }',
    '}',
    '',
  ].join('\n')
}

/**
 * Writes the starter `agentplan.jsonc` and its editor schema, and nothing else.
 *
 * `generate` calls this when no config exists, then stops: generating from an
 * empty starter would write instruction files with no instructions, which hide
 * a hand-written AGENTS.md from every agent that reads its own file
 * (CLAUDE.md, GEMINI.md, .junie/guidelines.md). The person adds sources and
 * reruns instead. With `dryRun` it writes nothing. Returns the paths it wrote,
 * or would write.
 */
function writeStarterConfig(
  configPath: string,
  dryRun: boolean,
  detectedHarnesses = detectInstalledHarnesses(),
): string[] {
  const schemaPath = siblingGeneratedPath(configPath, 'schema.json')

  if (!dryRun) {
    fs.mkdirSync(path.dirname(configPath), { recursive: true })
    // The config first, only if none exists, so a config that appeared since
    // the caller looked stops the run before the schema is touched.
    const template = defaultUserConfigTemplate(
      detectedHarnesses,
      path.basename(schemaPath),
    )

    fs.writeFileSync(configPath, template, { flag: 'wx' })

    try {
      writeAtomic(schemaPath, `${JSON.stringify(buildUserSchema(), null, 2)}\n`)
    } catch (error) {
      // Take back the config this run created, so a retry starts over instead
      // of generating from a starter the user never saw. A file someone wrote
      // there since is theirs and stays. Node has no compare-and-delete, so a
      // write landing between this read and the removal is still lost.
      let current: string | null = null

      try {
        current = fs.readFileSync(configPath, 'utf8')
      } catch {
        // Already gone: nothing to take back.
      }
      if (current === template) fs.rmSync(configPath, { force: true })
      throw error
    }
  }

  return [configPath, schemaPath]
}

// Main

/**
 * Resolves instruction sources and returns structured artifacts for the CLI to
 * write and materialize.
 */
function generate(options: GeneratorOptions): GenerateResult {
  // Tripwire: fail loudly before any materialization if a harness surface ever
  // declares a write target outside the config's folder. This makes a future
  // unsafe path a named error instead of a silent cross-repo clobber.
  assertRegistryWritePathsContained()

  const ctx: GeneratorContext = {
    rootDir: path.dirname(path.resolve(options.configPath)),
    userConfigPath: path.resolve(options.configPath),
  }

  const diagnostics: Diagnostic[] = []
  const detectedHarnesses =
    options.detectedHarnesses ?? detectInstalledHarnesses()
  // When generateWorkspace already read + validated the file, reuse that single
  // snapshot; otherwise read it here so direct callers stay self-sufficient.
  const userConfig = resolveExistingUserConfig(ctx, options.userConfigSnapshot)

  if (!userConfig) {
    // Only the CLI creates a starter config, and then stops: generating from
    // an empty starter would write instruction files with no instructions.
    throw new UserFacingError(
      `Config not found: ${ctx.userConfigPath}. Run agentplan generate in that folder to create a starter config.`,
    )
  }

  const inherited = validatedInheritedLayer(
    options.userConfigSnapshot?.exists
      ? options.userConfigSnapshot.inherited
      : readInheritedConfig(ctx.rootDir, userConfig.extends),
    diagnostics,
  )

  const resolved = resolveConfig(ctx, userConfig, inherited)
  const instructionPlan = resolveInstructions(
    ctx.rootDir,
    resolved.instructionSources,
    resolved.instructionExclusions,
  )
  const atHome = isHomeFolder(ctx.rootDir)
  const instructions = renderInstructions(instructionPlan, atHome)
  diagnostics.push(...instructions.diagnostics)

  const packagePlan = buildPackageCapabilityPlan(resolved, detectedHarnesses)
  const { harnesses } = packagePlan

  const previous = previousOwnership(ctx, diagnostics)

  diagnostics.push(
    ...collectHarnessMcpDiagnostics(
      resolved.mcp,
      resolved.harnesses,
      packagePlan.detectedHarnesses,
      atHome,
    ),
  )

  // Owned-entry MCP surfaces (every MCP surface): one grouped
  // per-entry operation per surface.
  const ownedEntryMcpPlan = buildOwnedEntryMcpPlan({
    atHome,
    mcp: resolved.mcp,
    harnesses: resolved.harnesses,
    detectedHarnesses: packagePlan.detectedHarnesses,
    previousArtifacts: previous.artifacts,
  })

  const harnessPlan = planHarnessArtifacts({
    rootDir: ctx.rootDir,
    canonicalContent: instructions.canonical,
    dryRun: options.dryRun ?? false,
    instructionContentByHarness: instructions.byHarness,
    harnesses,
    previousArtifacts: previous.artifacts,
    trustsGeneratedHeader: previous.trustsGeneratedHeader,
  })

  diagnostics.push(...harnessPlan.diagnostics)

  // Each surface contributes its apply-time operations in fixed write order.
  const surfacePlans: SurfacePlan[] = [
    {
      surfaceId: 'mcp',
      // All MCP materialization is per-entry, so this surface has no
      // whole-file operations.
      operations: emptyOperations(),
      ledger: [],
      diagnostics: [],
      // Every adapter-owned MCP operation rides the mcp surface slot.
      // apply executes them through the owned-entry executor and builds their
      // outcome-aware ledger records after execution.
      ownedEntryOperations: ownedEntryMcpPlan.operations,
    },
    {
      surfaceId: 'harness',
      operations: harnessPlan.operations,
      ledger: harnessPlan.ledger,
      diagnostics: [],
    },
  ]

  // Owned-entry surfaces contribute their per-entry records after execution in
  // apply, built from outcomes.
  const lock = buildLock(instructionPlan.contributors, harnessPlan.ledger)

  const schema = buildUserSchema()
  const disabledHarnesses = new Set(
    Object.entries(resolved.harnesses)
      .filter(([, preference]) => preference === 'disabled')
      .map(([id]) => id),
  )

  // Every surface after this one gates on this exact set.
  const enabled = enabledHarnesses(resolved.harnesses, detectedHarnesses)

  if (options.dryRun) {
    return {
      dryRun: true,
      diagnostics,
      instructionOwnership: harnessPlan.instructionOwnership,
      lock: null,
      schema: null,
      harnesses,
      surfacePlans,
      mcp: resolved.mcp,
      detectedHarnesses: packagePlan.detectedHarnesses,
      disabledHarnesses,
      enabledHarnesses: enabled,
      previousArtifacts: previous.artifacts,
    }
  }

  return {
    dryRun: false,
    diagnostics,
    instructionOwnership: harnessPlan.instructionOwnership,
    lock,
    schema,
    harnesses,
    surfacePlans,
    mcp: resolved.mcp,
    detectedHarnesses: packagePlan.detectedHarnesses,
    disabledHarnesses,
    enabledHarnesses: enabled,
    previousArtifacts: previous.artifacts,
  }
}

/**
 * Returns the expected canonical and per-harness instruction content for a given
 * config path without writing files. Doctor uses it to detect canonical and
 * bridge drift.
 */
function expectedInstructionContents(configPath: string): InstructionContents {
  const ctx: GeneratorContext = {
    rootDir: path.dirname(path.resolve(configPath)),
    userConfigPath: path.resolve(configPath),
  }

  const userConfig = loadUserConfig(ctx)
  // Doctor's config check already reports base warnings; keep only the stop.
  const inherited = validatedInheritedLayer(
    readInheritedConfig(ctx.rootDir, userConfig.extends),
    [],
  )

  const resolved = resolveConfig(ctx, userConfig, inherited)
  const plan = resolveInstructions(
    ctx.rootDir,
    resolved.instructionSources,
    resolved.instructionExclusions,
  )

  return renderInstructions(plan, isHomeFolder(ctx.rootDir))
}

function planMcpCapabilities(options: GeneratorOptions): McpCapabilityPlan {
  const ctx: GeneratorContext = {
    rootDir: path.dirname(path.resolve(options.configPath)),
    userConfigPath: path.resolve(options.configPath),
  }
  const diagnostics: Diagnostic[] = []
  const userConfig = loadUserConfig(ctx)
  const inherited = loadInheritedConfigForReading(
    ctx,
    userConfig.extends,
    diagnostics,
  )
  const resolved = resolveConfig(ctx, userConfig, inherited)
  const detectedHarnesses =
    options.detectedHarnesses ?? detectInstalledHarnesses()
  const atHome = isHomeFolder(ctx.rootDir)
  diagnostics.push(
    ...collectHarnessMcpDiagnostics(
      resolved.mcp,
      resolved.harnesses,
      detectedHarnesses,
      atHome,
    ),
  )

  return {
    configPath: ctx.userConfigPath,
    mcp: resolved.mcp,
    harnesses: resolved.harnesses,
    ownedEntryTargets: projectOwnedEntryMcpTargets(
      resolved.mcp,
      enabledHarnesses(resolved.harnesses, detectedHarnesses),
      atHome,
    ),
    diagnostics,
  }
}

export {
  buildUserSchema,
  configContractDiagnostics,
  detectInstalledHarnesses,
  expectedInstructionContents,
  generate,
  inheritedConfigWarnings,
  planMcpCapabilities,
  resolvedConfigDiagnostics,
  writeStarterConfig,
  type GenerateResult,
  type McpCapabilityPlan,
  type UserConfigSnapshot,
}
