import fs from 'node:fs'
import path from 'node:path'

import { generate, UserFacingError } from './generate.ts'
import { generateSkills } from './skills/index.ts'
import {
  applyGenerateOutputs,
  applySkillOutputs,
  readLockOwnedArtifacts,
  readLockSkills,
  type ApplyResult,
  type SkillOutputs,
} from './apply.ts'
import { parseJsonc } from './validation.ts'
import type { SkillSources } from './skills/skill-helpers.ts'

/** One file Generate touched, for the UI's result summary. */
type GenerateChange = {
  path: string
  verb: 'written' | 'removed' | 'linked' | 'unlinked'
}

const OPERATION_VERB = {
  write: 'written',
  remove: 'removed',
  link: 'linked',
  unlink: 'unlinked',
} as const

/** Flattens the apply outcomes into the files that actually changed on disk. */
function collectChanges(applied: ApplyResult): GenerateChange[] {
  const changes: GenerateChange[] = []
  const outcomeGroups = [
    applied.mcpOutcomes,
    applied.harnessOutcomes,
    applied.skillOutcomes,
  ]
  for (const outcomes of outcomeGroups) {
    for (const outcome of outcomes) {
      if (outcome.result === 'applied') {
        changes.push({
          path: outcome.rootRelativePath,
          verb: OPERATION_VERB[outcome.operation],
        })
      }
    }
  }
  if (applied.agentsOutcome === 'updated') {
    changes.push({ path: 'AGENTS.md', verb: 'written' })
  }
  return changes
}

type SkillConfigSlice = {
  extends?: string | string[]
  sources?: { skills?: SkillSources }
  skills?: Record<string, 'disabled' | 'enabled' | `file:${string}`>
}

/**
 * Builds the skill surface outputs from the config on disk, or null when there
 * is no config to read. Shared by the full and skills-only generate paths so
 * both resolve skills identically.
 */
function buildSkillOutputs(resolved: string): SkillOutputs | null {
  if (!fs.existsSync(resolved)) return null
  const config = parseJsonc<SkillConfigSlice>(fs.readFileSync(resolved, 'utf8'))
  return generateSkills({
    rootDir: path.dirname(resolved),
    sources: config.sources?.skills,
    skills: config.skills || {},
    extends: config.extends,
    previousLockSkills: readLockSkills(resolved),
    previousArtifacts: readLockOwnedArtifacts(resolved),
  })
}

/**
 * Runs the full `agentplan generate`: instruction, MCP, harness, and skill
 * surfaces, then applies them. The same side-effecting core the CLI runs, so a
 * "Generate" button in the UI materializes exactly what the command would.
 * Returns a UserFacingError message rather than throwing it, so a frontend can
 * surface it; programmer errors still throw.
 */
function generateWorkspace({
  configPath,
}: {
  configPath: string
}): { ok: true; changes: GenerateChange[] } | { ok: false; error: string } {
  const resolved = path.resolve(configPath)
  try {
    const result = generate({ configPath: resolved })
    const applied = applyGenerateOutputs({
      configPath: resolved,
      result,
      skillOutputs: buildSkillOutputs(resolved),
    })
    return { ok: true, changes: collectChanges(applied) }
  } catch (error) {
    if (error instanceof UserFacingError) {
      return { ok: false, error: error.message }
    }
    throw error
  }
}

/**
 * Regenerates only the skill surface (runtime symlinks, skills lock, schema),
 * leaving AGENTS.md, MCP files, and harness bridges untouched. Toggling a skill
 * preference or a skill source cannot change any of those, so a full generate
 * would only churn files and slow the round-trip. Same return shape as
 * `generateWorkspace` so callers stay uniform.
 */
function generateSkillsWorkspace({
  configPath,
}: {
  configPath: string
}): { ok: true; changes: GenerateChange[] } | { ok: false; error: string } {
  const resolved = path.resolve(configPath)
  try {
    const skillOutputs = buildSkillOutputs(resolved)
    if (skillOutputs) applySkillOutputs(resolved, skillOutputs)
    // applySkillOutputs writes in place without reporting per-file outcomes;
    // config-edit mutations do not surface a change summary, so an empty list
    // is honest here. Generate (the button) still uses the full path above.
    return { ok: true, changes: [] }
  } catch (error) {
    if (error instanceof UserFacingError) {
      return { ok: false, error: error.message }
    }
    throw error
  }
}

export { generateWorkspace, generateSkillsWorkspace, type GenerateChange }
