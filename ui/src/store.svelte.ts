import { applyConfigOp, fetchState, pickPath, regenerate } from './api'
import type {
  ConfigOp,
  Exposure,
  McpServer,
  McpServerDef,
  McpServerEdit,
  Preference,
  ResolvedState,
  Skill,
  Skillset,
  Harness,
} from './types'
import * as select from './store-selectors'
import { ambientGroupState, anchorId, collectIssues, indexPreferences, mcpIntentKey, optimisticOn, skillIntentKey, skillsetIntentKey, harnessIntentKey, harnessReallyOn } from './store-selectors';
import type { GroupRule, Issue, SectionId } from './store-selectors';

export type { SectionId, GroupRule, Issue }

export const SECTIONS: Array<{ id: SectionId; label: string }> = [
  { id: 'skills', label: 'Skills' },
  { id: 'custom-agents', label: 'Custom Agents' },
  { id: 'mcp', label: 'MCP' },
  { id: 'instructions', label: 'Instructions' },
  { id: 'harnesses', label: 'Harnesses' },
]

type PendingRequest = {
  request: () => Promise<{ state: ResolvedState; warnings?: string[] }>
  intent?: [string, boolean]
  settle: () => void
}

// The store is state and intent: the canonical fields, the mutation methods that
// post and re-render, and thin `$derived` wiring over the pure selectors in
// store-selectors.ts. Heavy computation lives there, not here.
class Store {
  public state = $state<ResolvedState | null>(null)
  private pending = $state<PendingRequest[]>([])
  public busy = $derived(this.pending.length > 0)
  /** A hard error from the last request. Surfaced as a transient toast. */
  public error = $state<string | null>(null)
  /**
   * Non-error notices from the requests in the current batch (a custom-agent
   * capability skip, a stale-runtime warning). The server returns these in the
   * response `warnings` channel; surfaced as a transient toast the same way as
   * `error`, so the dashboard tells the user what the CLI would have printed.
   */
  public notices = $state<string[]>([])

  public section = $state<SectionId>('skills')
  /** Whether the floating issues tray is open. */
  public trayOpen = $state(false)

  /**
   * The row an issue navigation points at, by DOM id. The carrying row attaches
   * a scroll-and-flash reaction while it is the pending target, then clears this,
   * so the store never touches the DOM itself.
   */
  public pendingScrollAnchor = $state<string | null>(null)

  // Filter text for the skills pane only.
  public skillFilter = $state('')

  // Facet filters for the skills pane, composed with the text filter (all active
  // facets must match). `mine` is the "Show only my overrides" axis.
  public skillFacets = $state<select.SkillFacets>({
    on: false,
    off: false,
    mine: false,
    unmaterialized: false,
  })

  // Accordion + collapsible open-sets, keyed by a stable string. A row is
  // expanded when its key is present.
  public expandedRows = $state<Set<string>>(new Set())
  public collapsedGroups = $state<Set<string>>(new Set())

  // The selected item per section, keyed by section id. This is the master-detail
  // chassis state: a section's detail panel opens for its selected id, and a
  // missing or null entry means nothing is selected (the empty placeholder shows).
  // Selection is independent across sections, so switching panes keeps each
  // section's own selection. Plain reactive state, mirroring the open-set fields
  // above. Unused by panes today; this is the API the pane migrations will adopt.
  public selected = $state<Record<string, string | null>>({})

  /** Latest pending intent per control; completed requests cannot clear later edits. */
  public optimistic = $derived.by(() => {
    const intents: select.Optimistic = new Map()

    for (const entry of this.pending) {
      if (entry.intent) intents.set(...entry.intent)
    }
    return intents
  })

  public config = $derived(this.state?.config ?? null)
  public plan = $derived(this.state?.plan.skills ?? null)
  public disk = $derived(this.state?.disk ?? null)
  public configPath = $derived(this.state?.config.path ?? '')

  /** The custom-agents surface: declared source roots and resolved canonical agents. */
  public customAgents = $derived(this.state?.customAgents ?? null)

  /** The merged skill rule map, the source of truth for group rules and overrides. */
  public preferences = $derived<Preference[]>(this.state?.config.preferences ?? [])

  /** key -> rule, for O(1) group-rule and override lookups. */
  public preferenceByKey = $derived.by(() => indexPreferences(this.preferences))

  /** harnessId -> human harness name, sourced from config.harnesses. */
  public harnessLabels = $derived.by(() => select.harnessLabels(this.state))

  /** Every issue across every section, the one source of truth for problems. */
  public issues = $derived.by(() => collectIssues(this.state))

  /** Whether each section has at least one issue, for the sidebar health dot. */
  public sectionHasIssue = $derived.by(() => select.sectionHasIssue(this.issues))

