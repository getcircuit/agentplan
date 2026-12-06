import fs from 'node:fs'

import { doctor, doctorConfig, doctorSkillsLock } from './doctor.ts'
import { doctorSkills } from './skills/doctor-skills.ts'
import { doctorCustomAgents } from './custom-agents/doctor-custom-agents.ts'
import { generate } from './generate.ts'
import type { GenerateResult } from './generate.ts'
import { buildSurfaceInputs } from './surface-inputs.ts'
import type { SurfaceInputs } from './surface-inputs.ts'
import type { Diagnostic } from './diagnostics.ts'
import { readLock } from './lock.ts'
import { siblingGeneratedPath } from './paths.ts'
import { isRecord } from './validation.ts'
import { findingsBeforeTakeover, isLock1x } from './upgrade-from-1x/lock-1x.ts'

/** The findings of a doctor run, in the order each surface reported them. */
type DoctorWorkspaceResult = {
  diagnostics: Diagnostic[]
}

/**
 * Runs `agentplan doctor`: the config, instruction, MCP and lock checks, then
 * the skills and custom-agent checks, as one list of findings.
 *
 * While a 1.x lock is still in place, only the findings that matter before
 * generate takes it over are kept, because generate rebuilds the rest.
 * Reads only; never writes.
 */
function doctorWorkspace(configPath: string): DoctorWorkspaceResult {
  const diagnostics = [
    ...doctor({ configPath }).diagnostics,
    ...doctorSkills({
      configPath,
      preloadedSchema: readGeneratedSchema(configPath),
    }).diagnostics,
    ...doctorCustomAgentsForConfig(configPath).diagnostics,
  ]
  const lock = readLock(siblingGeneratedPath(configPath, 'lock.json'))

  if (lock.status === 'older-version' && isLock1x(lock.document)) {
    return { diagnostics: findingsBeforeTakeover(diagnostics) }
  }

  return { diagnostics }
}

/**
 * Runs `agentplan skills doctor`: the config check, the skills lock check and
 * the skills checks. The config is checked once, by doctor's config check, as
 * in {@link doctorWorkspace}. Reads only; never writes.
 */
function doctorSkillsWorkspace(configPath: string): DoctorWorkspaceResult {
  return {
    diagnostics: [
      ...doctorConfig(configPath).diagnostics,
      ...doctorSkillsLock(configPath).diagnostics,
      ...doctorSkills({
        configPath,
        preloadedSchema: readGeneratedSchema(configPath),
      }).diagnostics,
    ],
  }
}

/**
 * Reads the generated schema for the skills doctor. A missing file resolves to
 * null, so the skills doctor skips its schema checks. A file that does not
 * parse, or holds something other than an object, resolves to undefined, so
 * the skills doctor reads it again and reports it in its own diagnostics.
 */
function readGeneratedSchema(
  configPath: string,
): Record<string, unknown> | null | undefined {
  const schemaPath = siblingGeneratedPath(configPath, 'schema.json')

  if (!fs.existsSync(schemaPath)) return null
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(schemaPath, 'utf8'))

    return isRecord(parsed) ? parsed : undefined
  } catch {
    return undefined
  }
}

/**
 * Runs the custom-agents doctor for a config path. It needs host detection and
 * the disabled-harness set, which a dry-run generate produces. A config that
 * cannot be read or generated (parse error, unknown key) yields no
 * custom-agent findings and never throws, so doctor still renders its
 * combined report and the config check reports the underlying failure.
 */
function doctorCustomAgentsForConfig(
  configPath: string,
): DoctorWorkspaceResult {
  let inputs: SurfaceInputs | null
  let result: GenerateResult

  try {
    inputs = buildSurfaceInputs(configPath)
    if (!inputs) return { diagnostics: [] }
    result = generate({
      configPath,
      dryRun: true,
      userConfigSnapshot: {
        exists: true,
        config: inputs.config,
        inherited: inputs.inherited,
      },
    })
  } catch {
    return { diagnostics: [] }
  }

  return doctorCustomAgents({
    rootDir: inputs.rootDir,
    sources: inputs.customAgentsSources,
    inherited: inputs.inherited.layer,
    enabledHarnesses: result.enabledHarnesses,
    previousArtifacts: inputs.previousArtifacts,
    rawCustomAgentsSource: inputs.customAgentsSources,
  })
}

export { doctorSkillsWorkspace, doctorWorkspace }
export type { DoctorWorkspaceResult }
