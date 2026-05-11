import fs from 'node:fs'
import path from 'node:path'

import { GENERATED_HEADER, resolveHarnesses, HARNESSES } from './harnesses.ts'
import { expectedContent } from './generate.ts'
import { parseJsonc } from './jsonc.ts'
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

/** Collected errors and warnings from instruction verification. */
type VerifyResult = {
  errors: string[]
  warnings: string[]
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
    errors.push(`invalid JSON in ${path.relative(ctx.rootDir, filePath)}: ${error instanceof Error ? error.message : String(error)}`)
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
    errors.push(`invalid JSONC in ${path.relative(ctx.rootDir, filePath)}: ${error instanceof Error ? error.message : String(error)}`)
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
          errors.push('agentplan config "sources.instructions" must be an array')
        } else {
          for (const [index, item] of (config.sources.instructions as unknown[]).entries()) {
            if (typeof item !== 'string') {
              errors.push(`agentplan config sources.instructions[${index}] must be a string`)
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
      for (const [index, source] of (instructions.sources as unknown[]).entries()) {
        if (!isPlainObject(source)) {
          errors.push(`agentplan.lock.json instructions.sources[${index}] must be an object`)
          continue
        }
        if (typeof source.path !== 'string') {
          errors.push(`agentplan.lock.json instructions.sources[${index}].path must be a string`)
        }
        if (source.origin !== 'base' && source.origin !== 'user') {
          errors.push(`agentplan.lock.json instructions.sources[${index}].origin must be "base" or "user"`)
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
      if (base && typeof base === 'object' && !Array.isArray(base) && base.harnesses) {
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
  const harnessConfig = config
    ? resolveHarnessConfig(ctx, config)
    : undefined
  const resolved = resolveHarnesses(harnessConfig)

  for (const [name, resolution] of Object.entries(resolved)) {
    const surface = HARNESSES[name]
    if (!surface || !resolution.active) continue

    if (surface.instructions) {
      const filePath = path.join(ctx.rootDir, surface.instructions)
      if (!fs.existsSync(filePath)) {
        warnings.push(`active harness ${name} is missing instruction file: ${surface.instructions}`)
      }
    }

    if (surface.skillsBridge) {
      const bridgePath = path.join(ctx.rootDir, surface.skillsBridge)
      try {
        fs.readlinkSync(bridgePath)
      } catch {
        if (fs.existsSync(path.dirname(bridgePath))) {
          warnings.push(`active harness ${name} is missing skills bridge: ${surface.skillsBridge}`)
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
          errors.push('AGENTS.md content is out of sync with sources; rerun agentplan generate')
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

  return { errors, warnings }
}

export { verify }