  /** Per-section counts shown next to each sidebar destination. */
  public counts = $derived.by(() => select.sectionCounts(this.state))

  /** Skills grouped by source root in declared order, after the text filter and facets. */
  public skillGroups = $derived.by(() =>
    select.skillGroups(this.state, this.skillFilter, this.skillFacets, this.optimistic),
  )

  /** A summary line for the skills header: total, enabled, and your-override counts. */
  public skillSummary = $derived.by(() =>
    select.skillSummary(this.state, this.skillFilter, this.skillFacets, this.optimistic),
  )

  /** The member skills of each skillset, keyed by set name. */
  public skillsetMembers = $derived.by(() => select.skillsetMembers(this.state))

  /** Names of MCP servers whose materialized artifact drifted from the plan. */
  public driftedMcpServers = $derived.by(() => select.driftedMcpServers(this.state))

  /** True once the user has no skills, mcp, or sources of their own. */
  public allInherited = $derived.by(() => select.allInherited(this.state))

  /** Whether the user has ANY override across every surface; gates Reset changes. */
  public hasOverrides = $derived.by(() => select.hasOverrides(this.state))

  /** Initial reads share the queue so an older snapshot cannot overwrite a mutation. */
  public load() {
    return this.run(async () => ({ state: await fetchState() }))
  }

  public select(section: SectionId) {
    this.section = section
    this.trayOpen = false
  }

  public toggleTray() {
    this.trayOpen = !this.trayOpen
  }

  public closeTray() {
    this.trayOpen = false
  }

  public toggleRow(key: string) {
    this.expandedRows = toggleIn(this.expandedRows, key)
  }

  public isRowExpanded(key: string): boolean {
    return this.expandedRows.has(key)
  }

  public toggleGroup(key: string) {
    this.collapsedGroups = toggleIn(this.collapsedGroups, key)
  }

  public isGroupCollapsed(key: string): boolean {
    return this.collapsedGroups.has(key)
  }

  /**
   * Sets the selected item for a section. Selecting the already-selected id
   * clears the selection (a click on the open row closes its detail), so this
   * doubles as the deselect path. Named `selectItem` because `select` is already
   * the section switcher above; the master-detail chassis reads through
   * `selectedId`.
   */
  public selectItem(section: SectionId, id: string) {
    const current = this.selected[section] ?? null

    this.selected = { ...this.selected, [section]: current === id ? null : id }
  }

  /**
   * Clears a section's selection back to null. Unconditional, unlike
   * `selectItem`'s re-select toggle, so callers that only want to deselect do not
   * have to know the current id.
   */
  public clearSelection(section: SectionId) {
    if (this.selected[section] == null) return
    this.selected = { ...this.selected, [section]: null }
  }

  /** The selected item id for a section, or null when nothing is selected. */
  public selectedId(section: SectionId): string | null {
    return this.selected[section] ?? null
  }

  /** Flips one skills-pane facet on or off. Facets compose with the text filter. */
  public toggleSkillFacet(facet: keyof select.SkillFacets) {
    this.skillFacets = { ...this.skillFacets, [facet]: !this.skillFacets[facet] }
  }

  /**
   * Collapses or expands the skill groups under the controls bar (the skillsets
   * block and every source root group). Sources sits ABOVE the bar and is left
   * untouched, so its open/closed state is preserved across a collapse-all.
   */
  public setAllSkillGroupsCollapsed(collapsed: boolean) {
    const next = new Set(this.collapsedGroups)
    const keys = [
      'skillsets',
      ...this.skillGroups.map((group) => select.skillGroupCollapseKey(group.sourceRoot)),
    ]

    for (const key of keys) {
      if (collapsed) next.add(key)
      else next.delete(key)
    }

    this.collapsedGroups = next
  }

  /** Human harness name for an agent id, falling back to the id when unknown. */
  public harnessLabel(harnessId: string): string {
    return this.harnessLabels.get(harnessId) ?? harnessId
  }

  // Effective on/off readers: the pending optimistic intent when present, else
  // the authoritative value. Components read through these so a toggle flips
  // instantly and never waits on the round-trip.

  public skillOn(skill: Skill): boolean {
    return select.skillOn(skill, this.optimistic)
  }

  public skillsetOn(skillset: Skillset): boolean {
    return optimisticOn(this.optimistic, skillsetIntentKey(skillset.name), skillset.state === 'enabled')
  }

  public harnessOn(harness: Harness): boolean {
    return optimisticOn(this.optimistic, harnessIntentKey(harness.harnessId), harnessReallyOn(harness))
  }

  public mcpOn(server: McpServer): boolean {
    return optimisticOn(this.optimistic, mcpIntentKey(server.name), server.enabled)
  }

