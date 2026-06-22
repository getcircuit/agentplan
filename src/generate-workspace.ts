import fs from 'node:fs'
import path from 'node:path'

import { generate, UserFacingError } from './generate.ts'
import { generateSkills } from './skills/index.ts'
import {
  applyGenerateOutputs,
  readLockOwnedArtifacts,
  readLockSkills,
} from './apply.ts'
import { parseJsonc } from './validation.ts'
import type { SkillSources } from './skills/skill-helpers.ts'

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
}): { ok: true } | { ok: false; error: string } {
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

    applyGenerateOutputs({ configPath: resolved, result, skillOutputs })
    return { ok: true }
  } catch (error) {
    if (error instanceof UserFacingError) {
      return { ok: false, error: error.message }
    }
    throw error
  }
}

export { generateWorkspace }
