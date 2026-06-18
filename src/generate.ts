import fs from 'node:fs'
import path from 'node:path'

import {
  GENERATED_HEADER,
  isAgentInstalled,
  planHarnessArtifacts,
  resolveHarnesses,
  type HarnessResolution,
} from './harnesses.ts'
import { AGENTS, AGENT_IDS, type AgentId } from './agents/index.ts'
import { type Diagnostic, warning as diagWarning } from './diagnostics.ts'
import { parseJsonc } from './jsonc.ts'
import { resolveMcpConfig, resolveRootTargets } from './mcp/config.ts'
import { type McpArtifact } from './mcp/materialize.ts'
import {
  MCP_TARGETS,
  buildMcpMaterializationPlan,
  isMcpTargetId,
  resolveAgentGate,
  type McpArtifactStatus,
  type McpExistingArtifact,
  type McpMaterializationPlan,
  type McpPlannedArtifact,
} from './mcp/targets.ts'
import {
  type ArtifactLedgerRecord,
  type OwnedArtifact,
} from './artifacts/ledger.ts'
import { type ArtifactOperations } from './artifacts/materialize.ts'
import { type McpConfig, type McpTargetPreference } from './mcp/validator.ts'
import { siblingGeneratedPath } from './paths.ts'
import {
  type Lock,
  type McpLock,
  type ResolvedInstructionSource,
} from './lock.ts'
import { hashText, isRecord } from './validation.ts'
import {
  skillPreferenceKeyPatternSource,
  skillPreferenceValues,
  userConfigSchemaPath,
} from './user-config-contract.ts'

// Types

type GeneratorOptions = {
  configPath: string
  dryRun?: boolean
}

type GeneratorContext = {
  rootDir: string
  userConfigPath: string
}

type ResolvedConfig = {
  instructionSources: string[]
  /** The unified root gate, keyed by AgentId, validated and merged. */
  targets: Record<string, McpTargetPreference>
  mcp: McpConfig
}

type PackageCapabilityPlan = {
  harnesses: Record<string, HarnessResolution>
  mcpArtifacts: McpArtifact[]
  /** Targets whose harness was detected as installed on this machine. */
  detectedTargets: Set<AgentId>
  /** Detection-defaulted targets whose builder rejected a declared server shape. */
  degradedTargets: Set<AgentId>
  /** Diagnostics raised while degrading detection-defaulted targets. */
  mcpDiagnostics: Diagnostic[]
}

/** Outcome of building MCP artifacts: produced artifacts plus any degraded targets. */
type McpArtifactBuildResult = {
  artifacts: McpArtifact[]
  /** Detection-defaulted targets that degraded to a skip because the builder threw. */
  degradedTargets: Set<AgentId>
  diagnostics: Diagnostic[]
}

type McpCapabilityPlan = {
  configPath: string
  mcp: McpConfig
  mcpPlan: McpMaterializationPlan
  mcpArtifacts: McpArtifact[]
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
  /** Planned harness surface writes (instruction copies, bridge symlinks). */
  harnessOperations: ArtifactOperations
  /** Normalized MCP config after base/user resolution. */
  mcp: McpConfig
  /** Desired MCP target artifact state, before any target-specific writes. */
  mcpPlan: McpMaterializationPlan
  /** Generated MCP artifacts that may be written according to mcpPlan. */
  mcpArtifacts: McpArtifact[]
  /** Whether the user config file was created because it was missing. */
  configCreated: boolean
  /** Default config content when configCreated is true. */
  defaultConfigContent: string | null
}

/** Sources section shape — shared between base and user configs. */
type SourcesConfig = {
  instructions?: string[]
  skills?: {
    global?: string[]
    scoped?: string[]
  }
}

/** Base config shape (loaded via `extends`). */
type BaseConfig = {
  sources?: SourcesConfig
  skills?: Record<string, string>
  targets?: unknown
  mcp?: unknown
}

/** User config shape after JSONC parsing. */
type UserConfig = {
  $schema?: string
  extends?: string
  sources?: SourcesConfig
  skills?: Record<string, string>
  targets?: unknown
  mcp?: unknown
}