  // Preference readers. They read the merged rule map, never config files.

  /** The merged rule for an exact key, or null when nothing is declared for it. */
  public preference(key: string): Preference | null {
    return this.preferenceByKey.get(key) ?? null
  }

  /** Whether the user has set a rule at this exact key (not inherited, not absent). */
  public isUserRule(key: string): boolean {
    return this.preference(key)?.provenance === 'user'
  }

  /**
   * Writes a group rule minimally: a rule only exists to override the ambient
   * default. When the requested state already equals what the ambient cascade
   * gives this group, the rule would change nothing, so we unset any user rule
   * instead of writing a redundant one. Otherwise we write the override.
   */
  public setGroupRule(key: string, state: 'enabled' | 'disabled') {
    if (ambientGroupState(this.state, key) === state) {
      return this.unsetSkill(key)
    }

    return this.setSkill(key, state)
  }

  /**
   * Flips a group master from its current display state. A definite on/off
   * inverts. `mixed` (no group rule, children disagree) commits to the state AWAY
   * from the ambient default: committing TOWARD the ambient would write nothing
   * (setGroupRule unsets a rule equal to the default), leaving the master stuck on
   * mixed and the click a silent no-op. Going against the ambient always writes a
   * real override that resolves the master to a definite state.
   */
  public toggleGroupRule(key: string, display: GroupRule) {
    const ambient = ambientGroupState(this.state, key)
    const next: 'enabled' | 'disabled' =
      display === 'on'
        ? 'disabled'
        : display === 'off'
          ? 'enabled'
          : ambient === 'enabled'
            ? 'disabled'
            : 'enabled'

    return this.setGroupRule(key, next)
  }

  /** The tri-state a group master shows for a source root's path glob key. */
  public groupRule(key: string, childOns: boolean[]): GroupRule {
    return select.groupRule(this.preference(key), childOns)
  }

  /** The path glob key of the group a skill sits under, or null outside every declared root. */
  public groupKeyOf(skill: Skill): string | null {
    return select.groupKeyOf(this.state, skill)
  }

  /** The skills a source root loads (those core tagged with this root as their source root). */
  public sourceMembers(source: { path: string }): Skill[] {
    return select.sourceMembers(this.state, source.path)
  }

  /** How many of a group's members diverge from the group rule's intent. */
  public groupExceptions(key: string, members: Skill[]): number {
    return select.groupExceptions(this.preference(key), members, this.optimistic)
  }

  /** Whether a skill's winning rule is a user-set exact key (an "edited" row). */
  public isSkillOverridden(skill: Skill): boolean {
    return select.isSkillOverridden(skill)
  }

  /**
   * The exact key to unset when resetting a user-overridden skill, or null when
   * the winning rule is not an exact user key (so there is nothing row-local to
   * reset; the group rule owns it).
   */
  public skillResetKey(skill: Skill): string | null {
    if (!this.isSkillOverridden(skill)) return null
    return skill.reason?.pattern ?? null
  }

  /** Whether a harness gate is user-set (an "edited" harness row). */
  public isHarnessOverridden(harness: Harness): boolean {
    return harness.provenance === 'user'
  }

  /** How a skillset member's state is currently decided, for the expanded set row. */
  public skillsetMemberStatus(
    skill: Skill,
    setName: string,
  ): 'via-set' | 'your-override' | 'more-specific' {
    return select.skillsetMemberStatus(skill, setName)
  }

  /** Open the destination section and request the offending row be scrolled into view. */
  public goToIssue(issue: Issue) {
    this.section = issue.section
    this.trayOpen = false
    this.pendingScrollAnchor = issue.anchor
    // In the master-detail sections selection drives the detail, so an issue that
    // points at a skill row must select it: the detail is what scrolls into view
    // and flashes. Resolve the anchor back to a skill by its stable key and select
    // it, then reveal its source root group so the row is on screen too.
    if (issue.section === 'skills' && issue.anchor) {
      const skill = this.state?.config.skills.find(
        (candidate) => anchorId('skills', select.skillKeyOf(candidate)) === issue.anchor,
      )

      if (skill) {
        this.selected = { ...this.selected, skills: select.skillKeyOf(skill) }
        const groupKey = select.skillGroupCollapseKey(skill.sourceRoot ?? null)

        this.collapsedGroups = new Set(
          [...this.collapsedGroups].filter((key) => key !== groupKey),
        )
      }
    }

    // The custom-agents section is also master-detail: an agent selection is the
    // bare agent name, so resolve the anchor back to the agent and select it, the
    // same way the skills branch reveals its row.
    if (issue.section === 'custom-agents' && issue.anchor) {
      const agent = this.state?.customAgents.agents.find(
        (candidate) => anchorId('custom-agents', candidate.name) === issue.anchor,
      )

      if (agent) {
        this.selected = { ...this.selected, 'custom-agents': agent.name }
      }
    }
  }

