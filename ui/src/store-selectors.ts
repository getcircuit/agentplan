// Pure selectors behind the store's heavy derived state. Each is `f(state, ...)`
// with no `this` and no Svelte: the store wires them with `$derived.by(() =>
// select(this.state, ...))`, keeping the class focused on state fields, the
// mutation methods, and thin derived wiring rather than a computation dump.
//
// The on/override readers take the optimistic-intent map explicitly so a pending
// toggle is reflected the same way the store's own readers reflect it.
import type {
  Preference,
  ProjectedIssue,
  ResolvedState,
  Skill,
  Harness,
} from './types'

// The four concept destinations. Overview is folded into the header, so it is
// not one of these.
export type SectionId =
  | 'skills'
  | 'mcp'
  | 'instructions'
  | 'harnesses'
  | 'custom-agents'

// The tri-state a group master control reads. It is rule-first: when a group
// rule is set, `on`/`off` reflect that rule directly, so the master is always a
// clean toggle and never stuck. `mixed` only occurs when NO group rule is set
// and the children disagree; members held off (or on) by a more-specific rule
// become annotated exceptions instead.
export type GroupRule = 'on' | 'off' | 'mixed'

// One problem worth a row in the issues tray, as rendered by the UI. This is the
// engine's ProjectedIssue with its stable `anchorKey` resolved to the DOM
// `anchor` id the tray scrolls to. Severity, entity, and message are all decided
// in core; the UI only renders them and computes the DOM anchor.
export type Issue = Omit<ProjectedIssue, 'anchorKey'> & { anchor: string | null }

// The skill facets composed with the text filter (all active facets must match).
export type SkillFacets = { on: boolean; off: boolean; mine: boolean; unmaterialized: boolean }

// Pending toggle intents, keyed by `skill:<key>` etc. A reader prefers this value
// over the authoritative one so a toggle flips instantly.
export type Optimistic = Map<string, boolean>

/**
 * Whether a harness gate is effectively on. The engine resolved this via its
 * gate logic and projected it as `effectiveEnabled`, so the UI reads it directly
 * instead of re-deriving from `state` and `detected`. A pending optimistic toggle
 * is layered on top of this by the store readers.
 */
export const harnessReallyOn = (harness: Harness): boolean => harness.effectiveEnabled

/** The stable preference key for a skill, matching SkillRow's row key. */
export const skillKeyOf = (skill: Skill): string => skill.sourcePath ?? skill.name ?? ''

// Stable keys for the optimistic-intent map, one namespace per toggle kind.
export const skillIntentKey = (key: string): string => `skill:${key}`
export const skillsetIntentKey = (name: string): string => `skillset:${name}`
export const harnessIntentKey = (harnessId: string): string => `harness:${harnessId}`
export const mcpIntentKey = (name: string): string => `mcp:${name}`

/** A stable, query-safe DOM id for the row an issue points at. */
export const anchorId = (section: SectionId, key: string): string =>
  `row-${section}-${key.replace(/[^a-zA-Z0-9_-]/g, '_')}`

// The single "intent overrides authoritative" rule: a pending optimistic intent
// for this key wins, else the authoritative value. Every effective on/off reader
// routes through this so the rule lives in one place.
export const optimisticOn = (optimistic: Optimistic, key: string, fallback: boolean): boolean =>
  optimistic.get(key) ?? fallback

// Effective on/off readers: the pending optimistic intent when present, else the
// authoritative value. The store's public readers delegate to these.
export const skillOn = (skill: Skill, optimistic: Optimistic): boolean =>
  optimisticOn(optimistic, skillIntentKey(skillKeyOf(skill)), skill.enabled === true)

/**
 * Whether a skill's winning rule is the user's own exact-path rule (an "edited"
 * row). The `path` kind is classified in core, so this also catches the `./`
 * form of the key that a raw string compare against the skill path would miss.
 */
export const isSkillOverridden = (skill: Skill): boolean =>
  skill.provenance === 'user' && skill.reason?.kind === 'path'

function skillMatchesFilter(skill: Skill, query: string): boolean {
  const haystack = `${skill.name ?? ''} ${skill.sourcePath ?? ''} ${skill.description ?? ''}`

  return haystack.toLowerCase().includes(query)
}

/** Whether a skill survives the active text filter and every active facet. */
function skillPassesFilters(
  skill: Skill,
  filter: string,
  facets: SkillFacets,
  optimistic: Optimistic,
): boolean {
  const query = filter.trim().toLowerCase()

  if (query && !skillMatchesFilter(skill, query)) return false
  if (facets.on && !skillOn(skill, optimistic)) return false
  if (facets.off && skillOn(skill, optimistic)) return false
  if (facets.mine && !isSkillOverridden(skill)) return false
  if (facets.unmaterialized && skill.materialization) return false
  return true
}

