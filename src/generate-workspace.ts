import fs from 'node:fs'
import path from 'node:path'

import { generate, UserFacingError } from './generate.ts'
import { generateSkills } from './skills/index.ts'
import {
  applyGenerateOutputs,
  readLockOwnedArtifacts,
  readLockSkills,
  type ApplyResult,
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

    let skillOutputs = null
    if (fs.existsSync(resolved)) {
      const config = parseJsonc<SkillConfigSlice>(
        fs.readFileSync(resolved, 'utf8'),
      )
      skillOutputs = generateSkills({
        rootDir: path.dirname(resolved),
        sources: config.sources?.skills,
        skills: config.skills || {},
        extends: config.extends,
        previousLockSkills: readLockSkills(resolved),
        previousArtifacts: readLockOwnedArtifacts(resolved),
      })
    }

    const applied = applyGenerateOutputs({
      configPath: resolved,
      result,
      skillOutputs,
    })
    return { ok: true, changes: collectChanges(applied) }
  } catch (error) {
    if (error instanceof UserFacingError) {
      return { ok: false, error: error.message }
    }
    throw error
  }
}

export { generateWorkspace, type GenerateChange }
