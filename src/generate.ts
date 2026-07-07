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
  assertRegistryWritePathsContained,
  mcpSurfaces,
} from './agents/index.ts'
import type { AgentId } from './agents/index.ts'
import { loadInheritedConfig } from './declared-config.ts'
import type { ConfigLayer } from './declared-config.ts'
import { warning as diagWarning } from './diagnostics.ts'
import type { Diagnostic } from './diagnostics.ts'
import { resolveMcpConfig } from './mcp/config.ts'
import { resolveAgentGate } from './gate.ts'
import type { TargetPreference } from './gate.ts'
import { resolveRootTargets } from './gate-config.ts'
import { planToArtifactOperations } from './mcp/materialize.ts'
import type { McpArtifact } from './mcp/materialize.ts'
import {
  buildOwnedEntryMcpPlan,
  projectOwnedEntryMcpTargets,
} from './mcp/owned-entry-planner.ts'
import type { OwnedEntryTargetProjection } from './mcp/owned-entry-planner.ts'
import { migrateOwnedEntryLock } from './mcp/owned-entry-migration.ts'
import {
  OWNED_ENTRY_MCP_SURFACE_BY_ID,
  OWNED_ENTRY_MCP_SURFACE_IDS,
} from './mcp/owned-entry-surfaces.ts'
import {
  MCP_TARGETS,
  buildMcpMaterializationPlan,
  mcpLedgerId,
  readUnifiedMcpOwnership,
  splitMcpOwnership,
} from './mcp/targets.ts'
import { planCodexOwnedEntrySurface } from './agents/codex/owned-entry.ts'
import { collectCodexBlockedKeyDiagnostics } from './agents/codex/checks.ts'
import { buildCodexMcpArtifact } from './agents/codex/index.ts'
import type {
  McpExistingArtifact,
  McpMaterializationPlan,
  McpPlannedArtifact,
} from './mcp/targets.ts'
import { isContainedRelativePath } from './artifacts/ledger.ts'
import type { ArtifactLedgerRecord, OwnedArtifact } from './artifacts/ledger.ts'
import type { SurfacePlan } from './artifacts/surface-plan.ts'
import type { McpConfig } from './mcp/validator.ts'
import { resolveUserPath, siblingGeneratedPath } from './paths.ts'
import {
  isGlobPattern,
  patternMatchesPath,
  resolveGlobFiles,
} from './source-glob.ts'
import type { Lock, ResolvedInstructionSource } from './lock.ts'
import {
  hashText,
  isRecord,
  normalizeSourceContent,
  parseJsonc,
} from './validation.ts'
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
  instructionSources: string[]
  /** The unified root gate, keyed by AgentId, validated and merged. */
  targets: Record<string, TargetPreference>
  mcp: McpConfig
}

type PackageCapabilityPlan = {
  harnesses: Record<string, HarnessResolution>
  mcpArtifacts: McpArtifact[]
  /** Targets whose harness was detected as installed on this machine. */
  detectedTargets: Set<AgentId>
  /** Detection-defaulted surfaces (by surface id) whose builder rejected a declared server shape. */
  degradedTargets: Set<string>
  /** Diagnostics raised while degrading detection-defaulted targets. */
  mcpDiagnostics: Diagnostic[]
}

/** Outcome of building MCP artifacts: produced artifacts plus any degraded surfaces. */
type McpArtifactBuildResult = {
  artifacts: McpArtifact[]
  /** Detection-defaulted surfaces (by surface id) that degraded to a skip because the builder threw. */
  degradedTargets: Set<string>
  diagnostics: Diagnostic[]
}

type McpCapabilityPlan = {
  configPath: string
  mcp: McpConfig
  mcpPlan: McpMaterializationPlan
  /**
   * Owned-entry surface projections (opencode, Gemini). These surfaces are not
   * in `mcpPlan.targets` (they left the whole-file lifecycle), so list and
   * report views read their desired/materialized state from here.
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
  /** Desired MCP target artifact state, before any target-specific writes. */
  mcpPlan: McpMaterializationPlan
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
  /**
   * Whether this run should maintain the managed `.gitignore` block. Mirrors the
   * config's `gitignore` flag, defaulting true. Apply reconciles the block from
   * the owned ledger when true and strips any existing block when false, so the
   * decision is made once here from the single config snapshot and the writer
   * never re-reads the config.
   */
  manageGitignore: boolean
}

