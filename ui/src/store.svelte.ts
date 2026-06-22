import { applyConfigOp, fetchState, generate } from './api'
import type {
  Change,
  ConfigOp,
  Diagnostic,
  Exposure,
  McpServer,
  McpServerDef,
  ResolvedState,
  Skill,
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

/** The result summary the Generate button shows briefly after a run. */
export type GenerateResult = {
  written: number
  removed: number
  linked: number
  unlinked: number
}

const namespaceOf = (source: string | undefined): string =>
  (source ?? '').split(':')[0] || 'other'

/** A target is on when explicitly enabled, or detected and not disabled. */
export const targetOn = (target: Target): boolean =>
  target.state === 'enabled' || (target.state === 'inherit' && target.active)

/** A stable, query-safe DOM id for the row an issue points at. */
const anchorId = (section: SectionId, key: string): string =>
  `row-${section}-${key.replace(/[^a-zA-Z0-9_-]/g, '_')}`

function summarize(changes: Change[]): GenerateResult {
  const result: GenerateResult = { written: 0, removed: 0, linked: 0, unlinked: 0 }
  for (const change of changes) result[change.verb] += 1
  return result
}

class Store {
  state = $state<ResolvedState | null>(null)
  busy = $state(false)
  /** A hard error from the last request. Surfaced as a transient toast. */
  error = $state<string | null>(null)

  section = $state<SectionId>('skills')
  /** Whether the floating issues tray is open. */
  trayOpen = $state(false)
  /** The last Generate summary, or null. Cleared on the next mutation. */
  generateResult = $state<GenerateResult | null>(null)

  // Filter text for the skills pane only.
  skillFilter = $state('')

  // Accordion + collapsible open-sets, keyed by a stable string. A row is
  // expanded when its key is present.
  expandedRows = $state<Set<string>>(new Set())
  collapsedGroups = $state<Set<string>>(new Set())

  config = $derived(this.state?.config ?? null)
  plan = $derived(this.state?.plan.skills ?? null)
  disk = $derived(this.state?.disk ?? null)
  configPath = $derived(this.state?.config.path ?? '')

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

  /** Skills grouped by namespace, sorted, each filtered by the search box. */
  skillGroups = $derived.by<Array<{ namespace: string; skills: Skill[] }>>(() => {
    const config = this.state?.config
    if (!config) return []
    const query = this.skillFilter.trim().toLowerCase()
    const byNamespace = new Map<string, Skill[]>()
    for (const skill of config.skills) {
      if (query && !skillMatchesFilter(skill, query)) continue
      const namespace = namespaceOf(skill.source)
      const bucket = byNamespace.get(namespace) ?? []
      bucket.push(skill)
      byNamespace.set(namespace, bucket)
    }
    return [...byNamespace.entries()]
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([namespace, skills]) => ({ namespace, skills }))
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
    return this.mutate({ kind: 'skill.set', key, state })
  }

  unsetSkill(key: string) {
    return this.mutate({ kind: 'skill.unset', key })
  }

  setSkillset(name: string, state: 'enabled' | 'disabled') {
    return this.mutate({ kind: 'skillset.set', name, state })
  }

  setTarget(agentId: string, state: 'enabled' | 'disabled') {
    return this.mutate({ kind: 'target.set', agentId, state })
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

  removeMcpServer(name: string) {
    return this.mutate({ kind: 'mcp.remove', name })
  }

  setMcpEnabled(name: string, enabled: boolean) {
    return this.mutate({ kind: 'mcp.enable', name, enabled })
  }

  private async mutate(op: ConfigOp) {
    await this.run(async () => {
      const result = await applyConfigOp(op)
      return { state: result.state }
    })
  }

  async generate() {
    await this.run(async () => {
      const result = await generate()
      return { state: result.state, generated: summarize(result.changes) }
    })
  }

  /** One in-flight request at a time; re-render from the returned state. */
  private async run(
    request: () => Promise<{ state: ResolvedState; generated?: GenerateResult }>,
  ) {
    if (this.busy) return
    this.busy = true
    this.error = null
    this.generateResult = null
    try {
      const result = await request()
      this.state = result.state
      this.generateResult = result.generated ?? null
      if (result.generated) {
        setTimeout(() => {
          if (this.generateResult === result.generated) this.generateResult = null
        }, 4000)
      }
    } catch (err) {
      this.error = messageOf(err)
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
