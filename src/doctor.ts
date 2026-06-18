import fs from 'node:fs'
import path from 'node:path'

import {
  GENERATED_HEADER,
  isAgentInstalled,
  resolveHarnesses,
  HARNESSES,
} from './harnesses.ts'
import { AGENTS, type AgentId } from './agents/index.ts'
import { type McpTargetPreference } from './mcp/validator.ts'
import { parseOwnedArtifacts } from './artifacts/ledger.ts'
import { doctorOwnedArtifactsOnDisk } from './artifacts/doctor.ts'
import { hashText } from './validation.ts'
import {
  type Diagnostic,
  type DiagnosticFix,
  error as diagError,
  warning as diagWarning,
} from './diagnostics.ts'
import {
  UserFacingError,
  expectedContent,
  planMcpCapabilities,
  type McpCapabilityPlan,
} from './generate.ts'
import { parseJsonc } from './jsonc.ts'
import { validateMcpOutputFamilyContent } from './agents/output-families.ts'
import { projectMcpDoctorState } from './mcp/state-projection.ts'
import { siblingGeneratedPath } from './paths.ts'
import { userConfigAllowedKeys } from './user-config-contract.ts'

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

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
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

function validateNoExtraKeys(
  value: Record<string, unknown>,
  allowedKeys: readonly string[],
  label: string,
  diagnostics: Diagnostic[],
): void {
  for (const key of Object.keys(value)) {
    if (!allowedKeys.includes(key)) {
      diagnostics.push(
        diagError('config-unknown-key', `${label} has unknown key: ${key}`, {
          source: key,
        }),
      )
    }
  }
}

/** Validates structural rules for agentplan.jsonc: allowed keys, types, and nesting constraints. */
function validateUserConfig(config: unknown, diagnostics: Diagnostic[]): void {
  if (!isPlainObject(config)) {
    diagnostics.push(
      diagError('config-shape-root', 'agentplan config must contain an object'),
    )
    return
  }

  validateNoExtraKeys(
    config,
    userConfigAllowedKeys,
    'agentplan config',
    diagnostics,
  )

  if (config.extends !== undefined && typeof config.extends !== 'string') {
    diagnostics.push(
      diagError(
        'config-shape-extends',
        'agentplan config "extends" must be a string',
      ),
    )
  }

  if (config.sources !== undefined) {
    if (!isPlainObject(config.sources)) {
      diagnostics.push(
        diagError(
          'config-shape-sources',
          'agentplan config "sources" must be an object',
        ),
      )
    } else {
      if (config.sources.instructions !== undefined) {
        if (!Array.isArray(config.sources.instructions)) {
          diagnostics.push(
            diagError(
              'config-shape-sources-instructions',
              'agentplan config "sources.instructions" must be an array',
            ),
          )
        } else {
          for (const [index, item] of (
            config.sources.instructions as unknown[]
          ).entries()) {
            if (typeof item !== 'string') {
              diagnostics.push(
                diagError(
                  'config-shape-sources-instructions',
                  `agentplan config sources.instructions[${index}] must be a string`,
                ),
              )
            }
          }
        }
      }
      if (config.sources.skills !== undefined) {
        if (!isPlainObject(config.sources.skills)) {
          diagnostics.push(
            diagError(
              'config-shape-sources-skills',
              'agentplan config "sources.skills" must be an object',
            ),
          )
        }
      }
    }
  }

  if (config.targets !== undefined) {
    if (!isPlainObject(config.targets)) {
      diagnostics.push(
        diagError(
          'config-shape-targets',
          'agentplan config "targets" must be an object',
        ),
      )
    } else {
      for (const [key, value] of Object.entries(config.targets)) {
        if (value !== 'enabled' && value !== 'disabled') {
          diagnostics.push(
            diagError(
              'config-shape-target-value',
              `agentplan config targets.${key} must be "enabled" or "disabled"`,
              { source: key },
            ),
          )
        }
      }
    }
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
  const entries = parseOwnedArtifacts(lock.artifacts)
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
    diagnostics.push(
      diagError(
        'lock-schema-version',
        'agentplan.lock.json schemaVersion must be 1',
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

function validateMcpState(ctx: DoctorContext, diagnostics: Diagnostic[]): void {
  let result: McpCapabilityPlan
  try {
    result = planMcpCapabilities({ configPath: ctx.userConfigFilePath })
  } catch (error) {
    if (error instanceof UserFacingError) {
      diagnostics.push(
        diagError('mcp-config-invalid', error.message, { fix: RUN_GENERATE }),
      )
      return
    }
    throw error
  }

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
): Record<string, McpTargetPreference> {
  let baseTargets: Record<string, unknown> | undefined

  const extendsPath = typeof config.extends === 'string' ? config.extends : null
  if (extendsPath) {
    const absolutePath = path.resolve(ctx.rootDir, extendsPath)
    try {
      const raw = fs.readFileSync(absolutePath, 'utf8')
      const base = JSON.parse(raw)
      if (isPlainObject(base) && isPlainObject(base.targets)) {
        baseTargets = base.targets
      }
    } catch {
      // If the base config is unreadable, skip — validation of extends
      // is not this function's responsibility.
    }
  }

  const userTargets = isPlainObject(config.targets) ? config.targets : undefined
  const merged: Record<string, McpTargetPreference> = {}
  for (const [key, value] of Object.entries({ ...baseTargets, ...userTargets })) {
    if (value === 'enabled' || value === 'disabled') {
      merged[key] = value
    }
  }
  return merged
}

/** Builds the set of agents whose tool appears installed on this machine. */
function detectInstalledAgents(): Set<AgentId> {
  const detected = new Set<AgentId>()
  for (const agent of AGENTS) {
    if (isAgentInstalled(agent.detection)) {
      detected.add(agent.id)
    }
  }
  return detected
}

/** Verifies that active harness instruction copies and skills bridge symlinks exist. */
function validateHarnessBridges(
  ctx: DoctorContext,
  config: Record<string, unknown> | null,
  diagnostics: Diagnostic[],
): void {
  const targets = config ? resolveTargetsConfig(ctx, config) : {}
  const resolved = resolveHarnesses(targets, detectInstalledAgents())

  for (const [name, resolution] of Object.entries(resolved)) {
    const surface = HARNESSES[name]
    if (!surface || !resolution.active) continue

    if (surface.instructions) {
      const filePath = path.join(ctx.rootDir, surface.instructions)
      if (!fs.existsSync(filePath)) {
        diagnostics.push(
          diagWarning(
            'bridge-instruction-missing',
            `active harness ${name} is missing instruction file`,
            { source: surface.instructions, fix: RUN_GENERATE },
          ),
        )
      }
    }

    if (surface.skillsBridge) {
      const bridgePath = path.join(ctx.rootDir, surface.skillsBridge)
      try {
        fs.readlinkSync(bridgePath)
      } catch {
        if (fs.existsSync(path.dirname(bridgePath))) {
          diagnostics.push(
            diagWarning(
              'bridge-skills-missing',
              `active harness ${name} is missing skills bridge`,
              { source: surface.skillsBridge, fix: RUN_GENERATE },
            ),
          )
        }
      }
    }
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

  // Validate harness bridges.
  if (userConfig) {
    validateHarnessBridges(ctx, userConfig, diagnostics)
  }

  if (userConfig) {
    validateMcpState(ctx, diagnostics)
  }

  return { diagnostics }
}

export { doctor }
