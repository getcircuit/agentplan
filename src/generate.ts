import fs from 'node:fs'
import path from 'node:path'

import {
  GENERATED_HEADER,
  isAgentInstalled,
  planHarnessArtifacts,
  resolveHarnesses,
} from './harnesses.ts'
import type { HarnessResolution } from './harnesses.ts'
import {
  AGENTS,
  AGENT_IDS,
  agentBridgeInstructionPaths,
  assertRegistryWritePathsContained,
  mcpSurfaces,
} from './agents/index.ts'
import type { AgentId } from './agents/contract.ts'
import { configLayer, loadInheritedConfig } from './declared-config.ts'
import type {
  ConfigLayer,
  InstructionExclusion,
  InstructionSource,
} from './declared-config.ts'
import { resolveInstructionExclusions } from './instruction-exclusions.ts'
import {
  hasErrors,
  notice as diagNotice,
  warning as diagWarning,
} from './diagnostics.ts'
import type { Diagnostic } from './diagnostics.ts'
import { resolveMcpConfig } from './mcp/config.ts'
import { resolveAgentGate } from './gate.ts'
import type { TargetPreference } from './gate.ts'
import { resolveRootTargets } from './gate-config.ts'
import { planMcpOrphanRemovals } from './mcp/materialize.ts'
import {
  buildOwnedEntryMcpPlan,
  projectOwnedEntryMcpTargets,
} from './mcp/owned-entry-planner.ts'
import type { OwnedEntryTargetProjection } from './mcp/owned-entry-planner.ts'
import { migrateOwnedEntryLock } from './mcp/owned-entry-migration.ts'
import { readUnifiedMcpOwnership } from './mcp/targets.ts'
import { isContainedRelativePath } from './artifacts/ledger.ts'
import type { ArtifactLedgerRecord, OwnedArtifact } from './artifacts/ledger.ts'
import type { SurfacePlan } from './artifacts/surface-plan.ts'
import type { McpConfig } from './mcp/validator.ts'
import { resolveUserPath, siblingGeneratedPath } from './paths.ts'
import { isGlobPattern, resolveGlobFiles } from './source-glob.ts'
import type { Lock, ResolvedInstructionSource } from './lock.ts'
import { isRecord, normalizeSourceContent, parseJsonc } from './validation.ts'
import {
  skillPreferenceKeyPatternSource,
  skillPreferenceValues,
} from './user-config-contract.ts'
import { validateUserConfigShape } from './config-shape.ts'

// Types

