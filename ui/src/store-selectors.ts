// Pure selectors behind the store's heavy derived state. Each is `f(state, ...)`
// with no `this` and no Svelte: the store wires them with `$derived.by(() =>
// select(this.state, ...))`, keeping the class focused on state fields, the
// mutation methods, and thin derived wiring rather than a computation dump.
//
// The on/override readers take the optimistic-intent map explicitly so a pending
// toggle is reflected the same way the store's own readers reflect it.
import type {
  Diagnostic,
  McpServer,
  Preference,
  ResolvedState,
  Skill,
  Target,
} from './types'

// The four concept destinations. Overview is folded into the header, so it is
// not one of these.
export type SectionId = 'skills' | 'mcp' | 'instructions' | 'harnesses'

// The tri-state a group master control reads. It is rule-first: when a group
// rule is set, `on`/`off` reflect that rule directly, so the master is always a
// clean toggle and never stuck. `mixed` only occurs when NO group rule is set
// and the children disagree; members held off (or on) by a more-specific rule
// become annotated exceptions instead.
export type GroupRule = 'on' | 'off' | 'mixed'

// One problem worth a row in the issues tray. `section` routes the sidebar dot
// and the scroll target; `anchor` is the DOM id of the offending row. `action`
// is an optional one-click remedy the tray renders a button for (currently only
// `regenerate`, which resyncs the runtime after an out-of-band config edit).
export type Issue = {
  id: string
  section: SectionId
  severity: 'error' | 'warning'
  entity: string
  message: string
  anchor: string | null
  action?: 'regenerate'
}

// The skill facets composed with the text filter (all active facets must match).
export type SkillFacets = { on: boolean; off: boolean; mine: boolean; unmaterialized: boolean }

// Pending toggle intents, keyed by `skill:<key>` etc. A reader prefers this value
// over the authoritative one so a toggle flips instantly.
export type Optimistic = Map<string, boolean>

/** A target is on when explicitly enabled, or detected and not disabled. */
export const targetReallyOn = (target: Target): boolean =>
  target.state === 'enabled' || (target.state === 'inherit' && target.active)

/** The stable preference key for a skill, matching SkillRow's row key. */
export const skillKeyOf = (skill: Skill): string => skill.source ?? skill.name ?? ''

// Stable keys for the optimistic-intent map, one namespace per toggle kind.
export const skillIntentKey = (key: string): string => `skill:${key}`
export const skillsetIntentKey = (name: string): string => `skillset:${name}`
export const targetIntentKey = (agentId: string): string => `target:${agentId}`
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
 * Whether a skill's winning rule is the user's own exact-key rule (an "edited"
 * row). The `exact` kind is classified in core, so this also catches alias key
 * forms (`ns:./path`) that a raw string compare against the source key missed.
 */
export const isSkillOverridden = (skill: Skill): boolean =>
  skill.provenance === 'user' && skill.reason?.kind === 'exact'

