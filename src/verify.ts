import fs from 'node:fs'
import path from 'node:path'

import { GENERATED_HEADER, resolveHarnesses, HARNESSES } from './harnesses.ts'
import { parseOwnedArtifacts } from './artifacts/ledger.ts'
import { verifyOwnedArtifactsOnDisk } from './artifacts/verify.ts'
import { hashText } from './validation.ts'
import {
  type Diagnostic,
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
import { projectMcpVerifyState } from './mcp/state-projection.ts'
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

type VerifyContext = {
  rootDir: string
  userConfigFilePath: string
  lockPath: string
  schemaPath: string
  agentsPath: string
}

/**
 * Output from instruction verification. Internal accumulators stay split as
 * `errors: string[]` and `warnings: string[]` for the hundred-plus emit
 * sites; the public boundary projects them into the shared Diagnostic shape
 * so the CLI uses one renderer and one exit-code rule for every check.
 */
type VerifyResult = {
  diagnostics: Diagnostic[]
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function readJsonFile<T>(
  ctx: VerifyContext,
  filePath: string,
  errors: string[],
  label: string,
): T | null {
  if (!fs.existsSync(filePath)) {
    errors.push(`missing ${label}: ${path.relative(ctx.rootDir, filePath)}`)
    return null
  }
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'))
  } catch (error) {
    errors.push(
      `invalid JSON in ${path.relative(ctx.rootDir, filePath)}: ${error instanceof Error ? error.message : String(error)}`,
    )
    return null
  }
}

function readJsoncFile<T>(
  ctx: VerifyContext,
  filePath: string,
  errors: string[],
  label: string,
): T | null {
  if (!fs.existsSync(filePath)) {
    errors.push(`missing ${label}: ${path.relative(ctx.rootDir, filePath)}`)
    return null
  }
  try {
    return parseJsonc<T>(fs.readFileSync(filePath, 'utf8'))
  } catch (error) {
    errors.push(
      `invalid JSONC in ${path.relative(ctx.rootDir, filePath)}: ${error instanceof Error ? error.message : String(error)}`,
    )
    return null
  }
}

function validateNoExtraKeys(
  value: Record<string, unknown>,
  allowedKeys: readonly string[],
  label: string,
  errors: string[],
): void {
  for (const key of Object.keys(value)) {
    if (!allowedKeys.includes(key)) {
      errors.push(`${label} has unknown key: ${key}`)
    }
  }
}

/** Validates structural rules for agentplan.jsonc: allowed keys, types, and nesting constraints. */
function validateUserConfig(config: unknown, errors: string[]): void {
  if (!isPlainObject(config)) {
    errors.push('agentplan config must contain an object')
    return
  }

  validateNoExtraKeys(config, userConfigAllowedKeys, 'agentplan config', errors)

  if (config.extends !== undefined && typeof config.extends !== 'string') {
    errors.push('agentplan config "extends" must be a string')
  }

  if (config.sources !== undefined) {
    if (!isPlainObject(config.sources)) {
      errors.push('agentplan config "sources" must be an object')
    } else {
      if (config.sources.instructions !== undefined) {
        if (!Array.isArray(config.sources.instructions)) {
          errors.push(
            'agentplan config "sources.instructions" must be an array',
          )
        } else {
          for (const [index, item] of (
            config.sources.instructions as unknown[]
          ).entries()) {
            if (typeof item !== 'string') {
              errors.push(
                `agentplan config sources.instructions[${index}] must be a string`,
              )
            }
          }
        }
      }
      if (config.sources.skills !== undefined) {
        if (!isPlainObject(config.sources.skills)) {
          errors.push('agentplan config "sources.skills" must be an object')
        }
      }
    }
  }

  if (config.harnesses !== undefined) {
    if (!isPlainObject(config.harnesses)) {
      errors.push('agentplan config "harnesses" must be an object')
    } else {
      for (const [key, value] of Object.entries(config.harnesses)) {
        if (typeof value !== 'boolean') {
          errors.push(`agentplan config harnesses.${key} must be a boolean`)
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
  ctx: VerifyContext,
  lock: Record<string, unknown>,
  errors: string[],
  configPath: string,
): void {
  const entries = parseOwnedArtifacts(lock.artifacts)
  if (entries.length === 0) return

  for (const issue of verifyOwnedArtifactsOnDisk(entries, ctx.rootDir)) {
    if (issue.state === 'missing') {
      errors.push(
        `missing managed artifact ${issue.entry.path}; rerun agentplan generate`,
      )
    } else if (issue.state === 'diverged') {
      errors.push(
        `diverged managed artifact ${issue.entry.path}; Agentplan will not overwrite it automatically; restore the lock-owned content or remove it before regenerating`,
      )
    } else {
      errors.push(
        `diverged managed symlink ${issue.entry.path}; it no longer points at the managed target; remove it before regenerating if Agentplan should own it`,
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
          errors.push(
            `stale managed artifact ${entry.path}; rerun agentplan generate`,
          )
        }
      }
    }
  }
}

/** Validates the instruction lock structure: schema version, sources array, and harness entries. */
function validateLock(lock: unknown, errors: string[]): void {
  if (!isPlainObject(lock)) {
    errors.push('agentplan.lock.json must contain an object')
    return
  }

  if (lock.schemaVersion !== 1) {
    errors.push('agentplan.lock.json schemaVersion must be 1')
  }

  if (!isPlainObject(lock.instructions)) {
    errors.push('agentplan.lock.json instructions must be an object')
  } else {
    const instructions = lock.instructions as Record<string, unknown>
    if (!Array.isArray(instructions.sources)) {
      errors.push('agentplan.lock.json instructions.sources must be an array')
    } else {
      for (const [index, source] of (
        instructions.sources as unknown[]
      ).entries()) {
        if (!isPlainObject(source)) {
          errors.push(
            `agentplan.lock.json instructions.sources[${index}] must be an object`,
          )
          continue
        }
        if (typeof source.path !== 'string') {
          errors.push(
            `agentplan.lock.json instructions.sources[${index}].path must be a string`,
          )
        }
        if (source.origin !== 'base' && source.origin !== 'user') {
          errors.push(
            `agentplan.lock.json instructions.sources[${index}].origin must be "base" or "user"`,
          )
        }
      }
    }
  }

  if (lock.harnesses !== undefined && !isPlainObject(lock.harnesses)) {
    errors.push('agentplan.lock.json harnesses must be an object')
  }
}

function validateSchema(schema: unknown, errors: string[]): void {
  if (!isPlainObject(schema)) {
    errors.push('agentplan.schema.json must contain an object')
    return
  }

  if (schema.$schema !== 'https://json-schema.org/draft/2020-12/schema') {
    errors.push('agentplan.schema.json must declare JSON Schema draft 2020-12')
  }

  if (schema.type !== 'object') {
    errors.push('agentplan.schema.json must validate a JSON object')
  }
}

/** Checks that AGENTS.md exists and has a recognized generation header (current or legacy). */
function validateAgentsFile(ctx: VerifyContext, errors: string[]): void {
  if (!fs.existsSync(ctx.agentsPath)) {
    errors.push('missing AGENTS.md')
    return
  }

  const content = fs.readFileSync(ctx.agentsPath, 'utf8')
  if (!content.startsWith(GENERATED_HEADER)) {
    errors.push('AGENTS.md is not a generated file (missing agentplan header)')
  }
}

function validateMcpArtifactOutput(
  target: McpCapabilityPlan['mcpPlan']['targets'][number],
  content: string,
): string[] {
  return validateMcpOutputFamilyContent(target.outputFamily, content)
}

function reportMalformedMcpArtifact({
  errors,
  outputErrors,
  relPath,
}: {
  errors: string[]
  outputErrors: string[]
  relPath: string
}): void {
  if (outputErrors.length === 0) {
    return
  }

  errors.push(
    `malformed managed MCP artifact ${relPath}: ${outputErrors.join('; ')}`,
  )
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

function validateMcpState(
  ctx: VerifyContext,
  errors: string[],
  warnings: string[],
): void {
  let result: McpCapabilityPlan
  try {
    result = planMcpCapabilities({ configPath: ctx.userConfigFilePath })
  } catch (error) {
    if (error instanceof UserFacingError) {
      errors.push(error.message)
      return
    }
    throw error
  }

  for (const target of result.mcpPlan.targets) {
    const relPath = target.rootRelativePath
    const artifactPath = path.join(ctx.rootDir, relPath)
    const exists = fs.existsSync(artifactPath)
    const projection = projectMcpVerifyState({ exists, relPath, target })
    for (const message of projection.messages) {
      if (message.severity === 'error') {
        errors.push(message.message)
      } else {
        warnings.push(message.message)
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
    reportMalformedMcpArtifact({
      errors,
      outputErrors,
      relPath,
    })
  }
}

/** Merges harness config from base (extends) and user config, mirroring generation. */
function resolveHarnessConfig(
  ctx: VerifyContext,
  config: Record<string, unknown>,
): Record<string, boolean> | undefined {
  let baseHarnesses: Record<string, boolean> | undefined

  const extendsPath = typeof config.extends === 'string' ? config.extends : null
  if (extendsPath) {
    const absolutePath = path.resolve(ctx.rootDir, extendsPath)
    try {
      const raw = fs.readFileSync(absolutePath, 'utf8')
      const base = JSON.parse(raw)
      if (
        base &&
        typeof base === 'object' &&
        !Array.isArray(base) &&
        base.harnesses
      ) {
        baseHarnesses = base.harnesses
      }
    } catch {
      // If the base config is unreadable, skip — validation of extends
      // is not this function's responsibility.
    }
  }

  const userHarnesses = isPlainObject(config.harnesses)
    ? (config.harnesses as Record<string, boolean>)
    : undefined

  if (!baseHarnesses && !userHarnesses) return undefined
  return { ...baseHarnesses, ...userHarnesses }
}

/** Verifies that active harness instruction copies and skills bridge symlinks exist. */
function validateHarnessBridges(
  ctx: VerifyContext,
  config: Record<string, unknown> | null,
  errors: string[],
  warnings: string[],
): void {
  const harnessConfig = config ? resolveHarnessConfig(ctx, config) : undefined
  const resolved = resolveHarnesses(harnessConfig)

  for (const [name, resolution] of Object.entries(resolved)) {
    const surface = HARNESSES[name]
    if (!surface || !resolution.active) continue

    if (surface.instructions) {
      const filePath = path.join(ctx.rootDir, surface.instructions)
      if (!fs.existsSync(filePath)) {
        warnings.push(
          `active harness ${name} is missing instruction file: ${surface.instructions}`,
        )
      }
    }

    if (surface.skillsBridge) {
      const bridgePath = path.join(ctx.rootDir, surface.skillsBridge)
      try {
        fs.readlinkSync(bridgePath)
      } catch {
        if (fs.existsSync(path.dirname(bridgePath))) {
          warnings.push(
            `active harness ${name} is missing skills bridge: ${surface.skillsBridge}`,
          )
        }
      }
    }
  }
}

/** Verifies that generated AGENTS.md, lock, and schema match the current config and sources. */
function verify(options: ValidatorOptions): VerifyResult {
  const userConfigFilePath = path.resolve(options.configPath)
  const ctx: VerifyContext = {
    userConfigFilePath,
    rootDir: path.dirname(userConfigFilePath),
    lockPath: siblingGeneratedPath(userConfigFilePath, 'lock.json'),
    schemaPath: siblingGeneratedPath(userConfigFilePath, 'schema.json'),
    agentsPath: path.join(path.dirname(userConfigFilePath), 'AGENTS.md'),
  }
  const errors: string[] = []
  const warnings: string[] = []

  // Validate user config.
  const userConfig =
    options.preloadedConfig === undefined
      ? readJsoncFile<Record<string, unknown>>(
          ctx,
          ctx.userConfigFilePath,
          errors,
          'agentplan config',
        )
      : options.preloadedConfig
  if (userConfig) {
    validateUserConfig(userConfig, errors)
  } else if (options.preloadedConfig === null) {
    warnings.push('missing agentplan config')
  }

  // Validate lock.
  const lock =
    options.preloadedLock === undefined
      ? readJsonFile<Record<string, unknown>>(
          ctx,
          ctx.lockPath,
          errors,
          'agentplan.lock.json',
        )
      : options.preloadedLock
  if (lock) {
    validateLock(lock, errors)
    validateOwnedArtifacts(ctx, lock, errors, options.configPath)
  } else if (options.preloadedLock === null) {
    warnings.push('missing agentplan.lock.json')
  }

  // Validate schema.
  const schema =
    options.preloadedSchema === undefined
      ? readJsonFile<Record<string, unknown>>(
          ctx,
          ctx.schemaPath,
          errors,
          'agentplan.schema.json',
        )
      : options.preloadedSchema
  if (schema) {
    validateSchema(schema, errors)
  } else if (options.preloadedSchema === null) {
    warnings.push('missing agentplan.schema.json')
  }

  // Validate AGENTS.md.
  validateAgentsFile(ctx, errors)

  // Check for content drift (AGENTS.md matches expected output).
  // Skip for legacy-generated files since they were created by the old tool.
  if (fs.existsSync(ctx.agentsPath) && userConfig && errors.length === 0) {
    const actual = fs.readFileSync(ctx.agentsPath, 'utf8')
    if (actual.startsWith(GENERATED_HEADER)) {
      try {
        const expected = expectedContent(options.configPath)
        if (actual !== expected.content) {
          errors.push(
            'AGENTS.md content is out of sync with sources; rerun agentplan generate',
          )
        }
      } catch {
        // If expected content computation fails, skip drift check
        // rather than blocking verification.
      }
    }
  }

  // Validate harness bridges.
  if (userConfig) {
    validateHarnessBridges(ctx, userConfig, errors, warnings)
  }

  if (userConfig) {
    validateMcpState(ctx, errors, warnings)
  }

  return { diagnostics: toDiagnostics(errors, warnings) }
}

/**
 * Boundary mapping from the legacy `errors`/`warnings` string arrays into
 * the unified Diagnostic channel. The code prefix groups all instruction
 * verify findings under `verify-instructions`; finer codes can be added at
 * specific emit sites later without changing the public shape.
 */
function toDiagnostics(
  errors: string[],
  warnings: string[],
): Diagnostic[] {
  return [
    ...errors.map((message) =>
      diagError('verify-instructions', message, {
        fix: { kind: 'run', command: 'agentplan generate' },
      }),
    ),
    ...warnings.map((message) =>
      diagWarning('verify-instructions', message),
    ),
  ]
}

export { verify }