// Utilities

/** Error type for user-correctable config or generation problems. The message is safe for direct display. */
class UserFacingError extends Error {}

function resolveContextPath(ctx: GeneratorContext, filePath: string): string {
  return path.isAbsolute(filePath)
    ? filePath
    : path.resolve(ctx.rootDir, filePath)
}

function readJson<T>(ctx: GeneratorContext, filePath: string): T | null {
  const absolutePath = resolveContextPath(ctx, filePath)
  if (!fs.existsSync(absolutePath)) return null
  return JSON.parse(fs.readFileSync(absolutePath, 'utf8'))
}

function readJsonc<T>(ctx: GeneratorContext, filePath: string): T | null {
  const absolutePath = resolveContextPath(ctx, filePath)
  if (!fs.existsSync(absolutePath)) return null
  return parseJsonc<T>(fs.readFileSync(absolutePath, 'utf8'))
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

// Config loading and merging

function loadUserConfig(ctx: GeneratorContext): UserConfig {
  const config = readJsonc<UserConfig>(ctx, ctx.userConfigPath)
  if (!config) {
    return { sources: { instructions: [] } }
  }

  if (typeof config !== 'object' || Array.isArray(config)) {
    throw new UserFacingError('agentplan config must contain a JSON object')
  }

  return config
}

function loadBaseConfig(
  ctx: GeneratorContext,
  extendsPath: string,
): BaseConfig | null {
  return readJson<BaseConfig>(ctx, extendsPath)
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
): ResolvedConfig {
  let baseInstructions: string[] = []
  let baseTargets: unknown
  let baseMcp: unknown

  if (userConfig.extends) {
    const base = loadBaseConfig(ctx, userConfig.extends)
    if (base) {
      baseInstructions = base.sources?.instructions || []
      baseTargets = base.targets
      baseMcp = base.mcp
    }
  }

  const userInstructions = userConfig.sources?.instructions || []

  const targetsResult = resolveRootTargets(baseTargets, userConfig.targets)
  if (!targetsResult.ok) {
    throw configResolutionError(
      ctx,
      userConfig,
      targetsResult.source,
      targetsResult.errors,
      'targets',
    )
  }
  const mcpResult = resolveMcpConfig(baseMcp, userConfig.mcp)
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
    instructionSources: mergeStringArrays(baseInstructions, userInstructions),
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
  errors: { path: string; message: string }[],
  label: string,
): UserFacingError {
  const details = errors
    .map((error) => `${error.path}: ${error.message}`)
    .join('\n')
  const sourcePath =
    source === 'base' && userConfig.extends
      ? resolveContextPath(ctx, userConfig.extends)
      : ctx.userConfigPath
  return new UserFacingError(`invalid ${label} in ${sourcePath}\n${details}`)
}

function buildPackageCapabilityPlan(
  resolved: ResolvedConfig,
): PackageCapabilityPlan {
  const detectedTargets = detectInstalledTargets()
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
 * harness with only an instruction bridge (Gemini) must be detectable too. The
 * MCP planner keys off agent.mcp.targetId, which equals the agent id, so the
 * extra non-MCP entries it ignores are harmless. This is the single place
 * generation reads the host filesystem for detection; the registry and the
 * planner stay free of host-fs probing.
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
 * Resolves a source path pattern into concrete file paths. Supports glob
 * patterns like `agents.*.md`. Missing non-glob sources produce warnings
 * rather than errors to allow optional files like AGENTS.user.md.
 */
function resolveSourcePattern(
  ctx: GeneratorContext,
  pattern: string,
): Array<{ path: string; matchedBy?: string }> {
  if (!pattern.includes('*')) {
    // Literal path — resolve directly.
    const absolutePath = path.resolve(ctx.rootDir, pattern)
    if (!fs.existsSync(absolutePath)) {
      return []
    }
    if (!fs.statSync(absolutePath).isFile()) {
      return []
    }
    return [{ path: pattern }]
  }

  // Glob pattern — split into directory and file pattern.
  const patternDir = path.dirname(pattern)
  const fileGlob = path.basename(pattern)
  const absoluteDir = path.resolve(ctx.rootDir, patternDir)

  if (!fs.existsSync(absoluteDir) || !fs.statSync(absoluteDir).isDirectory()) {
    return []
  }

  const globRegex = new RegExp(
    `^${fileGlob.split('*').map(escapeRegExp).join('.*')}$`,
  )

  const matches: Array<{ path: string; matchedBy: string }> = []

  for (const entry of fs.readdirSync(absoluteDir, { withFileTypes: true })) {
    if (!entry.isFile() || !globRegex.test(entry.name)) continue
    const relativePath =
      patternDir === '.' ? entry.name : `${patternDir}/${entry.name}`
    matches.push({ path: relativePath, matchedBy: pattern })
  }

  return matches.sort((a, b) => a.path.localeCompare(b.path))
}

function patternMatchesPath(pattern: string, filePath: string): boolean {
  if (!pattern.includes('*')) {
    return pattern === filePath
  }

  const patternDir = path.dirname(pattern)
  const fileDir = path.dirname(filePath)
  if (patternDir !== fileDir) {
    return false
  }

  const fileGlob = path.basename(pattern)
  const globRegex = new RegExp(
    `^${fileGlob.split('*').map(escapeRegExp).join('.*')}$`,
  )
  return globRegex.test(path.basename(filePath))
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
      const absolutePath = path.resolve(ctx.rootDir, pattern)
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
  ctx: GeneratorContext,
  configuredPatterns: string[],
  resolvedSources: Array<{ path: string; matchedBy?: string }>,
): Diagnostic | null {
  const sourcesWithContent = resolvedSources.filter((source) =>
    hasContent(ctx, source.path),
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
 * Reads a source file and returns its content. Trims trailing whitespace
 * to prevent double-blank-lines between fragments.
 */
function readSourceContent(sourcePath: string): string {
  const absolutePath = path.resolve(sourcePath)
  return fs.readFileSync(absolutePath, 'utf8').trimEnd()
}

/** Returns true if the source file has any non-whitespace content. */
function hasContent(ctx: GeneratorContext, sourcePath: string): boolean {
  const absolutePath = path.resolve(ctx.rootDir, sourcePath)
  if (!fs.existsSync(absolutePath)) return false
  const content = fs.readFileSync(absolutePath, 'utf8')
  return /[^\s]/.test(content)
}

/**
 * Assembles the final AGENTS.md content from resolved sources. Injects
 * the generated header and source comment markers.
 */
function assembleContent(
  ctx: GeneratorContext,
  resolvedSources: Array<{ path: string; matchedBy?: string }>,
): string {
  const parts: string[] = []

  parts.push(GENERATED_HEADER)

  for (const source of resolvedSources) {
    // Skip sources that have no real content (e.g. empty AGENTS.user.md).
    if (!hasContent(ctx, source.path)) continue

    parts.push('')
    parts.push(`<!-- Source: ${source.path} -->`)
    parts.push(readSourceContent(path.resolve(ctx.rootDir, source.path)))
  }

  return parts.join('\n') + '\n'
}

// Lock

/** Assembles the unified instruction lock from resolved sources and harness state. */
function buildLock(
  resolvedSources: Array<{
    path: string
    matchedBy?: string
    origin: 'base' | 'user'
  }>,
  harnesses: Record<string, HarnessResolution>,
  harnessLedger: OwnedArtifact[],
  mcpPlan: McpMaterializationPlan,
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
    artifacts: harnessLedger,
    mcp: buildMcpLock(mcpPlan),
  }
}

/**
 * Builds the lock's mcp section: a pure ownership ledger. Only targets whose
 * artifact this run owns (freshly written, updated, or confirmed unchanged)
 * get an entry, and an entry carries exactly the fields read back as proof.
 * Skipped, preserved, and removed targets get no entry at all: their state is
 * recomputed live by every command, and persisting a snapshot of it is how
 * stale reports get mistaken for authority.
 */
function buildMcpLock(mcpPlan: McpMaterializationPlan): McpLock {
  return {
    targets: mcpPlan.targets.flatMap((target) => {
      if (!target.contentHash || !isLockOwnedTargetStatus(target.status)) {
        return []
      }
      return [
        {
          targetId: target.targetId,
          artifactPath: target.rootRelativePath,
          contentHash: target.contentHash,
        },
      ]
    }),
  }
}

function isLockOwnedTargetStatus(status: string): boolean {
  return status === 'unchanged' || status === 'update' || status === 'write'
}

function buildMcpArtifacts(
  mcp: McpConfig,
  targets: Record<string, McpTargetPreference>,
  { detectedTargets }: { detectedTargets: Set<AgentId> },
): McpArtifactBuildResult {
  const hasServers = Object.keys(mcp.servers).length > 0
  if (!hasServers) {
    return { artifacts: [], degradedTargets: new Set(), diagnostics: [] }
  }

  const artifacts: McpArtifact[] = []
  const degradedTargets = new Set<AgentId>()
  const diagnostics: Diagnostic[] = []

  for (const agent of AGENTS) {
    const mcpSurface = agent.mcp
    if (!mcpSurface?.buildArtifact) continue

    const targetId = mcpSurface.targetId
    const preference = resolveAgentGate(
      targetId,
      targets,
      detectedTargets.has(targetId),
    )
    if (preference.value !== 'enabled') continue

    // A target whose family cannot represent a declared server (e.g. Claude
    // Code has no verified remote-transport mapping) throws from its builder.
    try {
      const artifact = mcpSurface.buildArtifact(mcp)
      artifacts.push({
        targetId,
        rootRelativePath: mcpSurface.artifactPath,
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

      // A detection-defaulted target degrades to a skip so other targets still
      // materialize and the run succeeds.
      degradedTargets.add(targetId)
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

function desiredMcpArtifacts(
  artifacts: McpArtifact[],
): Partial<Record<AgentId, McpPlannedArtifact>> {
  return Object.fromEntries(
    artifacts.map((artifact) => [
      artifact.targetId,
      { contentHash: artifact.contentHash },
    ]),
  )
}

/**
 * Reads the previous harness-surface ownership records from the lock's
 * unified artifacts section. Same trust rules as the MCP reader: entries are
 * structural, paths must stay inside the root, and a record missing its proof
 * field is reporting residue with no authority.
 */
function readPreviousOwnedArtifacts(ctx: GeneratorContext): OwnedArtifact[] {
  const lockPath = siblingGeneratedPath(ctx.userConfigPath, 'lock.json')
  if (!fs.existsSync(lockPath)) return []

  try {
    const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8')) as unknown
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
  } catch {
    return []
  }
}

/**
 * Reads the previous MCP lock entries, split into `current` (still at the
 * target's registry path) and `orphaned` (a known target whose recorded path no
 * longer matches its current path — i.e. the artifact was relocated). Orphaned
 * entries are scheduled for lock-owned removal so the old file is not left behind.
 */
function readPreviousMcpTargets(ctx: GeneratorContext): {
  current: ArtifactLedgerRecord[]
  orphaned: ArtifactLedgerRecord[]
} {
  const empty = { current: [], orphaned: [] }
  const lockPath = siblingGeneratedPath(ctx.userConfigPath, 'lock.json')
  if (!fs.existsSync(lockPath)) return empty

  try {
    const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8')) as unknown
    if (
      !isRecord(lock) ||
      !isRecord(lock.mcp) ||
      !Array.isArray(lock.mcp.targets)
    ) {
      return empty
    }

    const current: ArtifactLedgerRecord[] = []
    const orphaned: ArtifactLedgerRecord[] = []
    for (const target of lock.mcp.targets) {
      if (!isRecord(target)) continue
      if (typeof target.targetId !== 'string') continue
      if (!isMcpTargetId(target.targetId)) continue
      if (typeof target.artifactPath !== 'string') continue
      // The lock arrives from disk and can carry any path (e.g. via a pulled
      // branch); the materializer joins and unlinks these, so refuse paths
      // that resolve outside the workspace root.
      if (!isContainedRelativePath(target.artifactPath)) continue
      // Only entries with a content hash are ownership records; buildMcpLock
      // stores hashes solely for lock-owned statuses (write/update/unchanged).
      // Hashless entries are reporting records and must not influence planning.
      if (typeof target.contentHash !== 'string') continue
      const targetId = target.targetId
      const entry: ArtifactLedgerRecord = {
        targetId,
        artifactPath: target.artifactPath,
        contentHash: target.contentHash,
      }
      // A lock entry whose target no longer declares an mcp surface, or whose
      // path no longer matches the target's current path, is orphaned cleanup.
      const meta = MCP_TARGETS[targetId]
      if (meta && target.artifactPath === meta.rootRelativePath) {
        current.push(entry)
      } else {
        orphaned.push(entry)
      }
    }
    return { current, orphaned }
  } catch {
    return empty
  }
}

/**
 * True when the path is relative and stays inside the directory it is joined
 * with: not absolute, and not escaping upward after normalization.
 */
function isContainedRelativePath(value: string): boolean {
  if (path.isAbsolute(value)) return false
  const normalized = path.normalize(value)
  return normalized !== '..' && !normalized.startsWith(`..${path.sep}`)
}

function readExistingMcpArtifacts(
  ctx: GeneratorContext,
  previousTargets: ArtifactLedgerRecord[],
): Record<string, McpExistingArtifact> {
  const artifactPaths = new Set([
    ...Object.values(MCP_TARGETS).flatMap((target) =>
      target ? [target.rootRelativePath] : [],
    ),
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
            // Most users hit this because another tool (Claude Code, opencode)
            // wrote an extra server directly into the artifact. Declaring the
            // missing servers in `agentplan.jsonc` lets the next generate
            // adopt and merge them; removing the file falls back to managed
            // ownership only.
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
function collectAgentMcpDiagnostics(
  plan: McpMaterializationPlan,
  mcp: McpConfig,
): Diagnostic[] {
  // Only targets that actually materialize a managed artifact get runtime
  // diagnostics. A degraded target keeps preference 'enabled' and per-server
  // 'emit' plans but ends at status 'skip' (no file written), so a server
  // there would otherwise draw a compatibility warning for a config that was
  // never created. 'remove' likewise writes nothing.
  const materializingStatuses = new Set<McpArtifactStatus>([
    'write',
    'update',
    'unchanged',
  ])
  const enabledTargets = new Map(
    plan.targets
      .filter(
        (target) =>
          target.preference === 'enabled' &&
          materializingStatuses.has(target.status),
      )
      .map((target) => [target.targetId, target]),
  )

  const diagnostics: Diagnostic[] = []
  for (const agent of AGENTS) {
    const mcpSurface = agent.mcp
    if (!mcpSurface?.collectDiagnostics) continue
    const target = enabledTargets.get(mcpSurface.targetId)
    if (!target) continue

    const emittedServerNames = new Set(
      target.serverPlans
        .filter((plan) => plan.status === 'emit' && plan.enabled)
        .map((plan) => plan.serverName),
    )
    const servers = Object.entries(mcp.servers)
      .filter(([name]) => emittedServerNames.has(name))
      .map(([name, server]) => ({ name, server }))

    diagnostics.push(...mcpSurface.collectDiagnostics({ servers }))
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
        type: 'string',
        description:
          'Path to a base config to extend. Sources, skills, targets, and mcp servers from the base are merged with this config. Omit to use this config as the full truth.',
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
  userSources: string[],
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
  const ctx: GeneratorContext = {
    rootDir: path.dirname(path.resolve(options.configPath)),
    userConfigPath: path.resolve(options.configPath),
  }
  const diagnostics: Diagnostic[] = []
  const defaultConfigContent = defaultUserConfigTemplate()
  const existingConfig = readJsonc<UserConfig>(ctx, ctx.userConfigPath)
  const configCreated = !existingConfig
  const userConfig =
    existingConfig ?? parseJsonc<UserConfig>(defaultConfigContent)

  if (typeof userConfig !== 'object' || Array.isArray(userConfig)) {
    throw new UserFacingError('agentplan config must contain a JSON object')
  }

  const resolved = resolveConfig(ctx, userConfig)

  // Track base vs user sources for origin classification.
  let baseInstructions: string[] = []
  if (userConfig.extends) {
    const base = loadBaseConfig(ctx, userConfig.extends)
    baseInstructions = base?.sources?.instructions || []
  }

  const resolvedSources = resolveAllSources(
    ctx,
    resolved.instructionSources,
    diagnostics,
  )
  const emptyInstructionsDiagnostic = checkInstructionSourcesProduceContent(
    ctx,
    resolved.instructionSources,
    resolvedSources,
  )
  if (emptyInstructionsDiagnostic) {
    diagnostics.push(emptyInstructionsDiagnostic)
  }
  const classifiedSources = classifySources(
    resolvedSources,
    baseInstructions,
    userConfig.sources?.instructions || [],
  )

  const packagePlan = buildPackageCapabilityPlan(resolved)
  const harnesses = packagePlan.harnesses
  const mcpArtifacts = packagePlan.mcpArtifacts
  diagnostics.push(...packagePlan.mcpDiagnostics)
  const { current: previousMcpTargets, orphaned: orphanedMcpArtifacts } =
    readPreviousMcpTargets(ctx)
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
  diagnostics.push(...collectAgentMcpDiagnostics(mcpPlan, resolved.mcp))
  const agentsContent = assembleContent(ctx, resolvedSources)
  const previousOwnedArtifacts = readPreviousOwnedArtifacts(ctx)
  const harnessPlan = planHarnessArtifacts({
    rootDir: ctx.rootDir,
    agentsContent,
    harnesses,
    previousArtifacts: previousOwnedArtifacts,
  })
  diagnostics.push(...harnessPlan.diagnostics)
  const lock = buildLock(
    classifiedSources,
    harnesses,
    harnessPlan.ledger,
    mcpPlan,
  )
  const schema = buildUserSchema()

  if (options.dryRun) {
    return {
      dryRun: true,
      diagnostics,
      agentsContent: null,
      lock: null,
      schema: null,
      harnesses,
      harnessOperations: harnessPlan.operations,
      mcp: resolved.mcp,
      mcpPlan,
      mcpArtifacts,
      configCreated,
      defaultConfigContent: configCreated ? defaultConfigContent : null,
    }
  }

  return {
    dryRun: false,
    diagnostics,
    agentsContent,
    lock,
    schema,
    harnesses,
    harnessOperations: harnessPlan.operations,
    mcp: resolved.mcp,
    mcpPlan,
    mcpArtifacts,
    configCreated,
    defaultConfigContent: configCreated ? defaultConfigContent : null,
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
  const resolved = resolveConfig(ctx, userConfig)
  const resolvedSources = resolveAllSources(
    ctx,
    resolved.instructionSources,
    diagnostics,
  )
  const emptyInstructionsDiagnostic = checkInstructionSourcesProduceContent(
    ctx,
    resolved.instructionSources,
    resolvedSources,
  )
  if (emptyInstructionsDiagnostic) {
    diagnostics.push(emptyInstructionsDiagnostic)
  }
  return { content: assembleContent(ctx, resolvedSources), diagnostics }
}

function planMcpCapabilities(options: GeneratorOptions): McpCapabilityPlan {
  const result = generate({ ...options, dryRun: true })
  return {
    configPath: path.resolve(options.configPath),
    mcp: result.mcp,
    mcpPlan: result.mcpPlan,
    mcpArtifacts: result.mcpArtifacts,
    diagnostics: result.diagnostics,
  }
}

export {
  UserFacingError,
  expectedContent,
  generate,
  planMcpCapabilities,
  type GenerateResult,
  type McpCapabilityPlan,
  type UserConfig,
}
