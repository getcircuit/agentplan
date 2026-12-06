import { configContractDiagnostics } from '../generate.ts'
import { hasErrors } from '../diagnostics.ts'
import { emitDiagnostics } from '../format/diagnostics.ts'
import { buildSurfaceInputs } from '../generate-workspace.ts'
import type { SkillGeneratorOptions } from '../skills/generate-skills.ts'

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