/** key -> rule, for O(1) group-rule and override lookups. */
export function indexPreferences(preferences: Preference[]): Map<string, Preference> {
  const map = new Map<string, Preference>()

  for (const preference of preferences) map.set(preference.key, preference)

  return map
}

/** harnessId -> human harness name, sourced from config.harnesses. */
export function harnessLabels(state: ResolvedState | null): Map<string, string> {
  const map = new Map<string, string>()

  for (const harness of state?.config.harnesses ?? []) map.set(harness.harnessId, harness.label)

  return map
}

/**
 * Every issue across every section, the one source of truth for problems. The
 * engine projects the full list on /state (severity, entity, and message all
 * decided in core from the same skills/MCP/custom-agent facts the CLI formats);
 * this is a thin projection that resolves each issue's stable `anchorKey` to the
 * DOM `anchor` the tray scrolls to. No diagnostics are re-parsed and no messages
 * are synthesized here.
 */
export function collectIssues(state: ResolvedState | null): Issue[] {
  if (!state) return []
  return state.issues.map(({ anchorKey, ...issue }) => ({
    ...issue,
    anchor: anchorKey ? anchorId(issue.section, anchorKey) : null,
  }))
}

/** Whether each section has at least one issue, for the sidebar health dot. */
export function sectionHasIssue(issues: Issue[]): Record<SectionId, boolean> {
  const map: Record<SectionId, boolean> = {
    skills: false,
    mcp: false,
    instructions: false,
    harnesses: false,
    'custom-agents': false,
  }

  for (const issue of issues) map[issue.section] = true

  return map
}

/** Per-section counts shown next to each sidebar destination. */
export function sectionCounts(state: ResolvedState | null): Record<SectionId, number> {
  const config = state?.config

  return {
    skills: config?.skills.length ?? 0,
    mcp: config?.mcp.length ?? 0,
    instructions: config?.sources.instructions.length ?? 0,
    harnesses: config?.harnesses.length ?? 0,
    'custom-agents': state?.customAgents.agents.length ?? 0,
  }
}

/**
 * One group of the skills list: the skills a declared source root claims, with
 * the path glob key its master writes. Skills no declared root claims (eg. a
 * `file:` pin) form a group with a null root and no master.
 */
export type SkillGroupView = {
  sourceRoot: string | null
  ruleKey: string | null
  skills: Skill[]
}

/** Skills grouped by source root in declared order, after the text filter and facets. */
export function skillGroups(
  state: ResolvedState | null,
  filter: string,
  facets: SkillFacets,
  optimistic: Optimistic,
): SkillGroupView[] {
  const config = state?.config

  if (!config) return []
  const byRoot = new Map<string | null, Skill[]>()

  for (const skill of config.skills) {
    if (!skillPassesFilters(skill, filter, facets, optimistic)) continue
    const root = skill.sourceRoot ?? null
    const bucket = byRoot.get(root) ?? []

    bucket.push(skill)
    byRoot.set(root, bucket)
  }

  const declaredOrder = config.sources.skills.map((source) => source.path)
  const rank = (root: string | null): number => {
    const index = root === null ? -1 : declaredOrder.indexOf(root)

    return index === -1 ? declaredOrder.length : index
  }

  return [...byRoot.entries()]
    .sort((a, b) => rank(a[0]) - rank(b[0]))
    .map(([sourceRoot, skills]) => ({
      sourceRoot,
      ruleKey:
        config.sources.skills.find((source) => source.path === sourceRoot)?.ruleKey ?? null,
      skills,
    }))
}

/** The collapse key for one skill group. */
export const skillGroupCollapseKey = (sourceRoot: string | null): string =>
  `root:${sourceRoot ?? ''}`

/**
 * The path glob key of the group a skill sits under, or null when no declared
 * root claims it.
 */
export function groupKeyOf(state: ResolvedState | null, skill: Skill): string | null {
  return (
    state?.config.sources.skills.find((source) => source.path === skill.sourceRoot)?.ruleKey ??
    null
  )
}

/** A summary line for the skills header: total, shown, enabled, and override counts. */
export function skillSummary(
  state: ResolvedState | null,
  filter: string,
  facets: SkillFacets,
  optimistic: Optimistic,
): { shown: number; total: number; enabled: number; mine: number } {
  const all = state?.config.skills ?? []
  let shown = 0
  let enabled = 0
  let mine = 0

  for (const skill of all) {
    if (skillPassesFilters(skill, filter, facets, optimistic)) shown += 1
    if (skillOn(skill, optimistic)) enabled += 1
    if (isSkillOverridden(skill)) mine += 1
  }

  return { shown, total: all.length, enabled, mine }
}

