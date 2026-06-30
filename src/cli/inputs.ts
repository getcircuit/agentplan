import fs from 'node:fs'
import path from 'node:path'

import { generate } from '../generate.ts'
import type { GenerateResult, UserConfig } from '../generate.ts'
import type { Diagnostic } from '../diagnostics.ts'
import { warning as diagWarning } from '../diagnostics.ts'
import { parseJsonc } from '../validation.ts'
import { siblingGeneratedPath } from '../paths.ts'
import { emitDiagnostics } from '../format/diagnostics.ts'
import { doctorCustomAgents } from '../custom-agents/index.ts'
import { buildSurfaceInputs } from '../generate-workspace.ts'
import type { SkillGeneratorOptions } from '../skills/index.ts'

/** Reads and parses the agentplan config, or returns null when the file is missing. */
export function readAgentplanConfig(configPath: string): UserConfig | null {
  if (!fs.existsSync(configPath)) return null
  return parseJsonc<UserConfig>(fs.readFileSync(configPath, 'utf8'))
}

/** Preloads config, schema, and lock artifacts for doctor commands. Missing files resolve to null; parse failures resolve to undefined so the verifier reads and reports them. */
export function readDoctorInputs(configPath: string): {
  preloadedConfig: Record<string, unknown> | null | undefined
  preloadedSchema: Record<string, unknown> | null | undefined
  preloadedLock: Record<string, unknown> | null | undefined
} {
  const schemaPath = siblingGeneratedPath(configPath, 'schema.json')
  const lockPath = siblingGeneratedPath(configPath, 'lock.json')

  return {
    preloadedConfig: tryReadJsonc(configPath),
    preloadedSchema: tryReadJson(schemaPath),
    preloadedLock: tryReadJson(lockPath),
  }
}

/** Returns parsed content, null if the file is missing, or undefined if parsing fails. */
function tryReadJsonc(
  filePath: string,
): Record<string, unknown> | null | undefined {
  if (!fs.existsSync(filePath)) return null
  try {
    return parseJsonc<Record<string, unknown>>(
      fs.readFileSync(filePath, 'utf8'),
    )
  } catch (error) {
    emitDiagnostics([
      diagWarning(
        'cli-config-read-failed',
        `Failed to parse ${path.basename(filePath)}`,
        {
          detail: error instanceof Error ? error.message : String(error),
          source: filePath,
        },
      ),
    ])

    return undefined
  }
}

/** Returns parsed content, null if the file is missing, or undefined if parsing fails. */
function tryReadJson(
  filePath: string,
): Record<string, unknown> | null | undefined {
  if (!fs.existsSync(filePath)) return null
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'))
  } catch (error) {
    emitDiagnostics([
      diagWarning(
        'cli-config-read-failed',
        `Failed to parse ${path.basename(filePath)}`,
        {
          detail: error instanceof Error ? error.message : String(error),
          source: filePath,
        },
      ),
    ])

    return undefined
  }
}

/**
 * Builds typed skill generator options from the agentplan config. A thin
 * wrapper over the engine's shared surface-input assembler so the skills
 * subcommand (generate, sources) reads config exactly as the full generate
 * does. Returns null when there is no config to read.
 */
export function buildSkillGeneratorOptions(
  configPath: string,
  overrides?: { dryRun?: boolean },
): SkillGeneratorOptions | null {
  return buildSurfaceInputs(configPath, overrides)?.skillOptions ?? null
}

/**
 * Runs the custom-agents doctor for a config path. It needs host detection and
 * the disabled-target set, which a dry-run generate produces; a config that
 * cannot generate (parse error) yields no custom-agents diagnostics, leaving the
 * instruction doctor to report the underlying failure. Reads custom-agent
 * sources through the same shared assembler the generate path uses.
 */
export function doctorCustomAgentsForConfig(configPath: string): {
  diagnostics: Diagnostic[]
} {
  const inputs = buildSurfaceInputs(configPath)

  if (!inputs) return { diagnostics: [] }
  let result: GenerateResult

  try {
    result = generate({ configPath, dryRun: true })
  } catch {
    return { diagnostics: [] }
  }

  return doctorCustomAgents({
    rootDir: inputs.rootDir,
    sources: inputs.customAgentsSources,
    extends: inputs.extends,
    enabledTargets: result.enabledTargets,
    previousArtifacts: inputs.previousArtifacts,
    rawCustomAgentsSource: inputs.customAgentsSources,
  })
}