  /** Clears the pending scroll request once the carrying row has reacted to it. */
  public clearPendingScroll() {
    this.pendingScrollAnchor = null
  }

  public dismissError() {
    this.error = null
  }

  public dismissNotices() {
    this.notices = []
  }

  // Mutations keep request order and re-render from each response.

  public setSkill(key: string, state: 'enabled' | 'disabled') {
    return this.mutate({ kind: 'skill.set', key, state }, [
      skillIntentKey(key), state === 'enabled',
    ])
  }

  public unsetSkill(key: string) {
    return this.mutate({ kind: 'skill.unset', key })
  }

  public setSkillset(name: string, state: 'enabled' | 'disabled') {
    return this.mutate({ kind: 'skillset.set', name, state }, [
      skillsetIntentKey(name), state === 'enabled',
    ])
  }

  public setHarness(harnessId: string, state: 'enabled' | 'disabled') {
    return this.mutate({ kind: 'harness.set', harnessId, state }, [
      harnessIntentKey(harnessId), state === 'enabled',
    ])
  }

  /** Removes the user gate for a harness, reverting it to the inherited default. */
  public unsetHarness(harnessId: string) {
    return this.mutate({ kind: 'harness.unset', harnessId })
  }

  public addSkillSource(exposure: Exposure, path: string) {
    return this.mutate({ kind: 'source.skill.add', exposure, path })
  }

  /** Opens the OS folder/file dialog and returns the chosen workspace-relative path, or null on cancel. */
  public pickPath(kind: 'folder' | 'file') {
    return pickPath(kind)
  }

  public removeSkillSource(exposure: Exposure, path: string) {
    return this.mutate({ kind: 'source.skill.remove', exposure, path })
  }

  public addInstructionSource(pattern: string) {
    return this.mutate({ kind: 'source.instruction.add', pattern })
  }

  public removeInstructionSource(pattern: string, harnesses?: string[]) {
    return this.mutate({
      kind: 'source.instruction.remove',
      pattern,
      ...(harnesses && { harnesses }),
    })
  }

  public setMcpServer(name: string, server: McpServerDef) {
    return this.mutate({ kind: 'mcp.set', name, server })
  }

  /** Field-level edit; sends only changed fields so untouched secrets survive. */
  public editMcpServer(name: string, changes: McpServerEdit) {
    return this.mutate({ kind: 'mcp.edit', name, changes })
  }

  public removeMcpServer(name: string) {
    return this.mutate({ kind: 'mcp.remove', name })
  }

  public setMcpEnabled(name: string, enabled: boolean) {
    return this.mutate({ kind: 'mcp.enable', name, enabled }, [mcpIntentKey(name), enabled])
  }

  /** Strips every user override, reverting all surfaces to the inherited base. */
  public resetChanges() {
    return this.mutate({ kind: 'config.reset' })
  }

  /**
   * Runs a full server-side regenerate over the current config and re-renders
   * from the returned state. The config is not edited, so there is no optimistic
   * entry to clear; this is a full resync after an out-of-band config edit.
   */
  public regenerate() {
    return this.run(regenerate)
  }

  private mutate(op: ConfigOp, intent?: [string, boolean]) {
    return this.run(() => applyConfigOp(op), intent)
  }

  /** Every accepted request settles in order, including requests queued during failures. */
  private run(request: PendingRequest['request'], intent?: [string, boolean]) {
    const idle = this.pending.length === 0
    const completion = new Promise<void>((settle) => {
      this.pending.push({ request, intent, settle })
    })

    if (idle) {
      this.error = null
      this.notices = []
      void this.drain()
    }
    return completion
  }

  private async drain() {
    while (this.pending.length) {
      const entry = this.pending[0]

      try {
        // Requests write one config file; each response must precede the next write.
        // oxlint-disable-next-line no-await-in-loop
        const result = await entry.request()

        this.state = result.state
        // A later success in this batch must not hide an earlier edit's warning.
        this.notices = [...new Set([...this.notices, ...(result.warnings ?? [])])]
      } catch (err) {
        // A later success in this batch must not hide a failed edit.
        this.error = messageOf(err)
      } finally {
        this.pending.shift()
        entry.settle()
      }
    }
  }

}

function toggleIn(set: Set<string>, key: string): Set<string> {
  const next = new Set(set)

  if (next.has(key)) next.delete(key)
  else next.add(key)
  return next
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

export const anchorFor = anchorId
export const store = new Store()