function skillMatchesFilter(skill: Skill, query: string): boolean {
  const haystack = `${skill.name ?? ''} ${skill.source ?? ''} ${skill.description ?? ''}`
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

/** agentId -> human harness name, sourced from config.targets. */
export function harnessLabels(state: ResolvedState | null): Map<string, string> {
  const map = new Map<string, string>()
  for (const target of state?.config.targets ?? []) map.set(target.agentId, target.label)
  return map
}

/** Every issue across every section, the one source of truth for problems. */
export function collectIssues(state: ResolvedState | null): Issue[] {
  if (!state) return []
  const out: Issue[] = []

  for (const problem of state.plan.skills?.problems ?? []) {
    // The "<config> changed after <lock>" problem is a true external-edit
    // staleness: the user (or a CLI) edited agentplan.jsonc outside the dashboard,
    // so the lock is behind. That is not a failure, it is a resync the dashboard
    // can do in one click, so it reads as an actionable warning rather than a raw
    // red CLI error. Every other skills problem stays a hard error verbatim.
    const isExternalStaleness = problem.includes('changed after')
    out.push({
      id: `skill-problem-${out.length}`,
      section: 'skills',
      severity: isExternalStaleness ? 'warning' : 'error',
      entity: 'Skills plan',
      message: isExternalStaleness
        ? 'Config was edited outside the dashboard. Regenerate to resync.'
        : problem,
      anchor: null,
      ...(isExternalStaleness ? { action: 'regenerate' as const } : {}),
    })
  }

  const mcp = state.disk.mcp
  if (mcp) {
    for (const artifact of mcp.divergedManagedArtifacts) {
      out.push({
        id: `mcp-diverged-${artifact}`,
        section: 'mcp',
        severity: 'error',
        entity: serverForArtifact(artifact, state.config.mcp) ?? artifact,
        message: `Materialized config drifted from the plan at ${artifact}.`,
        anchor: mcpAnchorForArtifact(artifact, state.config.mcp),
      })
    }
    for (const artifact of mcp.staleManagedArtifacts) {
      out.push({
        id: `mcp-stale-${artifact}`,
        section: 'mcp',
        severity: 'warning',
        entity: artifact,
        message: `Stale managed artifact left on disk: ${artifact}. Run make generate to clean it up.`,
        anchor: null,
      })
    }
    for (const [index, diagnostic] of mcp.diagnostics.entries()) {
      if (diagnostic.severity === 'notice') continue
      out.push({
        id: `mcp-diag-${index}`,
        section: 'mcp',
        severity: diagnostic.severity === 'error' ? 'error' : 'warning',
        entity: diagnostic.source ?? 'MCP',
        message: messageFor(diagnostic),
        anchor: diagnostic.source ? mcpAnchorForArtifact(diagnostic.source, state.config.mcp) : null,
      })
    }
  }

  return out
}

/** Whether each section has at least one issue, for the sidebar health dot. */
export function sectionHasIssue(issues: Issue[]): Record<SectionId, boolean> {
  const map: Record<SectionId, boolean> = {
    skills: false,
    mcp: false,
    instructions: false,
    harnesses: false,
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
    harnesses: config?.targets.length ?? 0,
  }
}

/** Skills grouped by namespace, sorted, after the text filter and facets. */
export function skillGroups(
  state: ResolvedState | null,
  filter: string,
  facets: SkillFacets,
  optimistic: Optimistic,
): Array<{ namespace: string; skills: Skill[] }> {
  const config = state?.config
  if (!config) return []
  const byNamespace = new Map<string, Skill[]>()
  for (const skill of config.skills) {
    if (!skillPassesFilters(skill, filter, facets, optimistic)) continue
    const namespace = skill.namespace ?? 'other'
    const bucket = byNamespace.get(namespace) ?? []
    bucket.push(skill)
    byNamespace.set(namespace, bucket)
  }
  return [...byNamespace.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([namespace, skills]) => ({ namespace, skills }))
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

/** Names of MCP servers whose materialized artifact diverged from the plan. */
export function driftedMcpServers(state: ResolvedState | null): Set<string> {
  const out = new Set<string>()
  if (!state?.disk.mcp) return out
  for (const artifact of state.disk.mcp.divergedManagedArtifacts) {
    const name = serverForArtifact(artifact, state.config.mcp)
    if (name) out.add(name)
  }
  return out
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
 * `allInherited` only approximates (it ignores preferences and targets), so it
 * gates the global "Reset changes" control.
 */
export function hasOverrides(state: ResolvedState | null): boolean {
  const config = state?.config
  if (!config) return false
  return (
    config.preferences.some((preference) => preference.provenance === 'user') ||
    config.targets.some((target) => target.provenance === 'user') ||
    config.mcp.some((server) => server.provenance === 'user') ||
    config.sources.skills.some((source) => source.provenance === 'user') ||
    config.sources.instructions.some((source) => source.provenance === 'user')
  )
}

/**
 * The state a group key falls back to with its own rule removed, used to decide
 * whether writing that rule is redundant. Core resolves the full cascade
 * (resolve-state.ts) including the `source:` layer, so this is a plain lookup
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
 * - `your-override`  the user's own exact rule wins over the set.
 * - `more-specific`  some other, more specific rule wins over the set.
 */
export function skillsetMemberStatus(
  skill: Skill,
  setName: string,
): 'via-set' | 'your-override' | 'more-specific' {
  if (skill.reason?.pattern === `skillset:${setName}`) return 'via-set'
  if (isSkillOverridden(skill)) return 'your-override'
  return 'more-specific'
}

/** Maps a materialized artifact path back to the server that owns it, best effort. */
function serverForArtifact(artifact: string, servers: McpServer[]): string | null {
  const match = servers.find((server) =>
    server.materializedTargets.some((target) => artifact.includes(target)),
  )
  return match?.name ?? null
}

function mcpAnchorForArtifact(artifact: string, servers: McpServer[]): string | null {
  const name = serverForArtifact(artifact, servers)
  return name ? anchorId('mcp', name) : null
}

function messageFor(diagnostic: Diagnostic): string {
  if (diagnostic.fix?.kind === 'run') {
    return `${diagnostic.summary} Fix: ${diagnostic.fix.command}`
  }
  if (diagnostic.fix?.kind === 'edit') {
    return `${diagnostic.summary} Edit ${diagnostic.fix.path}: ${diagnostic.fix.instruction}`
  }
  if (diagnostic.fix?.kind === 'note') {
    return `${diagnostic.summary} ${diagnostic.fix.text}`
  }
  return diagnostic.summary
}