type GeneratorOptions = {
  configPath: string
  dryRun?: boolean
  /**
   * Host detection result, computed once per command and threaded in so the
   * read paths (doctor, list) that already detect for their own surfaces do not
   * re-probe the filesystem inside generate. Omit to detect here.
   */
  detectedTargets?: Set<AgentId>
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
  | { exists: true; config: UserConfig }
  | { exists: false }

type GeneratorContext = {
  rootDir: string
  userConfigPath: string
}

type ResolvedConfig = {
  instructionSources: InstructionSource[]
  instructionExclusions: InstructionExclusion[]
  /** The unified root gate, keyed by AgentId, validated and merged. */
  targets: Record<string, TargetPreference>
  mcp: McpConfig
}

type PackageCapabilityPlan = {
  harnesses: Record<string, HarnessResolution>
  /** Targets whose harness was detected as installed on this machine. */
  detectedTargets: Set<AgentId>
}

type McpCapabilityPlan = {
  configPath: string
  mcp: McpConfig
  /**
   * Retired whole-file MCP lock claims scheduled for cleanup. No MCP surface
   * owns a whole file any longer (design-04); doctor reports these and generate
   * removes them.
   */
  orphanedMcpArtifacts: ArtifactLedgerRecord[]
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
  /** AGENTS.md content. Null on dry run. */
  agentsContent: string | null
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
  /**
   * Retired whole-file MCP lock claims this run schedules for removal (a surface
   * that once owned a whole file and no longer exists). Empty in the common case.
   */
  orphanedMcpArtifacts: ArtifactLedgerRecord[]
  /** Whether the user config file was created because it was missing. */
  configCreated: boolean
  /** Default config content when configCreated is true. */
  defaultConfigContent: string | null
  /** Agent ids whose harness was detected installed, for surfaces gated on detection. */
  detectedTargets: Set<AgentId>
  /** Agent ids the root `targets` gate explicitly set to disabled. */
  disabledTargets: Set<string>
  /**
   * The resolved enabled-harness set: for every agent id, resolveAgentGate's
   * verdict (explicit `targets.<id> = "enabled"` wins over detection; explicit
   * "disabled" loses; otherwise detection decides). The custom-agents surface
   * gates on THIS so an explicitly enabled but undetected harness still
   * materializes and still counts as a cross-reader for conflict detection.
   */
  enabledTargets: Set<AgentId>
}

/** Sources section shape — shared between base and user configs. */
type SourcesConfig = {
  instructions?: Array<
    | string
    | { from: string; targets: AgentId[] }
    | { exclude: string; targets?: AgentId[] }
  >
  skills?: {
    global?: string[]
    scoped?: string[]
  }
  customAgents?: string[]
}

/**
 * A skill preference value as it appears in the user config. The string union
 * mirrors the runtime contract `generateSkills` enforces (`validateSkillPreferences`
 * is the boundary that rejects anything else); declaring it here lets the parsed
 * snapshot flow into the skill generator without a cast.
 */
type SkillPreferenceValue = 'disabled' | 'enabled' | `file:${string}`

/** User config shape after JSONC parsing. */
type UserConfig = {
  $schema?: string
  extends?: string | string[]
  sources?: SourcesConfig
  skills?: Record<string, SkillPreferenceValue>
  targets?: unknown
  mcp?: unknown
}

// Utilities

/** Error type for user-correctable config or generation problems. The message is safe for direct display. */
class UserFacingError extends Error {}

function resolveContextPath(ctx: GeneratorContext, filePath: string): string {
  return resolveUserPath(ctx.rootDir, filePath)
}

function readJsonc<T>(ctx: GeneratorContext, filePath: string): T | null {
  const absolutePath = resolveContextPath(ctx, filePath)

  if (!fs.existsSync(absolutePath)) return null
  return parseJsonc<T>(fs.readFileSync(absolutePath, 'utf8'))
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

  return readJsonc<UserConfig>(ctx, ctx.userConfigPath)
}

// Config loading and merging

function loadUserConfig(ctx: GeneratorContext): UserConfig {
  const config = readJsonc<UserConfig>(ctx, ctx.userConfigPath)

  if (!config) {
    return { sources: { instructions: [] } }
  }

  const shapeDiagnostics: Diagnostic[] = []

  validateUserConfigShape(config, shapeDiagnostics)
  if (shapeDiagnostics.length > 0) {
    const summary = shapeDiagnostics.map((d) => d.summary).join('\n')

    throw new UserFacingError(
      `invalid agentplan config in ${ctx.userConfigPath}\n${summary}`,
    )
  }

  return config
}

/** Concatenates and deduplicates exact instruction declarations, preserving order. */
function mergeInstructionSources(
  base: InstructionSource[],
  user: InstructionSource[],
): InstructionSource[] {
  const result: InstructionSource[] = []
  const seen = new Set<string>()

  for (const item of [...base, ...user]) {
    const key = `${item.from}\0${item.targets?.join('\0') ?? ''}`

    if (!seen.has(key)) {
      seen.add(key)
      result.push(item)
    }
  }

  return result
}

/**
 * Merges base and user config. Instruction sources are concatenated and
 * deduplicated. Skill sources are merged per category. The root `targets` gate
 * and the `mcp` server map are merged with user values overriding base values
 * per key, then validated.
 */
function resolveConfig(
  ctx: GeneratorContext,
  userConfig: UserConfig,
  inherited: ConfigLayer,
): ResolvedConfig {
  const user = configLayer(userConfig)

  const targetsResult = resolveRootTargets(
    inherited.targets,
    userConfig.targets,
  )

  if (!targetsResult.ok) {
    throw configResolutionError(
      ctx,
      userConfig,
      targetsResult.source,
      targetsResult.errors,
      'targets',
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

  return {
    instructionSources: mergeInstructionSources(
      inherited.instructions,
      user.instructions,
    ),
    instructionExclusions: [
      ...inherited.instructionExclusions,
      ...user.instructionExclusions,
    ],
    targets: targetsResult.value,
    mcp: mcpResult.value,
  }
}

function loadValidatedInheritedConfig(
  ctx: GeneratorContext,
  extendsValue: unknown,
  diagnostics: Diagnostic[],
): ConfigLayer {
  const inherited = loadInheritedConfig(ctx.rootDir, extendsValue, diagnostics)

  if (hasErrors(diagnostics)) {
    throw new UserFacingError(
      `invalid agentplan extends config\n${diagnostics
        .filter((diagnostic) => diagnostic.severity === 'error')
        .map(
          (diagnostic) =>
            `${diagnostic.source ?? 'extends'}: ${diagnostic.summary}`,
        )
        .join('\n')}`,
    )
  }

  return inherited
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
  detectedTargets: Set<AgentId>,
): PackageCapabilityPlan {
  return {
    harnesses: resolveHarnesses(resolved.targets, detectedTargets),
    detectedTargets,
  }
}

/**
 * Probes which harnesses appear installed on this machine, keyed by agent id.
 * Detection is per-agent, independent of which surfaces an agent owns: a
 * harness with only an instruction bridge must be detectable too. The
 * MCP planner gates each surface by its agent's `targetId`, so this per-agent
 * set drives detection defaults directly. This is the single place generation
 * reads the host filesystem for detection; the registry and the planner stay
 * free of host-fs probing.
 */
function detectInstalledTargets(): Set<AgentId> {
  const detected = new Set<AgentId>()

  for (const agent of AGENTS) {
    if (isAgentInstalled(agent.detection)) {
      detected.add(agent.id)
    }
  }

  return detected
}

// Source resolution (globs)

/**
 * Resolves a source path pattern into concrete file paths. Supports a wildcard
 * segment anywhere in the path, so a directory wildcard (one `*` standing in for
 * each child directory before an `AGENTS.md`) resolves, not just a basename
 * wildcard like `agents.*.md`. Missing non-glob sources produce notices rather
 * than errors so optional files remain visible without implying a configuration
 * problem.
 */
function resolveSourcePattern(
  ctx: GeneratorContext,
  pattern: string,
): Array<{ path: string; matchedBy?: string }> {
  if (!isGlobPattern(pattern)) {
    // Literal path — resolve directly.
    const absolutePath = resolveUserPath(ctx.rootDir, pattern)

    if (!fs.existsSync(absolutePath)) {
      return []
    }

    if (!fs.statSync(absolutePath).isFile()) {
      return []
    }

    return [{ path: pattern }]
  }

  return resolveGlobFiles(ctx.rootDir, pattern).map((match) => ({
    path: match,
    matchedBy: pattern,
  }))
}

type ResolvedInstructionEntry = {
  path: string
  matchedBy?: string
  targets: AgentId[] | null
  layer: string
}

const displayListFormatter = new Intl.ListFormat(undefined, {
  style: 'long',
  type: 'conjunction',
})

/**
 * Resolves all source patterns into an ordered list of concrete file paths.
 * Deduplicates across patterns — if a file matches multiple patterns, the
 * first match wins.
 */
function resolveAllSources(
  ctx: GeneratorContext,
  sources: InstructionSource[],
  diagnostics: Diagnostic[],
): ResolvedInstructionEntry[] {
  const resolvedEntries: ResolvedInstructionEntry[] = []

  for (const source of sources) {
    const resolved = resolveSourcePattern(ctx, source.from)

    if (resolved.length === 0 && !isGlobPattern(source.from)) {
      const absolutePath = resolveUserPath(ctx.rootDir, source.from)
      const detail = source.targets
        ? `Targeted to: ${displayListFormatter.format(source.targets)}`
        : undefined

      if (!fs.existsSync(absolutePath)) {
        diagnostics.push(
          diagNotice('source-file-not-found', 'Source file not found', {
            source: source.from,
            detail,
          }),
        )
        continue
      }

      diagnostics.push(
        diagWarning('source-not-a-file', 'Source path is not a file', {
          source: source.from,
          detail,
        }),
      )
      continue
    }

    resolvedEntries.push(
      ...resolved.map((entry) => ({
        ...entry,
        targets: source.targets,
        layer: source.layer,
      })),
    )
  }

  return resolvedEntries
}

/** Selects the files for one output after checking exclusions. */
function selectInstructionSources(
  entries: ResolvedInstructionEntry[],
  target: AgentId | null,
  isExcluded: ReturnType<typeof resolveInstructionExclusions>,
): ResolvedInstructionEntry[] {
  const seen = new Set<string>()
  const selected: ResolvedInstructionEntry[] = []

  for (const entry of entries) {
    const included =
      entry.targets === null ||
      (target !== null && entry.targets.includes(target))

    if (!included || seen.has(entry.path) || isExcluded(entry.path, target)) {
      continue
    }
    seen.add(entry.path)
    selected.push(entry)
  }

  return selected
}

/** Deduplicates lock rows by concrete path and audience, preserving order. */
function dedupeResolvedDeclarations(
  entries: ResolvedInstructionEntry[],
): ResolvedInstructionEntry[] {
  const seen = new Set<string>()

  return entries.filter((entry) => {
    const key = `${entry.path}\0${entry.targets?.join('\0') ?? ''}`

    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

/**
 * Returns a no-instruction-sources warning when the resolved instruction
 * sources would produce a header-only AGENTS.md, otherwise null. The check
 * mirrors the `hasContent` filter that the content assembler applies, so a
 * workspace whose only matched files are whitespace-only is flagged the same
 * way as one with no matches at all. Lives here so the generate path and the
 * doctor path (via `expectedContent`) share one truth about what "empty"
 * means.
 */
function checkInstructionSourcesProduceContent(
  configuredPatterns: InstructionSource[],
  resolvedSources: Array<{ path: string; matchedBy?: string }>,
  sourceContents: SourceContentMap,
  hadMatchesBeforeExclusions: boolean,
): Diagnostic | null {
  const sourcesWithContent = resolvedSources.filter((source) =>
    sourceHasContent(sourceContents, source.path),
  )

  if (sourcesWithContent.length > 0) return null

  let detail: string

  if (configuredPatterns.length === 0) {
    detail =
      'No instruction patterns are configured. Add files under sources.instructions in agentplan.jsonc, or set "extends" to a base config that does.'
  } else if (resolvedSources.length === 0) {
    detail = hadMatchesBeforeExclusions
      ? 'Instruction exclusions skipped every file matched for AGENTS.md.'
      : `Configured patterns matched no files: ${displayListFormatter.format(
          configuredPatterns.map((source) => source.from),
        )}`
  } else {
    detail = `Configured patterns matched files but every match was empty or whitespace-only: ${displayListFormatter.format(
      resolvedSources.map((source) => source.path),
    )}`
  }

  return diagWarning(
    'no-instruction-sources',
    'AGENTS.md will be empty; agents in this repo will have no instructions',
    {
      detail,
      fix: {
        kind: 'edit',
        path: 'agentplan.jsonc',
        instruction:
          'add entries under sources.instructions, or set "extends" to a base config that does',
      },
    },
  )
}

// Content assembly

/**
 * Normalized, trailing-trimmed content of each resolved source, keyed by its
 * relative path, read exactly once per run. `null` means the file was missing or
 * unreadable. Each source is first normalized (a leading BOM stripped, CRLF/CR
 * rewritten to LF) so a BOM cannot inject mid-file and teammates with different
 * git `autocrlf` settings hash identical bytes; trailing whitespace is then
 * trimmed so fragments do not produce double blank lines. `sourceHasContent`
 * reads the same value the assembler emits, so the empty check and the assembled
 * bytes can never disagree.
 */
type SourceContentMap = Map<string, string | null>

/**
 * Reads every resolved source once into a trailing-trimmed content map. A
 * trimmed-empty result is indistinguishable from a whitespace-only file, which
 * is exactly the old `hasContent` test (`/[^\s]/`): a string has a non-whitespace
 * character iff its trailing trim is non-empty. The map is the single source
 * read for both the empty-content check and assembly.
 */
function loadSourceContents(
  ctx: GeneratorContext,
  resolvedSources: Array<{ path: string; matchedBy?: string }>,
): SourceContentMap {
  const contents: SourceContentMap = new Map()

  for (const source of resolvedSources) {
    if (contents.has(source.path)) continue
    const absolutePath = resolveUserPath(ctx.rootDir, source.path)

    try {
      contents.set(
        source.path,
        normalizeSourceContent(fs.readFileSync(absolutePath, 'utf8')).trimEnd(),
      )
    } catch {
      contents.set(source.path, null)
    }
  }

  return contents
}

/** Returns true if the source file has any non-whitespace content. */
function sourceHasContent(
  contents: SourceContentMap,
  sourcePath: string,
): boolean {
  const content = contents.get(sourcePath)

  return content !== null && content !== undefined && content !== ''
}

/**
 * Assembles the final AGENTS.md content from resolved sources. Injects
 * the generated header and source comment markers.
 */
function assembleContent(
  resolvedSources: Array<{ path: string; matchedBy?: string }>,
  sourceContents: SourceContentMap,
): string {
  const parts: string[] = []

  parts.push(GENERATED_HEADER)

  for (const source of resolvedSources) {
    // Skip sources that have no real content (e.g. empty AGENTS.user.md).
    if (!sourceHasContent(sourceContents, source.path)) continue

    parts.push('')
    parts.push(`<!-- Source: ${source.path} -->`)
    parts.push(sourceContents.get(source.path) ?? '')
  }

  return `${parts.join('\n')}\n`
}

// Lock

/**
 * Assembles the unified instruction lock from resolved sources and harness
 * state. The unified `artifacts[]` ledger carries every surface's ownership: any
 * carried-forward MCP records lead (a deferred owned-entry migration whose file
 * did not parse this run), then the harness entries (instruction bridges, skills bridge
 * symlinks). Apply appends the owned-entry MCP, skills, and custom-agent entries
 * after these.
 */
function buildLock(
  resolvedSources: Array<{
    path: string
    matchedBy?: string
    targets: AgentId[] | null
    origin: 'base' | 'user'
  }>,
  harnesses: Record<string, HarnessResolution>,
  harnessLedger: OwnedArtifact[],
  mcpCarryForwardLedger: OwnedArtifact[],
): Lock {
  return {
    schemaVersion: 1,
    instructions: {
      sources: resolvedSources.map((source) => {
        const entry: ResolvedInstructionSource = {
          path: source.path,
          origin: source.origin,
        }

        if (source.matchedBy) {
          entry.matchedBy = source.matchedBy
        }
        if (source.targets) {
          entry.targets = source.targets
        }

        return entry
      }),
    },
    harnesses: Object.fromEntries(
      Object.entries(harnesses).map(([name, resolution]) => [
        name,
        { active: resolution.active, reason: resolution.reason },
      ]),
    ),
    artifacts: [...mcpCarryForwardLedger, ...harnessLedger],
  }
}

/**
 * Reads and parses the lock document once. The readers below
 * (`readPreviousOwnedArtifacts` and `readUnifiedMcpOwnership`) extract their
 * sections from this single parse instead of each reopening and reparsing the
 * file. Returns null when the lock is missing or unparseable; callers degrade to
 * their empty result exactly as a per-reader read failure did before.
 */
function readLockDocument(ctx: GeneratorContext): unknown {
  const lockPath = siblingGeneratedPath(ctx.userConfigPath, 'lock.json')

  if (!fs.existsSync(lockPath)) return null
  try {
    return JSON.parse(fs.readFileSync(lockPath, 'utf8')) as unknown
  } catch {
    return null
  }
}

/**
 * Gates the lock by schemaVersion before its ownership is trusted. doctor warns
 * on a foreign schemaVersion and treats the lock as stale; generate must do the
 * same on the write path, or it would read ownership out of a lock a different
 * version wrote and either mis-claim files it does not own or fail to reclaim
 * files it does. A null lock, or one whose schemaVersion is not the version this
 * build writes (1), is treated as no prior ownership: every owned-artifact and
 * MCP-target reader then degrades to empty, so this run re-establishes ownership
 * from scratch. The mismatch is surfaced as a warning, mirroring doctor.
 */
function lockForOwnership(lock: unknown, diagnostics: Diagnostic[]): unknown {
  if (lock === null) return null
  if (isRecord(lock) && lock.schemaVersion === 1) return lock

  diagnostics.push(
    diagWarning(
      'lock-schema-version',
      'agentplan.lock.json has an unrecognized schemaVersion (this version writes 1); re-establishing ownership from scratch',
    ),
  )

  return null
}

/**
 * Reads the previous harness-surface ownership records from the lock's
 * unified artifacts section. Same trust rules as the MCP reader: entries are
 * structural, paths must stay inside the root, and a record missing its proof
 * field is reporting residue with no authority.
 */
function readPreviousOwnedArtifacts(lock: unknown): OwnedArtifact[] {
  if (!isRecord(lock) || !Array.isArray(lock.artifacts)) return []

  const entries: OwnedArtifact[] = []

  for (const entry of lock.artifacts) {
    if (!isRecord(entry)) continue
    if (typeof entry.id !== 'string') continue
    if (typeof entry.path !== 'string') continue
    if (!isContainedRelativePath(entry.path)) continue
    if (entry.kind === 'file' && typeof entry.contentHash === 'string') {
      entries.push({
        id: entry.id,
        path: entry.path,
        kind: 'file',
        contentHash: entry.contentHash,
      })
      continue
    }

    if (entry.kind === 'symlink' && typeof entry.linkTarget === 'string') {
      entries.push({
        id: entry.id,
        path: entry.path,
        kind: 'symlink',
        linkTarget: entry.linkTarget,
      })
    }
  }

  return entries
}

/**
 * Runs each MCP surface's per-target runtime diagnostics (`collectDiagnostics`)
 * against the servers that surface actually materializes. Every MCP surface is
 * owned-entry now (design-04), so the emitting-server set is derived from the
 * same inputs the owned-entry planner materializes from — the surface's gate
 * plus its registry mapper — never from the whole-file plan (which is
 * permanently empty and previously left these collectors unreachable: Claude
 * Code's pending-approval notice and opencode's remote-OAuth warning went dark).
 *
 * A server is "emitting" for a surface when it is enabled AND the surface's
 * owned-entry mapper produces a value for it. This matches the old whole-file
 * `emit && enabled` server-plan filter: opencode's disabled `{ enabled: false }`
 * stubs are emitted but were never fed to diagnostics. A gated-off surface
 * collects nothing; a surface with zero emitting servers gets an empty input,
 * which every collector treats as a no-op — the owned-entry analogue of the old
 * "only materializing targets get runtime diagnostics" rule.
 */
function collectAgentMcpDiagnostics(
  mcp: McpConfig,
  targets: Record<string, TargetPreference>,
  detectedTargets: Set<AgentId>,
): Diagnostic[] {
  const diagnostics: Diagnostic[] = []

  for (const { agent, surface } of mcpSurfaces()) {
    if (!surface.collectDiagnostics) continue

    const gate = resolveAgentGate(
      agent.id,
      targets,
      detectedTargets.has(agent.id),
    )
    if (gate.value !== 'enabled') continue

    const servers = Object.entries(mcp.servers)
      .filter(
        ([name, server]) =>
          server.enabled && surface.mapServer(server, name) !== undefined,
      )
      .map(([name, server]) => ({ name, server }))

    diagnostics.push(...surface.collectDiagnostics({ servers }))
  }

  return diagnostics
}

// Schema

/** Generates the agentplan.schema.json contract including target and skill preference validation. */
function buildUserSchema(): Record<string, unknown> {
  const instructionTargets = {
    type: 'array',
    minItems: 1,
    uniqueItems: true,
    items: {
      enum: AGENTS.filter(
        (agent) => agentBridgeInstructionPaths(agent).length > 0,
      ).map((agent) => agent.id),
    },
  }

  return {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    title: 'Agentplan Configuration',
    type: 'object',
    additionalProperties: false,
    properties: {
      $schema: { type: 'string' },
      extends: {
        type: ['string', 'array'],
        items: { type: 'string' },
        description:
          'Path to a base config to extend, or an array of base config paths merged in order. Sources, skills, targets, and mcp servers from the base(s) are merged with this config. Omit to use this config as the full truth.',
      },
      sources: {
        type: 'object',
        description:
          'External content pulled from disk: instructions, skills, custom agents, whole harness-native files, and co-authored settings keys.',
        additionalProperties: false,
        properties: {
          instructions: {
            type: 'array',
            description:
              'Ordered Markdown sources and file exclusions. Omit targets on an exclusion to apply it to every output.',
            items: {
              oneOf: [
                { type: 'string' },
                {
                  type: 'object',
                  additionalProperties: false,
                  required: ['from', 'targets'],
                  properties: {
                    from: { type: 'string', minLength: 1 },
                    targets: instructionTargets,
                  },
                },
                {
                  type: 'object',
                  additionalProperties: false,
                  required: ['exclude'],
                  properties: {
                    exclude: { type: 'string', minLength: 1 },
                    targets: instructionTargets,
                  },
                },
              ],
            },
          },
          skills: {
            type: 'object',
            description: 'Directories to discover skill packages from.',
            additionalProperties: false,
            properties: {
              global: {
                type: 'array',
                description:
                  'Workspace-wide skill source roots. Skills discovered here are exposed by their source name.',
                items: { type: 'string' },
              },
              scoped: {
                type: 'array',
                description:
                  'Repo-scoped skill source roots. Supports glob patterns. Skills discovered here are prefixed with the repo namespace.',
                items: { type: 'string' },
              },
            },
          },
          customAgents: {
            type: 'array',
            description:
              'Custom-agent (subagent) source roots. Each directory holds markdown+frontmatter agent files. Global-only: scanned with no repo-scoped namespacing. Supports glob patterns for multi-repo workspaces.',
            items: { type: 'string' },
          },
          files: buildNativeFilesSchema(),
          settings: buildSettingsSchema(),
        },
      },
      skills: {
        type: 'object',
        description:
          'Skill enablement overrides. Keys are selector patterns, values are "enabled" or "disabled".',
        propertyNames: {
          pattern: skillPreferenceKeyPatternSource,
        },
        additionalProperties: {
          oneOf: [
            { enum: [...skillPreferenceValues] },
            {
              type: 'string',
              pattern: '^file:',
              description: 'Pin to a specific source path.',
            },
          ],
        },
      },
      targets: {
        type: 'object',
        description:
          'Per-agent gate. One entry gates an agent across every surface it owns (instruction bridge, skills bridge, MCP artifact). Values are "enabled" or "disabled". Omit an agent to follow host detection.',
        additionalProperties: false,
        properties: Object.fromEntries(
          AGENT_IDS.map((agentId) => [
            agentId,
            { enum: ['enabled', 'disabled'] },
          ]),
        ),
      },
      mcp: buildMcpSchema(),
    },
  }
}

/**
 * JSON Schema for the `sources.files` array (design-05; the internal concept name
 * stays `native-file`). Each entry is either a materializing `{ from, to }` pair
 * or a `{ to, drop: true }` tombstone that suppresses an inherited destination.
 * The two shapes are modeled as a `oneOf` so editor autocomplete offers the right
 * fields for each; the entry shape (from-xor-drop) is re-validated at resolve
 * time by `resolveNativeFiles`, not here, so the schema stays a convenience
 * surface, not the source of truth.
 */
function buildNativeFilesSchema(): Record<string, unknown> {
  return {
    type: 'array',
    description:
      'Harness-native whole files to materialize verbatim, declared as source → destination pairs (the cp/rsync direction). `from` is a file, a glob, or a folder (trailing `/`); `to` is a file or a folder (trailing `/`). Targets are restricted to known harness directories. Under `extends`, a downstream entry repoints an inherited `to` (same `to`, own `from`) or drops it (`{ to, drop: true }`).',
    items: {
      oneOf: [
        {
          type: 'object',
          additionalProperties: false,
          required: ['from', 'to'],
          properties: {
            from: {
              type: 'string',
              description:
                'Source path, resolved against the config root: a literal file, a glob (any `*`), or a folder (trailing `/`, copied recursively). Content is copied verbatim.',
            },
            to: {
              type: 'string',
              description:
                'Root-relative destination. Trailing `/` = a directory target; otherwise a file target. Must land inside a known harness directory.',
            },
          },
        },
        {
          type: 'object',
          additionalProperties: false,
          required: ['to', 'drop'],
          properties: {
            to: {
              type: 'string',
              description:
                'The exact declared destination of an inherited entry to suppress.',
            },
            drop: {
              const: true,
              description:
                'Suppress the inherited entry whose declared `to` exactly matches this one.',
            },
          },
        },
      ],
    },
  }
}

/**
 * JSON Schema for the `sources.settings` array (design-06). Each entry is either
 * a materializing `{ from, to }` (write keys of the source fragment into the
 * co-authored target `to`) or a `{ to, drop: [...] }` per-key tombstone (stop
 * inheriting those keys of `to`). The two shapes are a `oneOf` so editor
 * autocomplete offers the right fields for each. On a materializing entry `keys`
 * is OPTIONAL: omitted, it owns every top-level key in the fragment; an array
 * narrows to a subset. `keys` and `drop` never coexist: `keys` narrows OWNING
 * (only alongside `from`), `drop` lists the inherited keys a tombstone suppresses.
 * This is a convenience surface only: reserved-key rejection and the non-scalar
 * stance are re-validated by the settings resolver, not here.
 */
function buildSettingsSchema(): Record<string, unknown> {
  const keysList = {
    type: 'array',
    items: { type: 'string' },
    description:
      'The top-level keys of the source to own in the target, at `(to, key)` granularity.',
  }

  return {
    type: 'array',
    description:
      'Co-authored settings keys to own inside a harness’s own config file, sourced from a fragment. Each entry writes keys of `from` into the user-owned `to`, owning only those keys (per-key hash, drift-preserve, removal). `keys` is optional: omitted, the entry owns every top-level key in the fragment; an array narrows to a subset. Under `extends`, a downstream entry overrides an inherited `(to, key)` (own it again) or drops it (`{ to, drop: [...] }`).',
    items: {
      oneOf: [
        {
          type: 'object',
          additionalProperties: false,
          required: ['from', 'to'],
          properties: {
            from: {
              type: 'string',
              description:
                'Source fragment path, resolved against the config root. Holds the keys to own; content is read at generate.',
            },
            to: {
              type: 'string',
              description:
                'Root-relative destination config file (e.g. `.claude/settings.json`, `.codex/config.toml`). Its harness, format, reserved keys, and gate come from the registry.',
            },
            keys: {
              ...keysList,
              description:
                'Optional. The top-level keys of the source to own in the target. Omit to own every top-level key present in the fragment; list an array to own exactly that subset.',
            },
          },
        },
        {
          type: 'object',
          additionalProperties: false,
          required: ['to', 'drop'],
          properties: {
            to: {
              type: 'string',
              description:
                'The exact declared destination of the inherited entry whose keys to suppress.',
            },
            drop: {
              type: 'array',
              items: { type: 'string' },
              minItems: 1,
              description:
                'The inherited top-level keys of `to` to stop inheriting, keeping the sibling keys.',
            },
          },
        },
      ],
    },
  }
}

function buildMcpSchema(): Record<string, unknown> {
  return {
    type: 'object',
    description:
      'Bare MCP server map. Every key is a server name, every value a server definition. User entries override base entries by name. The server type is inferred from command (local) or url (remote); an explicit type is rejected.',
    propertyNames: {
      pattern: '^[A-Za-z0-9][A-Za-z0-9._-]*$',
    },
    additionalProperties: {
      oneOf: [
        buildDisabledMcpServerSchema(),
        buildLocalMcpServerSchema(),
        buildRemoteMcpServerSchema(),
      ],
    },
  }
}

function buildBaseMcpServerSchema(): Record<string, unknown> {
  return {
    type: 'object',
    properties: buildBaseMcpServerProperties(),
  }
}

function buildBaseMcpServerProperties(): Record<string, unknown> {
  return {
    enabled: { type: 'boolean', default: true },
    timeoutMs: { type: 'number', exclusiveMinimum: 0 },
  }
}

function buildDisabledMcpServerSchema(): Record<string, unknown> {
  return {
    ...buildBaseMcpServerSchema(),
    additionalProperties: false,
    properties: {
      enabled: { const: false },
      timeoutMs: { type: 'number', exclusiveMinimum: 0 },
    },
    required: ['enabled'],
  }
}

function buildLocalMcpServerSchema(): Record<string, unknown> {
  return {
    ...buildBaseMcpServerSchema(),
    additionalProperties: false,
    properties: {
      ...buildBaseMcpServerProperties(),
      command: { type: 'string', minLength: 1 },
      args: { type: 'array', items: { type: 'string' }, default: [] },
      env: { type: 'object', additionalProperties: { type: 'string' } },
      cwd: { type: 'string', minLength: 1 },
    },
    required: ['command'],
  }
}

function buildRemoteMcpServerSchema(): Record<string, unknown> {
  return {
    ...buildBaseMcpServerSchema(),
    additionalProperties: false,
    properties: {
      ...buildBaseMcpServerProperties(),
      url: { type: 'string', format: 'uri' },
      headers: { type: 'object', additionalProperties: { type: 'string' } },
      oauth: { oneOf: [{ type: 'boolean' }, { type: 'object' }] },
    },
    required: ['url'],
  }
}

// Default user config template

function defaultUserConfigTemplate(): string {
  return [
    '{',
    '  "$schema": "./agentplan.schema.json",',
    '  "sources": {',
    '    "instructions": [],',
    '    "skills": {',
    '      "global": [],',
    '      "scoped": []',
    '    }',
    '  },',
    '  "skills": {},',
    '  "targets": {}',
    '}',
    '',
  ].join('\n')
}

// Classify source origin

/**
 * Determines whether each resolved source came from the base config or the
 * user config. Sources from base patterns are marked 'base', user patterns
 * are marked 'user'.
 */
function classifySources(
  resolvedSources: ResolvedInstructionEntry[],
): Array<ResolvedInstructionEntry & { origin: 'base' | 'user' }> {
  return resolvedSources.map((source) => ({
    ...source,
    origin: source.layer === 'self' ? 'user' : 'base',
  }))
}

// Main

/**
 * Resolves instruction sources and returns structured artifacts for the CLI to
 * write and materialize.
 */
function generate(options: GeneratorOptions): GenerateResult {
  // Tripwire: fail loudly before any materialization if a harness surface ever
  // declares a write target that escapes the repo root. All targets are
  // repo-relative today; this makes a future unsafe path a named error instead
  // of a silent cross-repo clobber.
  assertRegistryWritePathsContained()

  const ctx: GeneratorContext = {
    rootDir: path.dirname(path.resolve(options.configPath)),
    userConfigPath: path.resolve(options.configPath),
  }

  const diagnostics: Diagnostic[] = []
  const defaultConfigContent = defaultUserConfigTemplate()
  // When generateWorkspace already read + validated the file, reuse that single
  // snapshot; otherwise read it here so direct callers stay self-sufficient.
  const existingConfig = resolveExistingUserConfig(
    ctx,
    options.userConfigSnapshot,
  )

  const configCreated = !existingConfig
  const userConfig =
    existingConfig ?? parseJsonc<UserConfig>(defaultConfigContent)

  // A threaded snapshot is already validated by the caller; only the file read
  // done here needs validating, so the check lives in resolveExistingUserConfig.
  if (existingConfig !== null && options.userConfigSnapshot === undefined) {
    const shapeDiagnostics: Diagnostic[] = []

    validateUserConfigShape(existingConfig, shapeDiagnostics)
    if (shapeDiagnostics.length > 0) {
      const summary = shapeDiagnostics.map((d) => d.summary).join('\n')

      throw new UserFacingError(
        `invalid agentplan config in ${ctx.userConfigPath}\n${summary}`,
      )
    }
  }

  const inherited = loadValidatedInheritedConfig(
    ctx,
    userConfig.extends,
    diagnostics,
  )

  const resolved = resolveConfig(ctx, userConfig, inherited)
  const allResolvedSources = resolveAllSources(
    ctx,
    resolved.instructionSources,
    diagnostics,
  )
  const isExcluded = resolveInstructionExclusions(
    ctx.rootDir,
    resolved.instructionExclusions,
  )
  const resolvedSources = selectInstructionSources(
    allResolvedSources,
    null,
    isExcluded,
  )
  const sourcesByAgent = AGENT_IDS.map(
    (agentId) =>
      [
        agentId,
        selectInstructionSources(allResolvedSources, agentId, isExcluded),
      ] as const,
  )

  // One read per source feeds both the empty-content check and assembly.
  const sourceContents = loadSourceContents(ctx, allResolvedSources)
  const emptyInstructionsDiagnostic = checkInstructionSourcesProduceContent(
    resolved.instructionSources.filter((source) => source.targets === null),
    resolvedSources,
    sourceContents,
    allResolvedSources.some((source) => source.targets === null),
  )

  if (emptyInstructionsDiagnostic) {
    diagnostics.push(emptyInstructionsDiagnostic)
  }

  const contributingEntries = new Set<ResolvedInstructionEntry>(resolvedSources)

  for (const [, sources] of sourcesByAgent) {
    for (const entry of sources) {
      contributingEntries.add(entry)
    }
  }

  const classifiedSources = classifySources(
    dedupeResolvedDeclarations(
      allResolvedSources.filter((entry) => contributingEntries.has(entry)),
    ),
  )

  const detectedTargets = options.detectedTargets ?? detectInstalledTargets()
  const packagePlan = buildPackageCapabilityPlan(resolved, detectedTargets)
  const { harnesses } = packagePlan

  // One read of the lock document feeds both the MCP ownership reader and the
  // harness-artifact reader below. A lock with a foreign schemaVersion is gated
  // to null here, so both readers degrade to empty and ownership is rebuilt from
  // scratch rather than trusted out of a mismatched-schema lock.
  const rawPreviousLock = lockForOwnership(readLockDocument(ctx), diagnostics)

  // Pre-plan migration (design-04): a lock upgrading from whole-file ownership of
  // opencode.json / .gemini/settings.json / .codex/config.toml is converted here,
  // BEFORE any planner runs, into per-entry `mcp-entries:<id>` records. Every
  // reader below (the orphan reader AND the owned-entry planners) then sees the
  // migrated lock, so a migrated surface's previousHashes carry its adopted
  // servers and removal derivation splices out the ones the config dropped. The
  // migrated whole-file records are gone from this lock, so nothing carries them
  // forward into the rebuilt lock.
  const migration = migrateOwnedEntryLock(
    rawPreviousLock,
    resolved.mcp,
    ctx.rootDir,
  )
  const previousLock = migration.lock
  diagnostics.push(...migration.diagnostics)

  // Retired whole-file MCP claims: no MCP surface owns a whole file any longer
  // (design-04), so every whole-file `mcp:<id>` record still in the lock (minus
  // the owned-entry surfaces the migration handles) is a retired surface whose
  // old file must be cleaned up. The planner splits them by PATH: a claim over
  // an owned-entry surface path (a malformed or renamed id the migration cannot
  // recognize, e.g. `mcp:opencode-old` at `opencode.json`) is NEVER removable —
  // the file is user-owned by declaration — so it is preserved on disk, warned
  // about, and its stale claim dropped from the rebuilt lock. Everything else is
  // scheduled as a lock-owned removal below.
  const mcpOrphanPlan = planMcpOrphanRemovals(
    readUnifiedMcpOwnership(previousLock),
  )
  const orphanedMcpArtifacts = mcpOrphanPlan.removable

  for (const claim of mcpOrphanPlan.preserved) {
    diagnostics.push(
      diagWarning(
        'mcp-owned-entry-stale-claim',
        `Ignoring stale whole-file lock claim over ${claim.artifactPath}`,
        {
          source: claim.artifactPath,
          detail:
            `The lock carried a whole-file record (id "mcp:${claim.targetId}") for a file agentplan owns per entry. ` +
            'The file is preserved untouched and the stale claim is dropped from the lock.',
        },
      ),
    )
  }

  diagnostics.push(
    ...collectAgentMcpDiagnostics(
      resolved.mcp,
      resolved.targets,
      packagePlan.detectedTargets,
    ),
  )

  // Owned-entry MCP surfaces (every MCP surface, design-04): one grouped
  // per-entry operation per surface. Reads the migrated, schema-gated lock, so a
  // migrated surface's previousHashes carry its adopted servers and a
  // foreign-version lock re-establishes ownership from scratch here too.
  const ownedEntryMcpPlan = buildOwnedEntryMcpPlan({
    mcp: resolved.mcp,
    targets: resolved.targets,
    detectedTargets: packagePlan.detectedTargets,
    lock: previousLock,
  })

  const agentsContent = assembleContent(resolvedSources, sourceContents)
  const instructionContentByAgent = Object.fromEntries(
    sourcesByAgent.map(([agentId, sources]) => [
      agentId,
      assembleContent(sources, sourceContents),
    ]),
  ) as Record<AgentId, string>
  const previousOwnedArtifacts = readPreviousOwnedArtifacts(previousLock)
  const harnessPlan = planHarnessArtifacts({
    rootDir: ctx.rootDir,
    instructionContentByAgent,
    harnesses,
    previousArtifacts: previousOwnedArtifacts,
  })

  diagnostics.push(...harnessPlan.diagnostics)

  // Each surface contributes its apply-time operations in fixed write order.
  const surfacePlans: SurfacePlan[] = [
    {
      surfaceId: 'mcp',
      // The only whole-file MCP work left is cleaning up retired surfaces'
      // orphaned files; all live materialization is per-entry (design-04). The
      // planner already excluded owned-entry surface paths by construction, so
      // no removal here can ever target a user-owned per-entry file.
      operations: mcpOrphanPlan.operations,
      ledger: [],
      diagnostics: [],
      // Every adapter-owned MCP operation rides the mcp surface slot.
      // apply executes them through the owned-entry executor and builds their
      // outcome-aware ledger records after execution. The within-surface
      // disjointness guard enforces that no path appears both here and as an
      // orphan removal.
      ownedEntryOperations: ownedEntryMcpPlan.operations,
    },
    {
      surfaceId: 'harness',
      operations: harnessPlan.operations,
      ledger: harnessPlan.ledger,
      diagnostics: [],
    },
  ]

  // The lock keeps only any Case C carry-forward records (an owned-entry surface
  // whose file did not parse this run, so its whole-file claim is preserved until
  // a later run can migrate it). Owned-entry surfaces contribute their per-entry
  // records after execution in apply, built from outcomes; migrated whole-file
  // records were already dropped by the pre-plan migration, so only deferred ones
  // carry forward here.
  const lock = buildLock(
    classifiedSources,
    harnesses,
    harnessPlan.ledger,
    migration.carryForward,
  )

  const schema = buildUserSchema()
  const disabledTargets = new Set(
    Object.entries(resolved.targets)
      .filter(([, preference]) => preference === 'disabled')
      .map(([id]) => id),
  )

  // The shared gate, resolved per agent id: explicit-enabled wins over
  // detection, explicit-disabled loses, otherwise detection decides. The
  // custom-agents surface gates on this exact set so detection and explicit
  // gates agree across every surface (fix #1).
  const enabledTargets = new Set<AgentId>(
    AGENT_IDS.filter(
      (agentId) =>
        resolveAgentGate(
          agentId,
          resolved.targets,
          packagePlan.detectedTargets.has(agentId),
        ).value === 'enabled',
    ),
  )

  if (options.dryRun) {
    return {
      dryRun: true,
      diagnostics,
      agentsContent: null,
      lock: null,
      schema: null,
      harnesses,
      surfacePlans,
      mcp: resolved.mcp,
      orphanedMcpArtifacts,
      configCreated,
      defaultConfigContent: configCreated ? defaultConfigContent : null,
      detectedTargets: packagePlan.detectedTargets,
      disabledTargets,
      enabledTargets,
    }
  }

  return {
    dryRun: false,
    diagnostics,
    agentsContent,
    lock,
    schema,
    harnesses,
    surfacePlans,
    mcp: resolved.mcp,
    orphanedMcpArtifacts,
    configCreated,
    defaultConfigContent: configCreated ? defaultConfigContent : null,
    detectedTargets: packagePlan.detectedTargets,
    disabledTargets,
    enabledTargets,
  }
}

/**
 * Returns the expected canonical and per-agent instruction content for a given
 * config path without writing files. Doctor uses it to detect canonical and
 * bridge drift.
 */
function expectedInstructionContents(configPath: string): {
  canonical: string
  byAgent: Record<AgentId, string>
  diagnostics: Diagnostic[]
} {
  const ctx: GeneratorContext = {
    rootDir: path.dirname(path.resolve(configPath)),
    userConfigPath: path.resolve(configPath),
  }

  const diagnostics: Diagnostic[] = []
  const userConfig = loadUserConfig(ctx)
  const inherited = loadValidatedInheritedConfig(
    ctx,
    userConfig.extends,
    diagnostics,
  )

  const resolved = resolveConfig(ctx, userConfig, inherited)
  const allResolvedSources = resolveAllSources(
    ctx,
    resolved.instructionSources,
    diagnostics,
  )
  const isExcluded = resolveInstructionExclusions(
    ctx.rootDir,
    resolved.instructionExclusions,
  )
  const resolvedSources = selectInstructionSources(
    allResolvedSources,
    null,
    isExcluded,
  )

  const sourceContents = loadSourceContents(ctx, allResolvedSources)
  const emptyInstructionsDiagnostic = checkInstructionSourcesProduceContent(
    resolved.instructionSources.filter((source) => source.targets === null),
    resolvedSources,
    sourceContents,
    allResolvedSources.some((source) => source.targets === null),
  )

  if (emptyInstructionsDiagnostic) {
    diagnostics.push(emptyInstructionsDiagnostic)
  }

  return {
    canonical: assembleContent(resolvedSources, sourceContents),
    byAgent: Object.fromEntries(
      AGENT_IDS.map((agentId) => [
        agentId,
        assembleContent(
          selectInstructionSources(allResolvedSources, agentId, isExcluded),
          sourceContents,
        ),
      ]),
    ) as Record<AgentId, string>,
    diagnostics,
  }
}

/** Returns the expected canonical AGENTS.md content for clean and verification. */
function expectedContent(configPath: string): {
  content: string
  diagnostics: Diagnostic[]
} {
  const expected = expectedInstructionContents(configPath)

  return { content: expected.canonical, diagnostics: expected.diagnostics }
}

function planMcpCapabilities(options: GeneratorOptions): McpCapabilityPlan {
  const result = generate({ ...options, dryRun: true })

  return {
    configPath: path.resolve(options.configPath),
    mcp: result.mcp,
    orphanedMcpArtifacts: result.orphanedMcpArtifacts,
    // The owned-entry surfaces' list-facing projection, derived from the same
    // resolved gate (enabledTargets) and canonical servers the dry run used.
    ownedEntryTargets: projectOwnedEntryMcpTargets(
      result.mcp,
      result.enabledTargets,
    ),
    diagnostics: result.diagnostics,
  }
}

export {
  UserFacingError,
  detectInstalledTargets,
  expectedContent,
  expectedInstructionContents,
  generate,
  planMcpCapabilities,
  type GenerateResult,
  type McpCapabilityPlan,
  type UserConfig,
  type UserConfigSnapshot,
}
