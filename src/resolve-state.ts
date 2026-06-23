import fs from 'node:fs'
import path from 'node:path'

import { agentLabel } from './agents/index.ts'
import {
  type ConfigLayer,
  configLayer,
  loadInheritedConfig,
} from './declared-config.ts'
import { list, type ListResult } from './list.ts'
import { listSkills, type ListSkillsResult } from './skills/index.ts'
import {
  classifyPreferenceKey,
  parseSkillFile,
  resolveSourcePath,
  ruleKeyLabel,
  type RuleKind,
} from './skills/skill-helpers.ts'
import { resolveMcpConfig } from './mcp/config.ts'
import { type McpServer } from './mcp/validator.ts'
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
 * The web UI renders this and never reads config files of its own. It is a
 * tolerant read projection layered over the same declared-config reader and MCP
 * merge that generation uses, so the two never diverge; it is deliberately not
 * the validator (generation must reject a bad config; the UI must display it).
 */
type ResolvedState = {
  config: {
    path: string
    skills: ResolvedSkill[]
    targets: ResolvedTarget[]
    skillsets: ResolvedSkillset[]
    mcp: ResolvedMcpServer[]
    sources: { skills: ResolvedSource[]; instructions: ResolvedSource[] }
    /**
     * The merged skill preference rules (global `*`, namespace `ns:*`, `source:`,
     * `skillset:`, and exact keys), each with provenance. The UI reads this to
     * show group-rule state and the user's override set, and to drive bulk
     * enable/disable (write a wildcard rule) and reset-to-default (unset a rule).
     */
    preferences: ResolvedPreference[]
    /**
     * The state each group key falls back to with its own rule removed, so the
     * UI can write group rules minimally without re-deriving the cascade.
     */
    groupAmbients: Record<string, 'enabled' | 'disabled'>
  }
  plan: {
    skills: ListSkillsResult | null
  }
  disk: {
    mcp: ListResult['mcp'] | null
    harnesses: ListResult['harnesses']
  }
  environment: {
    agents: ResolvedUniversalAgent[]
  }
}

/** A natively-supported agent (reads AGENTS.md directly, no bridge), with its display name. */
type ResolvedUniversalAgent = {
  id: string
  label: string
  detected: boolean
}

/** A skill plus its authored description and the preference rule that resolved it. */
type ResolvedSkill = ListSkillsResult['skills'][number] & {
  description: string | null
  skillsets: string[]
  /**
   * The authoritative sourceOwner-derived namespace. The lock carries it (the
   * same one `source` is minted from); older locks may lack it, so we fall back
   * to the namespace half of `source`. The UI groups by this rather than
   * re-splitting `source` itself.
   */
  namespace: string
  /** The matching preference rule, or null when nothing matched (default off). */
  reason: { pattern: string; via: string; kind: RuleKind; label: string } | null
  /** Provenance of the winning rule; null when no rule matched (default off). */
  provenance: Provenance | null
  /**
   * The configured skill source root this skill was discovered under (its `path`,
   * literal or glob), or null when no declared root claims it. The UI reads this
   * to list a root's members instead of re-deriving membership from `sourcePath`.
   */
  sourceRoot: string | null
}