/** Sources section shape — shared between base and user configs. */
type SourcesConfig = {
  instructions?: string[]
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
  /**
   * Whether generate maintains the managed `.gitignore` block. Defaults to true:
   * the block keeps the ignore set in sync with what agentplan writes into
   * normally-tracked trees. Explicit `false` turns it off AND strips any block a
   * prior run left, so toggling it off cleans up after itself.
   */
  gitignore?: boolean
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

/** Concatenates and deduplicates two string arrays, preserving order. */
function mergeStringArrays(base: string[], user: string[]): string[] {
  const result: string[] = []
  const seen = new Set<string>()

  for (const item of [...base, ...user]) {
    if (!seen.has(item)) {
      seen.add(item)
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
  const userInstructions = userConfig.sources?.instructions || []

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
    instructionSources: mergeStringArrays(
      inherited.instructions,
      userInstructions,
    ),
    targets: targetsResult.value,
    mcp: mcpResult.value,
  }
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
  const build = buildMcpArtifacts(resolved.mcp, resolved.targets, {
    detectedTargets,
  })

  return {
    harnesses: resolveHarnesses(resolved.targets, detectedTargets),
    mcpArtifacts: build.artifacts,
    detectedTargets,
    degradedTargets: build.degradedTargets,
    mcpDiagnostics: build.diagnostics,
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
 * wildcard like `agents.*.md`. Missing non-glob sources produce warnings rather
 * than errors to allow optional files like AGENTS.user.md.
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

function isOptionalAgentsOverlay(pathValue: string): boolean {
  return pathValue === 'AGENTS.role.md' || pathValue === 'AGENTS.user.md'
}

/**
 * Resolves all source patterns into an ordered list of concrete file paths.
 * Deduplicates across patterns — if a file matches multiple patterns, the
 * first match wins.
 */
function resolveAllSources(
  ctx: GeneratorContext,
  patterns: string[],
  diagnostics: Diagnostic[],
): Array<{ path: string; matchedBy?: string }> {
  const resolvedEntries: Array<{ path: string; matchedBy?: string }> = []
  const missingLiteralPatterns: string[] = []
  const invalidLiteralPatterns: string[] = []
  const seen = new Set<string>()

  for (const pattern of patterns) {
    const resolved = resolveSourcePattern(ctx, pattern)

    if (resolved.length === 0 && !pattern.includes('*')) {
      const absolutePath = resolveUserPath(ctx.rootDir, pattern)

      if (!fs.existsSync(absolutePath)) {
        missingLiteralPatterns.push(pattern)
        continue
      }

      invalidLiteralPatterns.push(pattern)
      continue
    }

    resolvedEntries.push(...resolved)
  }

  for (const pattern of missingLiteralPatterns) {
    const coveredByGlob = patterns.some(
      (otherPattern) =>
        otherPattern.includes('*') && patternMatchesPath(otherPattern, pattern),
    )

    if (!coveredByGlob || !isOptionalAgentsOverlay(pattern)) {
      diagnostics.push(
        diagWarning('source-file-not-found', 'Source file not found', {
          source: pattern,
        }),
      )
    }
  }

  for (const pattern of invalidLiteralPatterns) {
    diagnostics.push(
      diagWarning('source-not-a-file', 'Source path is not a file', {
        source: pattern,
      }),
    )
  }

  const result: Array<{ path: string; matchedBy?: string }> = []

  for (const entry of resolvedEntries) {
    if (!seen.has(entry.path)) {
      seen.add(entry.path)
      result.push(entry)
    }
  }

  return result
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
  configuredPatterns: string[],
  resolvedSources: Array<{ path: string; matchedBy?: string }>,
  sourceContents: SourceContentMap,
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
    detail = `Configured patterns matched no files: ${configuredPatterns.join(', ')}`
  } else {
    detail = `Configured patterns matched files but every match was empty or whitespace-only: ${resolvedSources
      .map((source) => source.path)
      .join(', ')}`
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
 * state. The unified `artifacts[]` ledger carries every surface's ownership: the
 * MCP ledger entries lead, then the harness entries (instruction copies, bridge
 * symlinks). Apply appends skills and custom-agent entries after these.
 */
function buildLock(
  resolvedSources: Array<{
    path: string
    matchedBy?: string
    origin: 'base' | 'user'
  }>,
  harnesses: Record<string, HarnessResolution>,
  harnessLedger: OwnedArtifact[],
  mcpLedger: OwnedArtifact[],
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

        return entry
      }),
    },
    harnesses: Object.fromEntries(
      Object.entries(harnesses).map(([name, resolution]) => [
        name,
        { active: resolution.active, reason: resolution.reason },
      ]),
    ),
    artifacts: [...mcpLedger, ...harnessLedger],
  }
}

/**
 * Builds the MCP ownership entries for the unified `artifacts[]` ledger. Only
 * surfaces whose artifact this run owns (freshly written, updated, or confirmed
 * unchanged) get an entry, and an entry carries exactly the fields read back as
 * proof. Skipped, preserved, and removed surfaces get no entry at all: their
 * state is recomputed live by every command, and persisting a snapshot of it is
 * how stale reports get mistaken for authority.
 */
function buildMcpLedger(mcpPlan: McpMaterializationPlan): OwnedArtifact[] {
  return mcpPlan.targets.flatMap((target) => {
    if (!target.contentHash || !isLockOwnedTargetStatus(target.status)) {
      return []
    }

    return [
      {
        id: mcpLedgerId(target.surfaceId),
        path: target.rootRelativePath,
        kind: 'file' as const,
        contentHash: target.contentHash,
      },
    ]
  })
}

function isLockOwnedTargetStatus(status: string): boolean {
  return status === 'unchanged' || status === 'update' || status === 'write'
}

function buildMcpArtifacts(
  mcp: McpConfig,
  targets: Record<string, TargetPreference>,
  { detectedTargets }: { detectedTargets: Set<AgentId> },
): McpArtifactBuildResult {
  const hasServers = Object.keys(mcp.servers).length > 0

  if (!hasServers) {
    return { artifacts: [], degradedTargets: new Set(), diagnostics: [] }
  }

  const artifacts: McpArtifact[] = []
  const degradedTargets = new Set<string>()
  const diagnostics: Diagnostic[] = []

  for (const { surface } of mcpSurfaces()) {
    if (!surface.buildArtifact) continue
    // Owned-entry surfaces (opencode, Gemini, Codex) do not produce a whole-file
    // artifact: they splice per-server entries into the user-owned file.
    if (OWNED_ENTRY_MCP_SURFACE_IDS.has(surface.surfaceId)) continue

    const { surfaceId, targetId } = surface
    const preference = resolveAgentGate(
      targetId,
      targets,
      detectedTargets.has(targetId),
    )

    if (preference.value !== 'enabled') continue

    // A surface whose adapter cannot represent a declared server (e.g. an output
    // family with no verified mapping for a server's transport) throws from its
    // builder.
    try {
      const artifact = surface.buildArtifact(mcp)

      artifacts.push({
        surfaceId,
        rootRelativePath: surface.artifactPath,
        content: artifact.content,
        contentHash: hashText(artifact.content),
      })
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)

      // An explicitly requested target must hard-abort: the user named it, so
      // silently skipping would hide that their config cannot be satisfied.
      if (preference.source === 'explicit') {
        throw new UserFacingError(
          `Cannot materialize MCP for ${targetId}: ${detail}`,
        )
      }

      // A detection-defaulted surface degrades to a skip so other surfaces
      // still materialize and the run succeeds.
      degradedTargets.add(surfaceId)
      const trimmedDetail = detail.replace(/\.$/, '')

      diagnostics.push(
        diagWarning(
          'mcp-target-degraded',
          `Skipping detected MCP target ${targetId}`,
          {
            detail: trimmedDetail,
            source: targetId,
            fix: {
              kind: 'edit',
              path: 'agentplan.jsonc',
              instruction: `set targets.${targetId} = "enabled" to require it`,
            },
          },
        ),
      )
    }
  }

  return { artifacts, degradedTargets, diagnostics }
}

