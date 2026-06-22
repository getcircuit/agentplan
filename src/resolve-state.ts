import fs from 'node:fs'
import path from 'node:path'

import { list, type ListResult } from './list.ts'
import { listSkills, type ListSkillsResult } from './skills/index.ts'
import { parseSkillFile } from './skills/skill-helpers.ts'
import { parse } from './vendor/jsonc-parser.mjs'
import { isRecord } from './validation.ts'

/**
 * Where a declaration comes from. `user` means it is in this workspace's own
 * agentplan.jsonc, so it can be edited or removed; `inherited` means it comes
 * from the `extends` chain, so it can only be suppressed. This generalizes to
 * any extends depth: anything not in the workspace's own file is inherited. The
 * UI gates actions on it.
 */
type Provenance = 'inherited' | 'user'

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
    mcp: ResolvedMcpServer[]
    sources: { skills: ResolvedSource[]; instructions: ResolvedSource[] }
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
  /** Provenance of the winning rule; null when no rule matched (default off). */
  provenance: Provenance | null
}

/** An agent gate keyed to its explicit config preference (or inherit when unset). */
type ResolvedTarget = {
  agentId: string
  state: 'disabled' | 'enabled' | 'inherit'
  /** Best-effort: whether the tool looks installed and its bridge is active. */
  active: boolean
  provenance: Provenance
}

/** One skillset bundle. `state` is the explicit preference, or `inherit` when unset. */
type ResolvedSkillset = {
  name: string
  state: 'disabled' | 'enabled' | 'inherit'
}

/** A declared MCP server, with where it materializes and whether it is yours to edit. */
type ResolvedMcpServer = {
  name: string
  type: 'local' | 'remote' | null
  enabled: boolean
  provenance: Provenance
  materializedTargets: string[]
}

/** A skill source root or instruction pattern, with its provenance. */
type ResolvedSource = {
  path: string
  provenance: Provenance
  exposure?: 'global' | 'scoped'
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

/** The user's own agentplan.jsonc (not the merged base+user), so its keys are user-declared. */
function readUserConfig(configPath: string): Record<string, unknown> {
  const resolved = path.resolve(configPath)
  if (!fs.existsSync(resolved)) return {}
  const config = parse(fs.readFileSync(resolved, 'utf8'))
  return isRecord(config) ? config : {}
}

/** Narrows a config section to a record, defaulting to empty. */
function recordAt(
  config: Record<string, unknown>,
  key: string,
): Record<string, unknown> {
  const value = config[key]
  return isRecord(value) ? value : {}
}

/** Resolves one skill: its description, skillsets, the rule that matched, and that rule's provenance. */
function resolveSkill(
  repoRoot: string,
  skill: ListSkillsResult['skills'][number],
  userSkillKeys: Set<string>,
): ResolvedSkill {
  const reason = parseReason(skill.matchedBy)
  const provenance: Provenance | null = reason
    ? userSkillKeys.has(reason.pattern)
      ? 'user'
      : 'inherited'
    : null
  const base: ResolvedSkill = {
    ...skill,
    description: null,
    skillsets: [],
    reason,
    provenance,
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
      provenance: (agentId in preferences ? 'user' : 'inherited') as Provenance,
    }
  })
}

/** Declared MCP servers from the resolved plan, tagged with provenance. */
function resolveMcpServers(
  instruction: ListResult | null,
  userMcp: Record<string, unknown>,
): ResolvedMcpServer[] {
  if (!instruction) return []
  return instruction.mcp.servers.map((server) => ({
    name: server.name,
    type: server.type ?? null,
    enabled: server.enabled,
    provenance: (server.name in userMcp ? 'user' : 'inherited') as Provenance,
    materializedTargets: server.materializedTargets,
  }))
}

/** Skill source roots (from the user config) and instruction patterns (already origin-tagged by list). */
function resolveSources(
  instruction: ListResult | null,
  userSources: Record<string, unknown>,
): { skills: ResolvedSource[]; instructions: ResolvedSource[] } {
  const instructions: ResolvedSource[] = (instruction?.sources ?? []).map(
    (source) => ({
      path: source.path,
      // list's origin uses `base` for the extended config; the UI-facing
      // provenance generalizes that to `inherited`.
      provenance: source.origin === 'user' ? 'user' : 'inherited',
    }),
  )

  const skillSources = recordAt(userSources, 'skills')
  const skills: ResolvedSource[] = []
  for (const exposure of ['global', 'scoped'] as const) {
    const roots = skillSources[exposure]
    if (!Array.isArray(roots)) continue
    for (const root of roots) {
      if (typeof root === 'string') {
        skills.push({ path: root, provenance: 'user', exposure })
      }
    }
  }
  return { skills, instructions }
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

  const userConfig = readUserConfig(configPath)
  const skillPreferences = recordAt(userConfig, 'skills')
  const targetPreferences = recordAt(userConfig, 'targets')
  const userMcp = recordAt(userConfig, 'mcp')
  const userSources = recordAt(userConfig, 'sources')
  const userSkillKeys = new Set(Object.keys(skillPreferences))

  const skills = (skillsPlan?.skills ?? []).map((skill) =>
    resolveSkill(repoRoot, skill, userSkillKeys),
  )

  return {
    config: {
      path: path.resolve(configPath),
      skills,
      targets: resolveTargets(instruction, targetPreferences),
      skillsets: resolveSkillsets(skills, skillPreferences),
      mcp: resolveMcpServers(instruction, userMcp),
      sources: resolveSources(instruction, userSources),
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
  type ResolvedMcpServer,
  type ResolvedSource,
  type Provenance,
}