/** An agent gate keyed to its explicit config preference (or inherit when unset). */
type ResolvedTarget = {
  agentId: string
  /** Human-facing harness name (`claudeCode` renders as "Claude Code"). */
  label: string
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

/**
 * One merged skill preference rule. `key` is the raw preference key (`*`,
 * `frontend:*`, `source:./skills`, `skillset:x`, or an exact skill key). A
 * `file:` pin reads as `enabled`. `provenance` is `user` when the key is in this
 * workspace's own file.
 */
type ResolvedPreference = {
  key: string
  state: 'disabled' | 'enabled'
  provenance: Provenance
  kind: RuleKind
}

/**
 * A declared MCP server, with where it materializes, whether it is yours to
 * edit, and its non-secret connection fields so an editor can pre-fill them.
 *
 * Secret values (env values, header values) are never included; only their
 * KEYS are, so the UI can show that a server reads `GITHUB_TOKEN` without ever
 * carrying its value. This preserves the list/lock/resolveState secret-safety
 * invariant.
 */
type ResolvedMcpServer = {
  name: string
  type: 'local' | 'remote' | null
  enabled: boolean
  provenance: Provenance
  materializedTargets: string[]
  /** Local transport, non-secret. */
  command?: string
  args?: string[]
  cwd?: string
  /** Names (never values) of the environment variables a local server reads. */
  envKeys?: string[]
  /** Remote transport, non-secret. */
  url?: string
  /** Names (never values) of the headers a remote server sends. */
  headerKeys?: string[]
  /** Whether a remote server is configured with OAuth. */
  oauth?: boolean
}

/**
 * A skill source root or an instruction pattern, with its provenance and how it
 * resolved. The UI shows every declared source, even one that resolves to
 * nothing, so a typo'd path or a glob matching no files is visible rather than
 * silently dropped.
 */
type ResolvedSource = {
  path: string
  provenance: Provenance
  /** Skill sources only: `global` links the skill directly, `scoped` namespaces it. */
  exposure?: 'global' | 'scoped'
  /** Skill sources only: whether `path` is a glob, decided once in core so the UI never re-tests it. */
  isGlob?: boolean
  /**
   * Skill sources only: the workspace-relative directories this root resolves to.
   * A literal root resolves to itself (or nothing when missing); a glob resolves
   * to every directory it matches, so the UI can show coverage and drill into the
   * matches. Empty means nothing on disk.
   */
  matched?: string[]
  /**
   * Instruction sources only. `files` are what this pattern contributes to
   * AGENTS.md (empty when it contributes nothing). `matched` are all files it
   * matches on disk: for a glob it can exceed `files` (the extras were claimed
   * by an earlier pattern), which `covered` flags. A literal matches only itself
   * so `matched` equals `files` and the UI never drills into it. `resolution` is
   * the single verdict the badge renders, decided in core so the UI never
   * re-derives it from the booleans. `contents` maps each matched file to its
   * text (capped) for read-only display.
   */
  match?: {
    files: string[]
    isGlob: boolean
    covered: boolean
    matched: string[]
    resolution: InstructionResolution
    contents: Record<string, string>
  }
}

/** The single verdict a declared instruction pattern resolves to, rendered by the UI as one badge. */
type InstructionResolution =
  | 'files'
  | 'covered'
  | 'matches-nothing'
  | 'not-found'

/** Parses a lock `matchedBy` value (`manifest:frontend:*`) into its rule, origin, and the rule's cascade kind. */
function parseReason(
  matchedBy: unknown,
): { pattern: string; via: string; kind: RuleKind; label: string } | null {
  if (typeof matchedBy !== 'string' || matchedBy === '') return null
  const separator = matchedBy.indexOf(':')
  if (separator === -1) {
    return {
      pattern: matchedBy,
      via: '',
      kind: classifyPreferenceKey(matchedBy),
      label: ruleKeyLabel(matchedBy),
    }
  }
  const pattern = matchedBy.slice(separator + 1)
  return {
    via: matchedBy.slice(0, separator),
    pattern,
    kind: classifyPreferenceKey(pattern),
    label: ruleKeyLabel(pattern),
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
    namespace: skill.namespace ?? (skill.source ?? '').split(':')[0] ?? '',
    reason,
    provenance,
    // Tagged after the skill sources resolve (resolveState), since membership
    // needs the resolved root dirs, which this per-skill pass does not have.
    sourceRoot: null,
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
      label: agentLabel(agentId),
      state: value === 'enabled' || value === 'disabled' ? value : 'inherit',
      active,
      provenance: (agentId in preferences ? 'user' : 'inherited') as Provenance,
    }
  })
}

/**
 * The non-secret connection fields of a server definition, shaped for the
 * editor to pre-fill. Env and header VALUES are deliberately omitted; only
 * their keys are surfaced, so a server's secrets never enter the read state.
 */
function nonSecretDef(def: McpServer | undefined): Partial<ResolvedMcpServer> {
  if (!def) return {}
  if (def.type === 'local') {
    return {
      command: def.command,
      args: def.args,
      cwd: def.cwd,
      envKeys: def.env ? Object.keys(def.env) : undefined,
    }
  }
  if (def.type === 'remote') {
    return {
      url: def.url,
      headerKeys: def.headers ? Object.keys(def.headers) : undefined,
      oauth: def.oauth ? true : undefined,
    }
  }
  return {}
}