/**
 * The member skills of each skillset (every skill that lists the set), keyed by
 * set name. Drives the expandable skillset rows: a member shows whether it wins
 * via this set or via a more specific rule.
 */
export function skillsetMembers(state: ResolvedState | null): Map<string, Skill[]> {
  const map = new Map<string, Skill[]>()

  for (const skill of state?.config.skills ?? []) {
    for (const name of skill.skillsets) {
      const bucket = map.get(name) ?? []

      bucket.push(skill)
      map.set(name, bucket)
    }
  }

  return map
}

/**
 * Names of MCP servers whose materialized artifact drifted from the plan. The
 * engine resolved the artifact-to-server membership and projected the drifted
 * server names, so this is a plain read of `disk.mcp.driftedServers`.
 */
export function driftedMcpServers(state: ResolvedState | null): Set<string> {
  return new Set(state?.disk.mcp?.driftedServers ?? [])
}

/** True once the user has no skills, mcp, or sources of their own. */
export function allInherited(state: ResolvedState | null): boolean {
  const config = state?.config

  if (!config) return false
  const hasUserMcp = config.mcp.some((server) => server.provenance === 'user')
  const hasUserSources =
    config.sources.skills.some((source) => source.provenance === 'user') ||
    config.sources.instructions.some((source) => source.provenance === 'user')

  return !hasUserMcp && !hasUserSources
}

/**
 * Whether the user has ANY override across every surface: skill preferences,
 * harness gates, MCP servers, and both source kinds. This is the complete answer
 * `allInherited` only approximates (it ignores preferences and harness gates), so it
 * gates the global "Reset changes" control.
 */
export function hasOverrides(state: ResolvedState | null): boolean {
  const config = state?.config

  if (!config) return false
  return (
    config.preferences.some((preference) => preference.provenance === 'user') ||
    config.harnesses.some((harness) => harness.provenance === 'user') ||
    config.mcp.some((server) => server.provenance === 'user') ||
    config.sources.skills.some((source) => source.provenance === 'user') ||
    config.sources.instructions.some((source) => source.provenance === 'user')
  )
}

/**
 * The state a group key falls back to with its own rule removed, used to decide
 * whether writing that rule is redundant. Core resolves the cascade
 * (resolve-state.ts), so this is a plain lookup
 * against the precomputed map, defaulting to `'disabled'`.
 */
export function ambientGroupState(
  state: ResolvedState | null,
  key: string,
): 'enabled' | 'disabled' {
  return state?.config.groupAmbients[key] ?? 'disabled'
}

/**
 * The tri-state a group master shows for a wildcard key. Rule-first: when a group
 * rule is set, the master reflects THAT rule, so it is always a clean toggle.
 * Only with NO group rule set do we derive from the children: all on `'on'`, all
 * off `'off'`, otherwise `'mixed'` (and `'off'` when there are no children).
 */
export function groupRule(rule: Preference | null, childOns: boolean[]): GroupRule {
  if (rule) return rule.state === 'enabled' ? 'on' : 'off'
  if (childOns.length === 0) return 'off'
  if (childOns.every((on) => on)) return 'on'
  if (childOns.every((on) => !on)) return 'off'
  return 'mixed'
}

/**
 * The skills a source root loads: those core tagged with this root as their
 * `sourceRoot`. Drives the source row's skill list, its master state, and its
 * exceptions annotation. Membership is resolved in core (resolve-state.ts), so
 * this is a plain lookup against the tag rather than a path prefix match.
 */
export function sourceMembers(state: ResolvedState | null, sourcePath: string): Skill[] {
  return (state?.config.skills ?? []).filter((skill) => skill.sourceRoot === sourcePath)
}

/**
 * How many of a group's members diverge from the group rule's intent: the members
 * governed by a more-specific rule rather than by the group toggle. Returns 0
 * when no group rule is set, since without a rule there is no intent to diverge.
 */
export function groupExceptions(
  rule: Preference | null,
  members: Skill[],
  optimistic: Optimistic,
): number {
  if (!rule) return 0
  const ruleOn = rule.state === 'enabled'
  let count = 0

  for (const member of members) {
    if (skillOn(member, optimistic) !== ruleOn) count += 1
  }

  return count
}

/**
 * How a skillset member's state is currently decided, for the expanded set row:
 * - `via-set`        this set's rule is what resolved the member.
 * - `your-override`  the user's own exact-path rule wins over the set.
 * - `more-specific`  some other, more specific rule wins over the set, eg. an
 *                    exact name rule.
 */
export function skillsetMemberStatus(
  skill: Skill,
  setName: string,
): 'via-set' | 'your-override' | 'more-specific' {
  if (skill.reason?.pattern === `skillset:${setName}`) return 'via-set'
  if (isSkillOverridden(skill)) return 'your-override'
  return 'more-specific'
}
