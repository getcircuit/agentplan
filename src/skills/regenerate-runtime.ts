import fs from 'node:fs'
import path from 'node:path'

import { parseJsonc } from '../validation.ts'
import {
  applySkillOutputs,
  readLockOwnedArtifacts,
  readLockSkills,
} from '../apply.ts'
import { generateSkills } from './generate-skills.ts'
import type { SkillSources } from './skill-helpers.ts'
import type { Diagnostic } from '../diagnostics.ts'

/**
 * The slice of agentplan config skill generation reads. parseJsonc is the
 * boundary parse here, mirroring readJsonc elsewhere in the engine: the skill
 * generator re-validates the preference values and emits diagnostics for any
 * that do not fit the grammar, so this shape is a starting assumption, not a
 * trusted guarantee.
 */
type SkillConfigSlice = {
  extends?: string | string[]
  sources?: { skills?: SkillSources }
  skills?: Record<string, 'disabled' | 'enabled' | `file:${string}`>
}

/**
 * Regenerates the skill lock and runtime artifacts for a config, exactly as
 * `agentplan skills generate` does. The UI calls this after every config edit
 * so the on-disk runtime always matches the freshly written preferences;
 * without it the dashboard would report stale state.
 */
function regenerateSkillRuntime({ configPath }: { configPath: string }): {
  diagnostics: Diagnostic[]
} {
  const resolved = path.resolve(configPath)
  if (!fs.existsSync(resolved)) {
    throw new Error(`Config not found: ${resolved}`)
  }

  const config = parseJsonc<SkillConfigSlice>(fs.readFileSync(resolved, 'utf8'))
  const result = generateSkills({
    rootDir: path.dirname(resolved),
    sources: config.sources?.skills,
    skills: config.skills || {},
    extends: config.extends,
    previousLockSkills: readLockSkills(resolved),
    previousArtifacts: readLockOwnedArtifacts(resolved),
  })
  applySkillOutputs(resolved, result)

  return { diagnostics: result.diagnostics }
}

export { regenerateSkillRuntime }
