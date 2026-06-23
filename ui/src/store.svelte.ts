import { applyConfigOp, fetchState } from './api'
import type {
  ConfigOp,
  Diagnostic,
  Exposure,
  McpServer,
  McpServerDef,
  McpServerEdit,
  Preference,
  ResolvedState,
  Skill,
  Skillset,
  Target,
} from './types'

// The four concept destinations. Overview is folded into the header, so it is
// not one of these.
export type SectionId = 'skills' | 'mcp' | 'instructions' | 'harnesses'

export const SECTIONS: Array<{ id: SectionId; label: string }> = [
  { id: 'skills', label: 'Skills' },
  { id: 'mcp', label: 'MCP' },
  { id: 'instructions', label: 'Instructions' },
  { id: 'harnesses', label: 'Harnesses' },
]

// The tri-state a group master control reads. It is rule-first: when a group
// rule is set, `on`/`off` reflect that rule directly, so the master is always a
// clean toggle and never stuck. `mixed` only occurs when NO group rule is set
// and the children disagree; members held off (or on) by a more-specific rule
// become annotated exceptions instead.
export type GroupRule = 'on' | 'off' | 'mixed'

// One problem worth a row in the issues tray. `section` routes the sidebar dot
// and the scroll target; `anchor` is the DOM id of the offending row.
export type Issue = {
  id: string
  section: SectionId
  severity: 'error' | 'warning'
  entity: string
  message: string
  anchor: string | null
}

const namespaceOf = (source: string | undefined): string =>
  (source ?? '').split(':')[0] || 'other'

/** A target is on when explicitly enabled, or detected and not disabled. */
const targetReallyOn = (target: Target): boolean =>
  target.state === 'enabled' || (target.state === 'inherit' && target.active)

// Stable keys for the optimistic-intent map, one namespace per toggle kind.
const skillIntentKey = (key: string): string => `skill:${key}`
const skillsetIntentKey = (name: string): string => `skillset:${name}`
const targetIntentKey = (agentId: string): string => `target:${agentId}`
const mcpIntentKey = (name: string): string => `mcp:${name}`

/** A stable, query-safe DOM id for the row an issue points at. */
const anchorId = (section: SectionId, key: string): string =>
  `row-${section}-${key.replace(/[^a-zA-Z0-9_-]/g, '_')}`

class Store {
  state = $state<ResolvedState | null>(null)
  busy = $state(false)
  /** A hard error from the last request. Surfaced as a transient toast. */
  error = $state<string | null>(null)

  section = $state<SectionId>('skills')
  /** Whether the floating issues tray is open. */
  trayOpen = $state(false)

  // Filter text for the skills pane only.
  skillFilter = $state('')

  // Facet filters for the skills pane, composed with the text filter (all
  // active facets must match). `mine` is the "Show only my overrides" axis.
  skillFacets = $state<{ on: boolean; off: boolean; mine: boolean; unmaterialized: boolean }>({
    on: false,
    off: false,
    mine: false,
    unmaterialized: false,
  })

  // Accordion + collapsible open-sets, keyed by a stable string. A row is
  // expanded when its key is present.
  expandedRows = $state<Set<string>>(new Set())
  collapsedGroups = $state<Set<string>>(new Set())

  // Pending toggle intents, keyed by `skill:<key>` / `skillset:<name>` /
  // `target:<id>` / `mcp:<name>`. A toggle writes its intended value here for an
  // instant optimistic flip, and the whole map clears once the authoritative
  // returned state lands. Reading helpers prefer this value over the real one.
  optimistic = $state<Map<string, boolean>>(new Map())

  config = $derived(this.state?.config ?? null)
  plan = $derived(this.state?.plan.skills ?? null)
  disk = $derived(this.state?.disk ?? null)
  configPath = $derived(this.state?.config.path ?? '')

  /** The merged skill rule map, the source of truth for group rules and overrides. */
  preferences = $derived<Preference[]>(this.state?.config.preferences ?? [])

  /** key -> rule, for O(1) group-rule and override lookups. */
  preferenceByKey = $derived.by<Map<string, Preference>>(() => {
    const map = new Map<string, Preference>()
    for (const preference of this.preferences) map.set(preference.key, preference)
    return map
  })

  /** agentId -> human harness name, sourced from config.targets. */
  harnessLabels = $derived.by<Map<string, string>>(() => {
    const map = new Map<string, string>()
    for (const target of this.state?.config.targets ?? []) {
      map.set(target.agentId, target.label)
    }
    return map
  })