/**
 * Declared MCP servers, tagged with provenance and enriched with each merged
 * definition's non-secret fields. The merged config (base+user) is the declared
 * set, so a server shows even before its first generate materializes anything;
 * materialization is joined from the lock when one exists. `definitions` is null
 * only when the config failed to resolve, in which case the function degrades to
 * whatever the lock recorded, without connection details.
 */
function resolveMcpServers(
  instruction: ListResult | null,
  userMcp: Record<string, unknown>,
  definitions: Record<string, McpServer> | null,
): ResolvedMcpServer[] {
  const materializedByName = new Map(
    (instruction?.mcp.servers ?? []).map((server) => [
      server.name,
      server.materializedTargets,
    ]),
  )
  const provenanceOf = (name: string): Provenance =>
    name in userMcp ? 'user' : 'inherited'

  if (definitions) {
    return Object.entries(definitions)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([name, def]) => ({
        name,
        type: def.type ?? null,
        enabled: def.enabled,
        provenance: provenanceOf(name),
        materializedTargets: materializedByName.get(name) ?? [],
        ...nonSecretDef(def),
      }))
  }

  return (instruction?.mcp.servers ?? []).map((server) => ({
    name: server.name,
    type: server.type ?? null,
    enabled: server.enabled,
    provenance: provenanceOf(server.name),
    materializedTargets: server.materializedTargets,
  }))
}

/** Every real file a glob pattern matches on disk, in sorted order, ignoring dedup. */
function globMatchedFiles(repoRoot: string, pattern: string): string[] {
  const patternDir = path.dirname(pattern)
  const dir = path.resolve(repoRoot, patternDir)
  const fileGlob = path.basename(pattern)
  const regex = new RegExp(
    `^${fileGlob.split('*').map(escapeRegExp).join('.*')}$`,
  )
  try {
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && regex.test(entry.name))
      .map((entry) =>
        patternDir === '.' ? entry.name : `${patternDir}/${entry.name}`,
      )
      .sort((a, b) => a.localeCompare(b))
  } catch {
    return []
  }
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** A read cap so a large or binary instruction file cannot bloat the projection. */
const MAX_INSTRUCTION_CHARS = 64 * 1024

/**
 * The text of each matched instruction file, for read-only display in the UI.
 * Capped per file; unreadable files are omitted (the UI just shows no body).
 */
function instructionContents(
  repoRoot: string,
  files: string[],
): Record<string, string> {
  const out: Record<string, string> = {}
  for (const file of files) {
    try {
      const text = fs.readFileSync(path.resolve(repoRoot, file), 'utf8')
      out[file] =
        text.length > MAX_INSTRUCTION_CHARS
          ? `${text.slice(0, MAX_INSTRUCTION_CHARS)}\n\n... (truncated)`
          : text
    } catch {
      continue
    }
  }
  return out
}

/**
 * How a declared instruction pattern resolves. `files` are what it contributes
 * to AGENTS.md (from the lock, post-dedup). `matched` are all files it matches
 * on disk: for a glob this can exceed `files` when an earlier pattern already
 * claimed some, which is what `covered` flags. A literal matches only itself, so
 * `matched` equals `files` and the UI never offers a drill-down on it.
 */
function instructionResolution(match: {
  files: string[]
  isGlob: boolean
  covered: boolean
}): InstructionResolution {
  if (match.files.length > 0) return 'files'
  if (match.covered) return 'covered'
  return match.isGlob ? 'matches-nothing' : 'not-found'
}

function instructionMatch(
  pattern: string,
  resolved: ListResult['sources'],
  repoRoot: string,
): {
  files: string[]
  isGlob: boolean
  covered: boolean
  matched: string[]
  resolution: InstructionResolution
  contents: Record<string, string>
} {
  const isGlob = pattern.includes('*')
  const files = resolved
    .filter((source) =>
      isGlob
        ? source.matchedBy === pattern
        : !source.matchedBy && source.path === pattern,
    )
    .map((source) => source.path)
  const matched = isGlob ? globMatchedFiles(repoRoot, pattern) : files
  const covered = isGlob && files.length === 0 && matched.length > 0
  return {
    files,
    isGlob,
    covered,
    matched,
    resolution: instructionResolution({ files, isGlob, covered }),
    contents: instructionContents(repoRoot, matched),
  }
}