/**
 * True when the Codex MCP target is enabled for this run (explicit-enabled, or
 * detection-defaulted), mirroring the whole-file surface gate. An owned-entry
 * operation is only attached when the target is enabled; a disabled Codex target
 * writes nothing, exactly like a disabled whole-file target.
 */
function isCodexMcpTargetEnabled(
  resolved: { mcp: McpConfig; targets: Record<string, TargetPreference> },
  packagePlan: { detectedTargets: Set<AgentId> },
): boolean {
  return (
    resolveAgentGate(
      'codex',
      resolved.targets,
      packagePlan.detectedTargets.has('codex'),
    ).value === 'enabled'
  )
}

/**
 * Diagnostics for the Codex owned-entry surface: the blocked-key validation over
 * the whole-file-shaped Codex artifact the mapper would produce (Codex ignores
 * provider/auth/profile/notify/otel top-level keys in project config).
 *
 * The blocked-key check runs against the SAME entries the owned-entry operation
 * upserts, serialized whole via `buildCodexMcpArtifact`, so a future mapper that
 * emitted a blocked top-level key is caught before it lands. With today's mapper
 * (only `[mcp_servers.*]`) it finds nothing, which is correct.
 */
function codexOwnedEntryDiagnostics(mcp: McpConfig): Diagnostic[] {
  if (Object.keys(mcp.servers).length === 0) return []

  return collectCodexBlockedKeyDiagnostics(buildCodexMcpArtifact(mcp).content)
}