  /** Every issue across every section, the one source of truth for problems. */
  issues = $derived.by<Issue[]>(() => {
    const state = this.state
    if (!state) return []
    const out: Issue[] = []

    for (const problem of state.plan.skills?.problems ?? []) {
      out.push({
        id: `skill-problem-${out.length}`,
        section: 'skills',
        severity: 'error',
        entity: 'Skills plan',
        message: problem,
        anchor: null,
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
          message: `Stale managed artifact left on disk: ${artifact}. Regenerate to clean it up.`,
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
          anchor: diagnostic.source
            ? mcpAnchorForArtifact(diagnostic.source, state.config.mcp)
            : null,
        })
      }
    }

    return out
  })

  /** Whether each section has at least one issue, for the sidebar health dot. */
  sectionHasIssue = $derived.by<Record<SectionId, boolean>>(() => {
    const map: Record<SectionId, boolean> = {
      skills: false,
      mcp: false,
      instructions: false,
      harnesses: false,
    }
    for (const issue of this.issues) map[issue.section] = true
    return map
  })

  /** Per-section counts shown next to each sidebar destination. */
  counts = $derived.by<Record<SectionId, number>>(() => {
    const config = this.state?.config
    return {
      skills: config?.skills.length ?? 0,
      mcp: config?.mcp.length ?? 0,
      instructions: config?.sources.instructions.length ?? 0,
      harnesses: config?.targets.length ?? 0,
    }
  })

  /** Skills grouped by namespace, sorted, after the text filter and facets. */
  skillGroups = $derived.by<Array<{ namespace: string; skills: Skill[] }>>(() => {
    const config = this.state?.config
    if (!config) return []
    const byNamespace = new Map<string, Skill[]>()
    for (const skill of config.skills) {
      if (!this.skillPassesFilters(skill)) continue
      const namespace = namespaceOf(skill.source)
      const bucket = byNamespace.get(namespace) ?? []
      bucket.push(skill)
      byNamespace.set(namespace, bucket)
    }
    return [...byNamespace.entries()]
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([namespace, skills]) => ({ namespace, skills }))
  })

  /** A summary line for the skills header: total, enabled, and your-override counts. */
  skillSummary = $derived.by<{ shown: number; total: number; enabled: number; mine: number }>(() => {
    const all = this.state?.config.skills ?? []
    let shown = 0
    let enabled = 0
    let mine = 0
    for (const skill of all) {
      if (this.skillPassesFilters(skill)) shown += 1
      if (this.skillOn(skill)) enabled += 1
      if (this.isSkillOverridden(skill)) mine += 1
    }
    return { shown, total: all.length, enabled, mine }
  })

  /** Whether a skill survives the active text filter and every active facet. */
  private skillPassesFilters(skill: Skill): boolean {
    const query = this.skillFilter.trim().toLowerCase()
    if (query && !skillMatchesFilter(skill, query)) return false
    const facets = this.skillFacets
    if (facets.on && !this.skillOn(skill)) return false
    if (facets.off && this.skillOn(skill)) return false
    if (facets.mine && !this.isSkillOverridden(skill)) return false
    if (facets.unmaterialized && skill.materialization) return false
    return true
  }

  /**
   * The member skills of each skillset (every skill that lists the set), keyed
   * by set name. Drives the expandable skillset rows: a member shows whether it
   * currently wins via this set or via a more specific rule.
   */
  skillsetMembers = $derived.by<Map<string, Skill[]>>(() => {
    const map = new Map<string, Skill[]>()
    for (const skill of this.state?.config.skills ?? []) {
      for (const name of skill.skillsets) {
        const bucket = map.get(name) ?? []
        bucket.push(skill)
        map.set(name, bucket)
      }
    }
    return map
  })

  /** Names of MCP servers whose materialized artifact diverged from the plan. */
  driftedMcpServers = $derived.by<Set<string>>(() => {
    const state = this.state
    const out = new Set<string>()
    if (!state?.disk.mcp) return out
    for (const artifact of state.disk.mcp.divergedManagedArtifacts) {
      const name = serverForArtifact(artifact, state.config.mcp)
      if (name) out.add(name)
    }
    return out
  })

  /** True once the user has no skills, mcp, or sources of their own. */
  allInherited = $derived.by<boolean>(() => {
    const config = this.state?.config
    if (!config) return false
    const hasUserMcp = config.mcp.some((server) => server.provenance === 'user')
    const hasUserSources =
      config.sources.skills.some((source) => source.provenance === 'user') ||
      config.sources.instructions.some((source) => source.provenance === 'user')
    return !hasUserMcp && !hasUserSources
  })

  /**
   * Whether the user has ANY override across every surface: skill preferences,
   * harness gates, MCP servers, and both source kinds. This is the complete
   * answer `allInherited` only approximates (it ignores preferences and targets),
   * so it gates the global "Reset changes" control.
   */
  hasOverrides = $derived.by<boolean>(() => {
    const config = this.state?.config
    if (!config) return false
    return (
      config.preferences.some((preference) => preference.provenance === 'user') ||
      config.targets.some((target) => target.provenance === 'user') ||
      config.mcp.some((server) => server.provenance === 'user') ||
      config.sources.skills.some((source) => source.provenance === 'user') ||
      config.sources.instructions.some((source) => source.provenance === 'user')
    )
  })

  async load() {
    try {
      this.state = await fetchState()
    } catch (err) {
      this.error = messageOf(err)
    }
  }

  select(section: SectionId) {
    this.section = section
    this.trayOpen = false
  }

  toggleTray() {
    this.trayOpen = !this.trayOpen
  }

  closeTray() {
    this.trayOpen = false
  }

  toggleRow(key: string) {
    this.expandedRows = toggleIn(this.expandedRows, key)
  }

  isRowExpanded(key: string): boolean {
    return this.expandedRows.has(key)
  }

  toggleGroup(key: string) {
    this.collapsedGroups = toggleIn(this.collapsedGroups, key)
  }

  isGroupCollapsed(key: string): boolean {
    return this.collapsedGroups.has(key)
  }

  /** Flips one skills-pane facet on or off. Facets compose with the text filter. */
  toggleSkillFacet(facet: 'on' | 'off' | 'mine' | 'unmaterialized') {
    this.skillFacets = { ...this.skillFacets, [facet]: !this.skillFacets[facet] }
  }

  /** Collapses every namespace group and the top blocks, or expands them all. */
  setAllSkillGroupsCollapsed(collapsed: boolean) {
    if (!collapsed) {
      this.collapsedGroups = new Set()
      return
    }
    const next = new Set<string>(['skills-sources', 'skillsets'])
    for (const group of this.skillGroups) next.add('ns:' + group.namespace)
    this.collapsedGroups = next
  }

  /** Human harness name for an agent id, falling back to the id when unknown. */
  harnessLabel(agentId: string): string {
    return this.harnessLabels.get(agentId) ?? agentId
  }

  // Effective on/off readers: the pending optimistic intent when present, else
  // the authoritative value from the returned state. Components read through
  // these so a toggle flips instantly and never waits on the round-trip.

  skillOn(skill: Skill): boolean {
    const pending = this.optimistic.get(skillIntentKey(skillKeyOf(skill)))
    return pending ?? skill.enabled === true
  }

  skillsetOn(skillset: Skillset): boolean {
    const pending = this.optimistic.get(skillsetIntentKey(skillset.name))
    return pending ?? skillset.state === 'enabled'
  }

  targetOn(target: Target): boolean {
    const pending = this.optimistic.get(targetIntentKey(target.agentId))
    return pending ?? targetReallyOn(target)
  }

  mcpOn(server: McpServer): boolean {
    const pending = this.optimistic.get(mcpIntentKey(server.name))
    return pending ?? server.enabled
  }

  // Preference readers. These power the group master controls (1A), the
  // reset-to-default affordances (1B), and the override markers and facet
  // filters (1B, 2C). They read the merged rule map, never config files.

  /** The merged rule for an exact key, or null when nothing is declared for it. */
  preference(key: string): Preference | null {
    return this.preferenceByKey.get(key) ?? null
  }

  /** Whether the user has set a rule at this exact key (not inherited, not absent). */
  isUserRule(key: string): boolean {
    return this.preference(key)?.provenance === 'user'
  }

  /**
   * The value a group key resolves to from the ambient cascade alone, WITHOUT the
   * user's own rule for `key`. This is the default the group would fall back to if
   * the user's `key` rule were removed, used to decide whether writing that rule is
   * redundant.
   *
   * It models the two dominant cascade layers:
   * - An INHERITED preference whose key exactly equals `key` (e.g. a base
   *   `shared:* disabled`): that base wildcard is the ambient default for the
   *   namespace, so we return its state.
   * - Otherwise the global `*` rule's state, defaulting to `'disabled'` when no `*`
   *   rule exists.
   *
   * ponytail: a `source:` rule covering the namespace is a rare middle cascade
   * layer we do not model here; in that edge a redundant `<ns>:*` may still be
   * written. The upgrade path is to resolve the full precedence chain for `key`.
   */
  ambientGroupState(key: string): 'enabled' | 'disabled' {
    const inherited = this.preferences.find(
      (preference) => preference.key === key && preference.provenance === 'inherited',
    )
    if (inherited) return inherited.state
    return this.preferenceByKey.get('*')?.state ?? 'disabled'
  }

  /**
   * Writes a group rule minimally: a rule only exists to override the ambient
   * default. When the requested state already equals what the ambient cascade
   * gives this group, the rule would change nothing, so we unset any user rule
   * instead of writing a redundant one. Otherwise we write the override.
   */
  setGroupRule(key: string, state: 'enabled' | 'disabled') {
    if (this.ambientGroupState(key) === state) return this.unsetSkill(key)
    return this.setSkill(key, state)
  }

  /**
   * The tri-state a group master shows for a wildcard key (`<ns>:*` or
   * `source:<root>`). Rule-first: when a group rule is set, the master reflects
   * THAT rule (`on` when enabled, else `off`), so it is always a clean toggle and
   * a click always flips the rule, even when a more-specific rule (cross-cutting
   * like `*:.agents/skills/pr`, or a per-skill override) holds a member off. Those
   * divergent members surface as annotated exceptions, not an ambiguous master.
   * Only with NO group rule set do we derive from the children: all on `'on'`, all
   * off `'off'`, otherwise `'mixed'` (and `'off'` when there are no children).
   */
  groupRule(key: string, childOns: boolean[]): GroupRule {
    const rule = this.preference(key)
    if (rule) return rule.state === 'enabled' ? 'on' : 'off'
    if (childOns.length === 0) return 'off'
    if (childOns.every((on) => on)) return 'on'
    if (childOns.every((on) => !on)) return 'off'
    return 'mixed'
  }

  /**
   * The skills materialized from a source root, matched by `sourcePath` prefix.
   * Drives the source-root master's exceptions annotation, the same way a
   * namespace group passes its visible skills.
   */
  sourceRootMembers(root: string): Skill[] {
    const prefix = root.endsWith('/') ? root : `${root}/`
    return (this.state?.config.skills ?? []).filter((skill) => {
      const path = skill.sourcePath
      if (!path) return false
      return path === root || path.startsWith(prefix)
    })
  }

  /**
   * How many of a group's members diverge from the group rule's intent. These are
   * the members governed by a more-specific rule (cross-cutting like `pr`, or a
   * per-skill user override) rather than by the group toggle. Returns 0 when no
   * group rule is set, since without a rule there is no intent to diverge from.
   */
  groupExceptions(key: string, members: Skill[]): number {
    const rule = this.preference(key)
    if (!rule) return 0
    const ruleOn = rule.state === 'enabled'
    let count = 0
    for (const member of members) {
      if (this.skillOn(member) !== ruleOn) count += 1
    }
    return count
  }

  /** Whether a skill's winning rule is a user-set exact key (an "edited" row). */
  isSkillOverridden(skill: Skill): boolean {
    return skill.provenance === 'user' && this.isExactReason(skill)
  }

  /**
   * The exact key to unset when resetting a user-overridden skill, or null when
   * the winning rule is not an exact user key (so there is nothing row-local to
   * reset; the group rule owns it).
   */
  skillResetKey(skill: Skill): string | null {
    if (!this.isSkillOverridden(skill)) return null
    return skill.reason?.pattern ?? null
  }

  /** Whether the winning rule targets this exact skill, not a group wildcard. */
  private isExactReason(skill: Skill): boolean {
    const pattern = skill.reason?.pattern
    if (!pattern) return false
    return pattern === (skill.source ?? skill.name ?? '')
  }

  /** Whether a target is a user-set gate (an "edited" harness row). */
  isTargetOverridden(target: Target): boolean {
    return target.provenance === 'user'
  }

  /**
   * How a skillset member's state is currently decided, for the expanded set row:
   * - `via-set`    this set's rule is what resolved the member.
   * - `your-override` the user's own exact rule wins over the set.
   * - `more-specific` some other, more specific rule wins over the set.
   */
  skillsetMemberStatus(
    skill: Skill,
    setName: string,
  ): 'via-set' | 'your-override' | 'more-specific' {
    if (skill.reason?.pattern === `skillset:${setName}`) return 'via-set'
    if (this.isSkillOverridden(skill)) return 'your-override'
    return 'more-specific'
  }

  /** Open the tray and jump to a section, scrolling to the offending row if any. */
  goToIssue(issue: Issue) {
    this.section = issue.section
    this.trayOpen = false
    if (issue.anchor) {
      // Wait one frame so the destination pane has rendered before scrolling.
      requestAnimationFrame(() => {
        const target = document.getElementById(issue.anchor!)
        target?.scrollIntoView({ behavior: 'smooth', block: 'center' })
        target?.classList.add('flash')
        setTimeout(() => target?.classList.remove('flash'), 1200)
      })
    }
  }

  dismissError() {
    this.error = null
  }

  // Mutations. Every one posts immediately and re-renders from the response.

  setSkill(key: string, state: 'enabled' | 'disabled') {
    this.setOptimistic(skillIntentKey(key), state === 'enabled')
    return this.mutate({ kind: 'skill.set', key, state })
  }

  unsetSkill(key: string) {
    return this.mutate({ kind: 'skill.unset', key })
  }

  setSkillset(name: string, state: 'enabled' | 'disabled') {
    this.setOptimistic(skillsetIntentKey(name), state === 'enabled')
    return this.mutate({ kind: 'skillset.set', name, state })
  }

  setTarget(agentId: string, state: 'enabled' | 'disabled') {
    this.setOptimistic(targetIntentKey(agentId), state === 'enabled')
    return this.mutate({ kind: 'target.set', agentId, state })
  }

  /** Reverts a harness gate to inherit (default detection). */
  unsetTarget(agentId: string) {
    return this.mutate({ kind: 'target.unset', agentId })
  }

  addSkillSource(exposure: Exposure, path: string) {
    return this.mutate({ kind: 'source.skill.add', exposure, path })
  }

  removeSkillSource(exposure: Exposure, path: string) {
    return this.mutate({ kind: 'source.skill.remove', exposure, path })
  }

  addInstructionSource(pattern: string) {
    return this.mutate({ kind: 'source.instruction.add', pattern })
  }

  removeInstructionSource(pattern: string) {
    return this.mutate({ kind: 'source.instruction.remove', pattern })
  }

  setMcpServer(name: string, server: McpServerDef) {
    return this.mutate({ kind: 'mcp.set', name, server })
  }

  /** Field-level edit; sends only changed fields so untouched secrets survive. */
  editMcpServer(name: string, changes: McpServerEdit) {
    return this.mutate({ kind: 'mcp.edit', name, changes })
  }

  removeMcpServer(name: string) {
    return this.mutate({ kind: 'mcp.remove', name })
  }

  setMcpEnabled(name: string, enabled: boolean) {
    this.setOptimistic(mcpIntentKey(name), enabled)
    return this.mutate({ kind: 'mcp.enable', name, enabled })
  }

  /** Strips every user override, reverting all surfaces to the inherited base. */
  resetChanges() {
    return this.mutate({ kind: 'config.reset' })
  }

  private setOptimistic(key: string, value: boolean) {
    const next = new Map(this.optimistic)
    next.set(key, value)
    this.optimistic = next
  }

  private async mutate(op: ConfigOp) {
    await this.run(async () => {
      const result = await applyConfigOp(op)
      return { state: result.state }
    })
  }

  /** One in-flight request at a time; re-render from the returned state. */
  private async run(request: () => Promise<{ state: ResolvedState }>) {
    if (this.busy) return
    this.busy = true
    this.error = null
    try {
      const result = await request()
      this.state = result.state
      // The returned state is authoritative, so every pending intent is now
      // resolved. Clearing the whole map is the simplest correct reconciliation.
      if (this.optimistic.size) this.optimistic = new Map()
    } catch (err) {
      this.error = messageOf(err)
      // The request failed, so the optimistic flip never landed. Drop it to
      // snap every control back to the last authoritative state.
      if (this.optimistic.size) this.optimistic = new Map()
    } finally {
      this.busy = false
    }
  }
}

function toggleIn(set: Set<string>, key: string): Set<string> {
  const next = new Set(set)
  if (next.has(key)) next.delete(key)
  else next.add(key)
  return next
}

/** The stable preference key for a skill, matching SkillsPane's row key. */
function skillKeyOf(skill: Skill): string {
  return skill.source ?? skill.name ?? ''
}

function skillMatchesFilter(skill: Skill, query: string): boolean {
  const haystack = `${skill.name ?? ''} ${skill.source ?? ''} ${skill.description ?? ''}`
  return haystack.toLowerCase().includes(query)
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

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

export const anchorFor = anchorId
export const store = new Store()