/**
 * Every declared source, inherited and user, so the UI can show all of them.
 * Instruction patterns carry the files they matched (empty when they match
 * nothing); skill roots carry whether the directory exists. Order is inherited
 * first, then user, which is also the order they compose AGENTS.md.
 */
function resolveSources(
  instruction: ListResult | null,
  user: ConfigLayer,
  inherited: ConfigLayer,
  repoRoot: string,
): { skills: ResolvedSource[]; instructions: ResolvedSource[] } {
  const resolved = instruction?.sources ?? []

  const userInstructionSet = new Set(user.instructions)
  const instructions: ResolvedSource[] = [
    ...new Set([...inherited.instructions, ...user.instructions]),
  ].map((pattern) => ({
    path: pattern,
    provenance: userInstructionSet.has(pattern) ? 'user' : 'inherited',
    match: instructionMatch(pattern, resolved, repoRoot),
  }))

  const skills: ResolvedSource[] = []
  for (const exposure of ['global', 'scoped'] as const) {
    const userRootSet = new Set(user.skillSources[exposure])
    const roots = new Set([
      ...inherited.skillSources[exposure],
      ...user.skillSources[exposure],
    ])
    for (const root of roots) {
      skills.push({
        path: root,
        provenance: userRootSet.has(root) ? 'user' : 'inherited',
        exposure,
        isGlob: root.includes('*'),
        // The engine's own resolver, so a glob like `*/.agents/skills` reports the
        // directories it actually matches (workspace-relative, sorted) rather than
        // being judged against the literal star path. Empty means nothing on disk.
        matched: resolveSourcePath({ rootDir: repoRoot }, root)
          .map((dir) => path.relative(repoRoot, dir))
          .sort((left, right) => left.localeCompare(right)),
      })
    }
  }
  return { skills, instructions }
}

/**
 * The configured skill source root a skill sits under, or null when none claims
 * it. A skill belongs to a root when its `sourcePath` is one of the root's
 * matched dirs or sits under one. When several roots match (overlapping literal
 * and glob roots), the most specific wins: the one with the longest matched dir.
 * Both `sourcePath` and the matched dirs are workspace-relative, so this is a
 * plain prefix test that stays glob-aware via the resolved dirs.
 */
function sourceRootFor(
  sourcePath: string,
  skillSources: ResolvedSource[],
): string | null {
  let bestRoot: string | null = null
  let bestDirLength = -1
  for (const source of skillSources) {
    for (const dir of source.matched ?? []) {
      const belongs = sourcePath === dir || sourcePath.startsWith(dir + '/')
      if (belongs && dir.length > bestDirLength) {
        bestRoot = source.path
        bestDirLength = dir.length
      }
    }
  }
  return bestRoot
}

/**
 * The merged skill preference rules (inherited then user, user winning per key),
 * each tagged with provenance. A `file:` pin resolves to `enabled`. Keeps the
 * raw key so the UI can classify it (`*`, `ns:*`, `source:`, `skillset:`, exact).
 */
function resolvePreferences(
  inherited: Record<string, unknown>,
  user: Record<string, unknown>,
): ResolvedPreference[] {
  const keys = new Set([...Object.keys(inherited), ...Object.keys(user)])
  const out: ResolvedPreference[] = []
  for (const key of keys) {
    const provenance: Provenance = key in user ? 'user' : 'inherited'
    const raw = key in user ? user[key] : inherited[key]
    // Anything that is not the literal "disabled" enables the skill: "enabled"
    // and any `file:<path>` pin both mean on.
    const state = raw === 'disabled' ? 'disabled' : 'enabled'
    out.push({ key, state, provenance, kind: classifyPreferenceKey(key) })
  }
  return out.sort((a, b) => a.key.localeCompare(b.key))
}

/**
 * The state each group key falls back to with its own rule removed, so the UI
 * can write group rules minimally without re-deriving the cascade. For each
 * group key the ambient is the winning rule among the keys STRICTLY BELOW it:
 *
 * - A namespace group `<ns>:*` (tier 2) sits above the global default (`*`,
 *   tier 0) and any `source:<root>` rule (tier 1) whose root owns that namespace
 *   (some skill has that namespace and source root). A matching `source:` rule
 *   beats `*`, so the ambient is that source rule's state, else the global
 *   default, else `'disabled'`.
 * - A source-root group `source:<root>` (tier 1) has only the global default
 *   below it, so its ambient is the global default's state, else `'disabled'`.
 *
 * Higher tiers (cross-cutting, skillset, exact) are at or above the group tiers
 * and are member-level, so they are correctly not part of a group's ambient.
 */