function desiredMcpArtifacts(
  artifacts: McpArtifact[],
): Record<string, McpPlannedArtifact> {
  return Object.fromEntries(
    artifacts.map((artifact) => [
      artifact.surfaceId,
      { contentHash: artifact.contentHash },
    ]),
  )
}

/**
 * Reads and parses the lock document once. The two readers below
 * (`readPreviousOwnedArtifacts` and `readPreviousMcpTargets`) extract their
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
 * Reads the previous MCP ownership records, split into `current` (still at the
 * surface's registry path) and `orphaned` (a known surface whose recorded path
 * no longer matches its current path, or a surface that no longer exists, i.e.
 * the artifact was relocated). Orphaned entries are scheduled for lock-owned
 * removal so the old file is not left behind.
 *
 * Ownership is read from the unified `artifacts[]` ledger and unioned with the
 * legacy `mcp.targets[]` section, so an old lock written before the format
 * change still proves ownership and no managed file is orphaned across the
 * migration.
 */
function readPreviousMcpTargets(lock: unknown): {
  current: ArtifactLedgerRecord[]
  orphaned: ArtifactLedgerRecord[]
} {
  return splitMcpOwnership(readUnifiedMcpOwnership(lock))
}

function readExistingMcpArtifacts(
  ctx: GeneratorContext,
  previousTargets: ArtifactLedgerRecord[],
): Record<string, McpExistingArtifact> {
  const artifactPaths = new Set([
    ...Object.values(MCP_TARGETS).map((target) => target.rootRelativePath),
    ...previousTargets.map((target) => target.artifactPath),
  ])

  const artifacts: Record<string, McpExistingArtifact> = {}

  for (const artifactPath of artifactPaths) {
    const absolutePath = path.join(ctx.rootDir, artifactPath)

    if (isArtifactPathBlocked(ctx.rootDir, artifactPath)) {
      artifacts[artifactPath] = {}
      continue
    }

    if (!fs.existsSync(absolutePath)) continue
    try {
      const stats = fs.statSync(absolutePath)

      artifacts[artifactPath] = stats.isFile()
        ? { contentHash: hashText(fs.readFileSync(absolutePath, 'utf8')) }
        : {}
    } catch {
      artifacts[artifactPath] = {}
    }
  }

  return artifacts
}

function isArtifactPathBlocked(rootDir: string, artifactPath: string): boolean {
  const parts = artifactPath.split(/[\\/]/).filter(Boolean)
  let currentPath = rootDir

  for (const part of parts.slice(0, -1)) {
    currentPath = path.join(currentPath, part)
    if (!fs.existsSync(currentPath)) {
      return false
    }

    try {
      if (!fs.statSync(currentPath).isDirectory()) {
        return true
      }
    } catch {
      return true
    }
  }

  return false
}

