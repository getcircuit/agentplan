import fs from 'node:fs'

import { configContractDiagnostics, generate } from '../generate.ts'
import type { GenerateResult } from '../generate.ts'
import type { Diagnostic } from '../diagnostics.ts'
import { hasErrors } from '../diagnostics.ts'
import { siblingGeneratedPath } from '../paths.ts'
import { isRecord } from '../validation.ts'
import { emitDiagnostics } from '../format/diagnostics.ts'
import { doctorCustomAgents } from '../custom-agents/index.ts'
import { buildSurfaceInputs } from '../generate-workspace.ts'
import type { SkillGeneratorOptions } from '../skills/index.ts'

/**
 * Preloads the generated schema for the skills doctor. A missing file resolves
 * to null. A file that does not parse, or holds something other than an
 * object, resolves to undefined so the skills doctor reads it again and
 * reports it in its own diagnostics.
 */
export function readDoctorInputs(configPath: string): {
  preloadedSchema: Record<string, unknown> | null | undefined
} {
  return {
    preloadedSchema: tryReadJson(
      siblingGeneratedPath(configPath, 'schema.json'),
    ),
  }
}

/**
 * Returns the parsed object, null if the file is missing, or undefined when it
 * cannot be read as an object. Prints nothing, so `doctor --json` keeps stdout
 * and stderr machine-readable.
 */
function tryReadJson(
  filePath: string,
): Record<string, unknown> | null | undefined {
  if (!fs.existsSync(filePath)) return null
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(filePath, 'utf8'))

    return isRecord(parsed) ? parsed : undefined
  } catch {
    return undefined
  }
}

/**
 * Reports why generate would reject a config before planning, such as a
 * missing or rejected extends base, or a `harnesses` or `mcp` section that
 * does not resolve, and returns true so the calling command fails, as
 * generate does. Prints nothing and returns false when the config passes; a
 * truncated-extends warning alone is left to the command's own report.
 */
export function reportInvalidConfig(configPath: string): boolean {
  const diagnostics = configContractDiagnostics(configPath)

  if (!hasErrors(diagnostics)) return false
  emitDiagnostics(diagnostics)

  return true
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
 * the disabled-harness set, which a dry-run generate produces. A config that
 * cannot be read or generated (parse error, unknown key) yields no
 * custom-agents diagnostics and never throws, so doctor still renders its
 * combined report and the config doctor reports the underlying failure. Reads
 * custom-agent sources through the same shared assembler the generate path
 * uses.
 */
export function doctorCustomAgentsForConfig(configPath: string): {
  diagnostics: Diagnostic[]
} {
  let inputs: ReturnType<typeof buildSurfaceInputs>
  let result: GenerateResult

  try {
    inputs = buildSurfaceInputs(configPath)
    if (!inputs) return { diagnostics: [] }
    result = generate({ configPath, dryRun: true })
  } catch {
    return { diagnostics: [] }
  }

  return doctorCustomAgents({
    rootDir: inputs.rootDir,
    sources: inputs.customAgentsSources,
    extends: inputs.extends,
    enabledHarnesses: result.enabledHarnesses,
    previousArtifacts: inputs.previousArtifacts,
    rawCustomAgentsSource: inputs.customAgentsSources,
  })
}
