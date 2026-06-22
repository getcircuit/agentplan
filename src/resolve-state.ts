import fs from 'node:fs'
import path from 'node:path'

import { list, type ListResult } from './list.ts'
import { listSkills, type ListSkillsResult } from './skills/index.ts'
import { parseSkillFile } from './skills/skill-helpers.ts'
import { parse } from './vendor/jsonc-parser.mjs'
import { isRecord } from './validation.ts'

/**
 * One read-only view of an agentplan workspace, split by the authority of each
 * section so a consumer never mistakes a best-effort signal for the truth:
 *
 * - `config`    what agentplan.jsonc declares (authoritative user intent)
 * - `plan`      what generation would resolve to (skills sync status)
 * - `disk`      the current state of managed artifacts (what is materialized)
 * - `environment` best-effort host detection (which tools look installed)
 *
 * The CLI's `list`/`doctor` and the web UI both render this; the UI never reads
 * config files of its own.
 */
type ResolvedState = {
  config: {
    path: string
    skills: ResolvedSkill[]
    targets: ResolvedTarget[]
    skillsets: ResolvedSkillset[]
  }
  plan: {
    skills: ListSkillsResult | null
  }
  disk: {
    mcp: ListResult['mcp'] | null
    harnesses: ListResult['harnesses']
  }
  environment: {
    agents: ListResult['universalAgents']
  }
}

/** A skill plus its authored description and the preference rule that resolved it. */
type ResolvedSkill = ListSkillsResult['skills'][number] & {
  description: string | null
  skillsets: string[]
  /** The matching preference rule, or null when nothing matched (default off). */
  reason: { pattern: string; via: string } | null
}

/** An agent gate keyed to its explicit config preference (or inherit when unset). */
type ResolvedTarget = {
  agentId: string
  state: 'disabled' | 'enabled' | 'inherit'
  /** Best-effort: whether the tool looks installed and its bridge is active. */
  active: boolean
}

/** One skillset bundle. `state` is the explicit preference, or `inherit` when unset. */
type ResolvedSkillset = {
  name: string
  state: 'disabled' | 'enabled' | 'inherit'
}

/** Parses a lock `matchedBy` value (`manifest:frontend:*`) into its rule and origin. */
function parseReason(
  matchedBy: unknown,
): { pattern: string; via: string } | null {
  if (typeof matchedBy !== 'string' || matchedBy === '') return null
  const separator = matchedBy.indexOf(':')
  if (separator === -1) return { pattern: matchedBy, via: '' }
  return {
    via: matchedBy.slice(0, separator),
    pattern: matchedBy.slice(separator + 1),
  }
}

/** Reads a top-level preference map (skills or targets) from the config, tolerating absence. */
function readPreferenceMap(
  configPath: string,
  key: 'skills' | 'targets',
): Record<string, unknown> {
  const resolved = path.resolve(configPath)
  if (!fs.existsSync(resolved)) return {}
  const config = parse(fs.readFileSync(resolved, 'utf8'))
  if (!isRecord(config) || !isRecord(config[key])) return {}
  return config[key]
}

/** Reads a skill's authored description and skillsets from its source SKILL.md, tolerating absence. */
function resolveSkill(
  repoRoot: string,
  skill: ListSkillsResult['skills'][number],
): ResolvedSkill {
  const base: ResolvedSkill = {
    ...skill,
    description: null,
    skillsets: [],
    reason: parseReason(skill.matchedBy),
  }
  if (typeof skill.sourcePath !== 'string') return base
  const skillFile = path.join(repoRoot, skill.sourcePath, 'SKILL.md')
  try {
    const parsed = parseSkillFile(fs.readFileSync(skillFile, 'utf8'))
    return {
      ...base,
      description: parsed.description,
      skillsets: parsed.skillsets,
    }
  } catch {
    return base
  }
}

/** Reads the skills inventory, tolerating a missing or unreadable lock. */
function resolveSkillsPlan(configPath: string): ListSkillsResult | null {
  try {
    return listSkills({ configPath })
  } catch {
    return null
  }
}

/** Every known agent gate, keyed to its explicit config preference and best-effort active state. */
function resolveTargets(
  instruction: ListResult | null,
  preferences: Record<string, unknown>,
): ResolvedTarget[] {
  if (!instruction) return []
  const activeById = new Map<string, boolean>()
  for (const [agentId, harness] of Object.entries(instruction.harnesses)) {
    activeById.set(agentId, harness.active)
  }
  for (const agent of instruction.universalAgents) {
    activeById.set(agent.id, agent.detected)
  }
  return [...activeById.entries()].map(([agentId, active]) => {
    const value = preferences[agentId]
    return {
      agentId,
      state: value === 'enabled' || value === 'disabled' ? value : 'inherit',
      active,
    }
  })
}

/** Skillset bundles discovered from skill frontmatter, with their explicit preference or inherit. */
function resolveSkillsets(
  skills: ResolvedSkill[],
  preferences: Record<string, unknown>,
): ResolvedSkillset[] {
  const names = new Set<string>()
  for (const skill of skills)
    for (const name of skill.skillsets) names.add(name)
  for (const key of Object.keys(preferences)) {
    if (key.startsWith('skillset:')) names.add(key.slice('skillset:'.length))
  }
  return [...names].sort().map((name) => {
    const value = preferences[`skillset:${name}`]
    return {
      name,
      state: value === 'enabled' || value === 'disabled' ? value : 'inherit',
    }
  })
}

/** Composes the authority-tiered read state from the existing projections plus the config. */
function resolveState({ configPath }: { configPath: string }): ResolvedState {
  const instruction = list({ configPath }) ?? null
  const skillsPlan = resolveSkillsPlan(configPath)
  const repoRoot = path.dirname(path.resolve(configPath))
  const skills = (skillsPlan?.skills ?? []).map((skill) =>
    resolveSkill(repoRoot, skill),
  )
  const skillPreferences = readPreferenceMap(configPath, 'skills')
  const targetPreferences = readPreferenceMap(configPath, 'targets')

  return {
    config: {
      path: path.resolve(configPath),
      skills,
      targets: resolveTargets(instruction, targetPreferences),
      skillsets: resolveSkillsets(skills, skillPreferences),
    },
    plan: { skills: skillsPlan },
    disk: {
      mcp: instruction?.mcp ?? null,
      harnesses: instruction?.harnesses ?? {},
    },
    environment: { agents: instruction?.universalAgents ?? [] },
  }
}

export {
  resolveState,
  type ResolvedState,
  type ResolvedSkill,
  type ResolvedTarget,
  type ResolvedSkillset,
}