function addMcpPlanDiagnostics(
  plan: McpMaterializationPlan,
  diagnostics: Diagnostic[],
): void {
  for (const target of plan.targets) {
    if (target.status !== 'preserve') continue

    if (target.reason === 'user-owned-artifact') {
      diagnostics.push(
        diagWarning(
          'mcp-preserve-user-owned',
          `Preserving existing ${target.rootRelativePath} because it is not managed by agentplan.lock.json`,
          {
            source: target.rootRelativePath,
            // Most users hit this because another tool wrote an extra server
            // directly into the artifact. Declaring the missing servers in
            // `agentplan.jsonc` lets the next generate adopt and merge them;
            // removing the file falls back to managed ownership only.
            fix: {
              kind: 'edit',
              path: 'agentplan.jsonc',
              instruction:
                'add the missing servers under mcp.servers so Agentplan can merge and own them (or remove the file before regenerating to revert to managed-only ownership)',
            },
          },
        ),
      )
    }

    if (target.reason === 'content-drifted') {
      diagnostics.push(
        diagWarning(
          'mcp-preserve-drifted',
          `Preserving existing ${target.rootRelativePath} because it changed since Agentplan last wrote it`,
          {
            source: target.rootRelativePath,
            fix: {
              kind: 'note',
              text: 'Restore the lock-owned content or remove it before regenerating.',
            },
          },
        ),
      )
    }
  }
}

/**
 * Asks each agent adapter for its runtime-compatibility diagnostics, feeding
 * only the servers that the per-target plan will actually emit on that
 * adapter's artifact. The adapter never sees a server `mcp.targets` disabled
 * for its target, never re-derives target membership, and never returns
 * stringly-typed warnings; the renderer projects the Diagnostic at print
 * time.
 */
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
 * owned-entry mapper produces a value for it (a mapper-less surface — codex —
 * emits every server as a table). This matches the old whole-file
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

  for (const { surface } of mcpSurfaces()) {
    if (!surface.collectDiagnostics) continue

    const gate = resolveAgentGate(
      surface.targetId,
      targets,
      detectedTargets.has(surface.targetId),
    )
    if (gate.value !== 'enabled') continue

    const ownedEntrySurface = OWNED_ENTRY_MCP_SURFACE_BY_ID.get(
      surface.surfaceId,
    )

    const servers = Object.entries(mcp.servers)
      .filter(
        ([, server]) =>
          server.enabled &&
          (ownedEntrySurface?.mapServer
            ? ownedEntrySurface.mapServer(server) !== undefined
            : true),
      )
      .map(([name, server]) => ({ name, server }))

    diagnostics.push(...surface.collectDiagnostics({ servers }))
  }

  return diagnostics
}

// Schema