function groupAmbients(
  preferences: Array<Pick<ResolvedPreference, 'key' | 'state' | 'kind'>>,
  skills: Array<Pick<ResolvedSkill, 'namespace' | 'sourceRoot'>>,
  sources: { skills: Array<Pick<ResolvedSource, 'path'>> },
): Record<string, 'enabled' | 'disabled'> {
  const globalDefault =
    preferences.find((preference) => preference.kind === 'default')?.state ??
    'disabled'

  const nsRoots = new Map<string, Set<string>>()
  for (const skill of skills) {
    if (skill.sourceRoot === null) continue
    const roots = nsRoots.get(skill.namespace) ?? new Set<string>()
    roots.add(skill.sourceRoot)
    nsRoots.set(skill.namespace, roots)
  }

  const sourcePrefs = new Map<string, 'enabled' | 'disabled'>()
  for (const preference of preferences) {
    if (preference.kind === 'source') {
      sourcePrefs.set(preference.key.slice('source:'.length), preference.state)
    }
  }

  const ambients: Record<string, 'enabled' | 'disabled'> = {}
  for (const ns of nsRoots.keys()) {
    let state = globalDefault
    for (const root of nsRoots.get(ns) ?? []) {
      const sourceState = sourcePrefs.get(root)
      if (sourceState !== undefined) {
        state = sourceState
        break
      }
    }
    ambients[`${ns}:*`] = state
  }
  for (const root of sources.skills) {
    ambients[`source:${root.path}`] = globalDefault
  }
  return ambients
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
  const user = configLayer(userConfig)
  const inherited = loadInheritedConfig(repoRoot, userConfig.extends)
  const skillPreferences = recordAt(userConfig, 'skills')
  const targetPreferences = user.targets
  const userMcp = user.mcp
  const userSkillKeys = new Set(Object.keys(skillPreferences))

  // The same merge generation runs (resolveMcpConfig), so the editor sees the
  // exact server set, including inherited ones. Failure leaves servers without
  // their non-secret fields rather than dropping them.
  const mergedMcp = resolveMcpConfig(inherited.mcp, userMcp)
  const mcpDefinitions = mergedMcp.ok ? mergedMcp.value.servers : null

  const sources = resolveSources(instruction, user, inherited, repoRoot)

  // The skill source root is joined here, where the resolved root dirs exist:
  // each skill is tagged with the declared root that claims its sourcePath.
  const skills = (skillsPlan?.skills ?? []).map((skill) => {
    const resolved = resolveSkill(repoRoot, skill, userSkillKeys)
    return typeof resolved.sourcePath === 'string'
      ? {
          ...resolved,
          sourceRoot: sourceRootFor(resolved.sourcePath, sources.skills),
        }
      : resolved
  })

  const preferences = resolvePreferences(inherited.skills, user.skills)

  return {
    config: {
      path: path.resolve(configPath),
      skills,
      targets: resolveTargets(instruction, targetPreferences),
      skillsets: resolveSkillsets(skills, skillPreferences),
      mcp: resolveMcpServers(instruction, userMcp, mcpDefinitions),
      sources,
      preferences,
      groupAmbients: groupAmbients(preferences, skills, sources),
    },
    plan: { skills: skillsPlan },
    disk: {
      mcp: instruction?.mcp ?? null,
      harnesses: instruction?.harnesses ?? {},
    },
    environment: {
      agents: (instruction?.universalAgents ?? []).map((agent) => ({
        id: agent.id,
        label: agentLabel(agent.id),
        detected: agent.detected,
      })),
    },
  }
}

export {
  resolveState,
  groupAmbients,
  type ResolvedState,
  type ResolvedSkill,
  type ResolvedTarget,
  type ResolvedSkillset,
  type ResolvedMcpServer,
  type ResolvedSource,
  type ResolvedPreference,
  type ResolvedUniversalAgent,
  type Provenance,
}