/** Generates the agentplan.schema.json contract including target and skill preference validation. */
function buildUserSchema(): Record<string, unknown> {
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
        description: 'Where instructions and skills come from.',
        additionalProperties: false,
        properties: {
          instructions: {
            type: 'array',
            description:
              'Markdown source files to concatenate into the generated AGENTS.md. Supports glob patterns. Order matters.',
            items: { type: 'string' },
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
      gitignore: {
        type: 'boolean',
        default: true,
        description:
          'Whether generate maintains the managed `.gitignore` block that keeps agentplan-owned generated files ignored. Defaults to true. Set false to turn it off; the next generate then strips any block a prior run left.',
      },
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
  resolvedSources: Array<{ path: string; matchedBy?: string }>,
  baseSources: string[],
  _userSources: string[],
): Array<{ path: string; matchedBy?: string; origin: 'base' | 'user' }> {
  const basePatternSet = new Set(baseSources)

  return resolvedSources.map((source) => {
    // If the source was matched by a glob, check if that glob came from base.
    const pattern = source.matchedBy || source.path
    const origin = basePatternSet.has(pattern) ? 'base' : 'user'

    return { ...source, origin }
  })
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

  const inherited = loadInheritedConfig(
    ctx.rootDir,
    userConfig.extends,
    diagnostics,
  )

  const resolved = resolveConfig(ctx, userConfig, inherited)
  // Inherited instruction patterns drive base-vs-user origin classification.
  const baseInstructions = inherited.instructions

  const resolvedSources = resolveAllSources(
    ctx,
    resolved.instructionSources,
    diagnostics,
  )

  // One read per source feeds both the empty-content check and assembly.
  const sourceContents = loadSourceContents(ctx, resolvedSources)
  const emptyInstructionsDiagnostic = checkInstructionSourcesProduceContent(
    resolved.instructionSources,
    resolvedSources,
    sourceContents,
  )

  if (emptyInstructionsDiagnostic) {
    diagnostics.push(emptyInstructionsDiagnostic)
  }

  const classifiedSources = classifySources(
    resolvedSources,
    baseInstructions,
    userConfig.sources?.instructions || [],
  )

  const detectedTargets = options.detectedTargets ?? detectInstalledTargets()
  const packagePlan = buildPackageCapabilityPlan(resolved, detectedTargets)
  const { harnesses } = packagePlan
  const { mcpArtifacts } = packagePlan

  diagnostics.push(...packagePlan.mcpDiagnostics)
  // One read of the lock document feeds both the MCP-target reader and the
  // harness-artifact reader below. A lock with a foreign schemaVersion is gated
  // to null here, so both readers degrade to empty and ownership is rebuilt from
  // scratch rather than trusted out of a mismatched-schema lock.
  const rawPreviousLock = lockForOwnership(readLockDocument(ctx), diagnostics)

  // Pre-plan migration (design-04): a lock upgrading from whole-file ownership of
  // opencode.json / .gemini/settings.json / .codex/config.toml is converted here,
  // BEFORE any planner runs, into per-entry `mcp-entries:<id>` records. Every
  // reader below (whole-file MCP targets AND the owned-entry planners) then sees
  // the migrated lock, so a migrated surface's previousHashes carry its adopted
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

  const { current: previousMcpTargets, orphaned: orphanedMcpArtifacts } =
    readPreviousMcpTargets(previousLock)

  const existingMcpArtifacts = readExistingMcpArtifacts(ctx, [
    ...previousMcpTargets,
    ...orphanedMcpArtifacts,
  ])

  const mcpPlan = buildMcpMaterializationPlan(resolved.mcp, resolved.targets, {
    desiredArtifacts: desiredMcpArtifacts(mcpArtifacts),
    existingArtifacts: existingMcpArtifacts,
    previousTargets: previousMcpTargets,
    orphanedArtifacts: orphanedMcpArtifacts,
    detectedTargets: packagePlan.detectedTargets,
    degradedTargets: packagePlan.degradedTargets,
  })

  addMcpPlanDiagnostics(mcpPlan, diagnostics)
  diagnostics.push(
    ...collectAgentMcpDiagnostics(
      resolved.mcp,
      resolved.targets,
      packagePlan.detectedTargets,
    ),
  )

  // Owned-entry MCP surfaces (opencode, Gemini) are planned separately from the
  // whole-file plan above (they were excluded from MCP_TARGETS): one grouped
  // per-entry operation per surface. Reads the migrated, schema-gated lock the
  // whole-file readers use, so a migrated surface's previousHashes carry its
  // adopted servers and a foreign-version lock re-establishes ownership from
  // scratch here too.
  const ownedEntryMcpPlan = buildOwnedEntryMcpPlan({
    mcp: resolved.mcp,
    targets: resolved.targets,
    detectedTargets: packagePlan.detectedTargets,
    lock: previousLock,
  })

  const agentsContent = assembleContent(resolvedSources, sourceContents)
  const previousOwnedArtifacts = readPreviousOwnedArtifacts(previousLock)
  const harnessPlan = planHarnessArtifacts({
    rootDir: ctx.rootDir,
    agentsContent,
    harnesses,
    previousArtifacts: previousOwnedArtifacts,
  })

  diagnostics.push(...harnessPlan.diagnostics)
  // The MCP ownership ledger, derived once from the plan and shared by the
  // surface plan (reporting) and the lock write (authority), so the two never
  // disagree about which MCP artifacts this run owns. Harness and MCP
  // diagnostics already flowed into `diagnostics` above, so neither surface
  // duplicates them here.
  const mcpLedger = buildMcpLedger(mcpPlan)

  // The Codex owned-entry surface (design-04): Codex manages `.codex/config.toml`
  // as per-server `[mcp_servers.*]` entries spliced into the user's file, not as a
  // whole-file artifact. Planned here from the canonical config plus the lock, and
  // attached to the mcp surface plan so it executes in the mcp transaction slot.
  //
  // The gate is passed INTO the planner: when codex is disabled the planner
  // upserts nothing and emits removals for every previously-claimed entry, so a
  // disabled codex splices its managed tables OUT of the file rather than leaving
  // them orphaned while the lock drops the record. The operation is therefore
  // appended even when disabled, so those removals execute.
  const codexEnabled = isCodexMcpTargetEnabled(resolved, packagePlan)
  const codexOwnedEntry = planCodexOwnedEntrySurface(
    resolved.mcp,
    previousLock,
    codexEnabled,
  )
  diagnostics.push(...codexOwnedEntryDiagnostics(resolved.mcp))
  const mcpOwnedEntryOperations = codexOwnedEntry.operation
    ? [codexOwnedEntry.operation]
    : []

  // Each surface contributes its apply-time operations in fixed write order.
  const surfacePlans: SurfacePlan[] = [
    {
      surfaceId: 'mcp',
      operations: planToArtifactOperations({
        artifacts: mcpArtifacts,
        plan: mcpPlan,
      }),
      ledger: mcpLedger,
      diagnostics: [],
      // The owned-entry operations (opencode + Gemini from the generic planner,
      // Codex from its own planner) ride the same surface slot as the whole-file
      // MCP operations. apply executes them through the owned-entry executor and
      // builds their outcome-aware ledger records after execution. The
      // within-surface disjointness guard enforces that no path appears both here
      // and as a whole-file write.
      ownedEntryOperations: [
        ...ownedEntryMcpPlan.operations,
        ...mcpOwnedEntryOperations,
      ],
    },
    {
      surfaceId: 'harness',
      operations: harnessPlan.operations,
      ledger: harnessPlan.ledger,
      diagnostics: [],
    },
  ]

  // The lock keeps the whole-file MCP ledger plus any Case C carry-forward records
  // (an owned-entry surface whose file did not parse this run, so its whole-file
  // claim is preserved until a later run can migrate it). Owned-entry surfaces
  // (opencode, Gemini, codex) contribute their per-entry records after execution
  // in apply, built from outcomes; migrated whole-file records were already dropped
  // by the pre-plan migration, so only deferred ones carry forward here.
  const lock = buildLock(classifiedSources, harnesses, harnessPlan.ledger, [
    ...mcpLedger,
    ...migration.carryForward,
  ])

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

  // The managed `.gitignore` block is on by default; only an explicit `false`
  // disables it (and then apply strips any block a prior run left). Read once
  // here from the single config snapshot so the writer never re-reads config.
  const manageGitignore = userConfig.gitignore !== false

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
      mcpPlan,
      configCreated,
      defaultConfigContent: configCreated ? defaultConfigContent : null,
      detectedTargets: packagePlan.detectedTargets,
      disabledTargets,
      enabledTargets,
      manageGitignore,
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
    mcpPlan,
    configCreated,
    defaultConfigContent: configCreated ? defaultConfigContent : null,
    detectedTargets: packagePlan.detectedTargets,
    disabledTargets,
    enabledTargets,
    manageGitignore,
  }
}

/**
 * Returns the expected AGENTS.md content for a given config path without
 * writing any files. Used by verify to detect content drift.
 */
function expectedContent(configPath: string): {
  content: string
  diagnostics: Diagnostic[]
} {
  const ctx: GeneratorContext = {
    rootDir: path.dirname(path.resolve(configPath)),
    userConfigPath: path.resolve(configPath),
  }

  const diagnostics: Diagnostic[] = []
  const userConfig = loadUserConfig(ctx)
  const inherited = loadInheritedConfig(
    ctx.rootDir,
    userConfig.extends,
    diagnostics,
  )

  const resolved = resolveConfig(ctx, userConfig, inherited)
  const resolvedSources = resolveAllSources(
    ctx,
    resolved.instructionSources,
    diagnostics,
  )

  const sourceContents = loadSourceContents(ctx, resolvedSources)
  const emptyInstructionsDiagnostic = checkInstructionSourcesProduceContent(
    resolved.instructionSources,
    resolvedSources,
    sourceContents,
  )

  if (emptyInstructionsDiagnostic) {
    diagnostics.push(emptyInstructionsDiagnostic)
  }

  return {
    content: assembleContent(resolvedSources, sourceContents),
    diagnostics,
  }
}

function planMcpCapabilities(options: GeneratorOptions): McpCapabilityPlan {
  const result = generate({ ...options, dryRun: true })

  return {
    configPath: path.resolve(options.configPath),
    mcp: result.mcp,
    mcpPlan: result.mcpPlan,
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
  generate,
  planMcpCapabilities,
  type GenerateResult,
  type McpCapabilityPlan,
  type UserConfig,
  type UserConfigSnapshot,
}
