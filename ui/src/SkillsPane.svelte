<script lang="ts">
  // The Skills working column. Top to bottom: a Sources block (skill roots, each
  // user root with a master control over its `source:<root>` rule), a controls
  // bar (search, facet chips, collapse-all, a summary line), a Skillsets block
  // (expandable to members, with the precedence stated once), then skills grouped
  // by namespace. Each namespace header carries a tri-state master over `<ns>:*`.
  //
  // Every skill row is an authority-tier pipeline: Declared (toggle + provenance)
  // on the trailing edge, Resolves-to (the winning rule) in the body, On-disk
  // (materialization) as a quiet badge. A user override shows an accent pip and a
  // "Reset to default" action; bulk and individual rules coexist by precedence:
  // an exact key beats `<ns>:*`/`source:` beats `*`.
  import { store, anchorFor, type Exposure } from './store.svelte'
  import type { Skill, Source } from './types'
  import CollapseGroup from './lib/CollapseGroup.svelte'
  import Accordion from './lib/Accordion.svelte'
  import Toggle from './lib/Toggle.svelte'
  import Badge from './lib/Badge.svelte'
  import Lock from './lib/Lock.svelte'
  import MasterControl from './lib/MasterControl.svelte'
  import EditedPip from './lib/EditedPip.svelte'
  import PaneHeader from './lib/PaneHeader.svelte'

  const config = $derived(store.config)
  const plan = $derived(store.plan)
  const groups = $derived(store.skillGroups)
  const facets = $derived(store.skillFacets)
  const summary = $derived(store.skillSummary)

  // All declared skill roots, grouped by exposure so each root shows where it
  // links and whether it exists on disk.
  const sourceGroups = $derived.by<Array<{ exposure: Exposure; sources: Source[] }>>(() => {
    const byExposure: Record<Exposure, Source[]> = { global: [], scoped: [] }
    for (const source of config?.sources.skills ?? []) {
      byExposure[source.exposure ?? 'global'].push(source)
    }
    return (['global', 'scoped'] as const)
      .filter((exposure) => byExposure[exposure].length > 0)
      .map((exposure) => ({ exposure, sources: byExposure[exposure] }))
  })

  // The Sources add-form. Local ephemeral state only.
  let newSourcePath = $state('')
  let newSourceExposure = $state<Exposure>('global')

  function addSource() {
    const path = newSourcePath.trim()
    if (!path) return
    store.addSkillSource(newSourceExposure, path)
    newSourcePath = ''
  }

  const skillKey = (skill: Skill): string => skill.source ?? skill.name ?? ''
  const isInherited = (skill: Skill): boolean => skill.provenance === 'inherited'

  // The on-states of a group's children, for the master tri-state.
  const childOns = (skills: Skill[]): boolean[] => skills.map((skill) => store.skillOn(skill))

  // Writes a wildcard rule for a whole namespace, minimally: setGroupRule unsets
  // any user rule when the target equals the ambient default, so it never writes a
  // redundant `<ns>:*` that just restates the cascade.
  function setNamespace(namespace: string, next: 'enabled' | 'disabled') {
    store.setGroupRule(`${namespace}:*`, next)
  }

  // Writes a whole-source-root rule, minimally. Sources are addressed by
  // `source:<root>`; setGroupRule drops a redundant rule the same way.
  function setSourceRoot(root: string, next: 'enabled' | 'disabled') {
    store.setGroupRule(`source:${root}`, next)
  }

  const FACET_LABELS = [
    { key: 'on', label: 'On' },
    { key: 'off', label: 'Off' },
    { key: 'mine', label: 'Mine' },
    { key: 'unmaterialized', label: 'Unmaterialized' },
  ] as const

  // Whether every shown group is collapsed, so the button reads expand vs collapse.
  const allCollapsed = $derived(
    groups.length > 0 && groups.every((group) => store.isGroupCollapsed('ns:' + group.namespace)),
  )

  // A quiet annotation for members governed by a more specific rule than this
  // group's wildcard, so the master toggle does not control them. Empty when the
  // group rule covers every member.
  const exceptionsNote = (count: number): string =>
    count === 1 ? '1 set elsewhere' : `${count} set elsewhere`
</script>

{#if config}
  <PaneHeader description="Toggle a skill, set a namespace or source default with a master control, or reset your overrides. An individual rule always wins over a group default." />

  <CollapseGroup
    title="Sources"
    count={config.sources.skills.length}
    collapsed={store.isGroupCollapsed('skills-sources')}
    onToggle={() => store.toggleGroup('skills-sources')}
  >
    <div class="sources">
      {#if sourceGroups.length === 0}
        <p class="muted">
          No skill roots declared. A skill root is a directory agentplan scans for
          skills; add one to discover skills outside the defaults.
        </p>
      {/if}
      {#each sourceGroups as group (group.exposure)}
        <div class="source-group">
          <span class="exposure-label">
            {group.exposure === 'global' ? 'Global (linked directly)' : 'Scoped (namespaced)'}
          </span>
          {#each group.sources as source (source.path)}
            {@const rootKey = 'source:' + source.path}
            {@const userRule = store.isUserRule(rootKey)}
            {@const rootExceptions = store.groupExceptions(rootKey, store.sourceRootMembers(source.path))}
            <div class="source-row">
              {#if source.provenance === 'user'}
                <MasterControl
                  state={store.groupRule(rootKey, [])}
                  label={`Toggle source root ${source.path}`}
                  onToggle={(next) => setSourceRoot(source.path, next)}
                />
              {/if}
              <span class="source-path" class:missing={source.exists === false}>{source.path}</span>
              {#if source.provenance === 'user' && rootExceptions > 0}
                <span class="exceptions" title="Members governed by a more specific rule, not by this source toggle">
                  {exceptionsNote(rootExceptions)}
                </span>
              {/if}
              {#if source.exists === false}
                <Badge role="danger" title="The root directory does not exist on disk">
                  not found
                </Badge>
              {/if}
              {#if userRule}
                <button
                  type="button"
                  class="link"
                  title="Remove the whole-root rule; members fall back to their own rules"
                  onclick={() => store.unsetSkill(rootKey)}
                >
                  Reset root
                </button>
              {/if}
              {#if source.provenance === 'inherited'}
                <Lock />
              {:else}
                <button
                  type="button"
                  class="danger"
                  onclick={() =>
                    store.removeSkillSource(source.exposure ?? 'global', source.path)}
                >
                  Remove
                </button>
              {/if}
            </div>
          {/each}
        </div>
      {/each}

      <form class="add-source" onsubmit={(event) => { event.preventDefault(); addSource() }}>
        <input
          type="text"
          placeholder="Path to a skills root"
          bind:value={newSourcePath}
          aria-label="New skill source path"
        />
        <select bind:value={newSourceExposure} aria-label="Exposure">
          <option value="global">global</option>
          <option value="scoped">scoped</option>
        </select>
        <button type="submit" class="primary" disabled={!newSourcePath.trim()}>Add</button>
      </form>
    </div>
  </CollapseGroup>

  {#if !plan}
    <div class="placeholder">
      <p>Nothing generated yet. Click Generate to resolve the skill plan.</p>
    </div>
  {:else}
    <div class="controls">
      <input
        class="filter"
        type="search"
        placeholder="Filter skills…"
        bind:value={store.skillFilter}
        aria-label="Filter skills"
      />
      <div class="facets" role="group" aria-label="Filter by state">
        {#each FACET_LABELS as facet (facet.key)}
          <button
            type="button"
            class="chip"
            class:active={facets[facet.key]}
            aria-pressed={facets[facet.key]}
            onclick={() => store.toggleSkillFacet(facet.key)}
          >
            {facet.label}
          </button>
        {/each}
      </div>
      <button
        type="button"
        class="link collapse-all"
        onclick={() => store.setAllSkillGroupsCollapsed(!allCollapsed)}
      >
        {allCollapsed ? 'Expand all' : 'Collapse all'}
      </button>
    </div>

    <p class="summary">
      Showing {summary.shown} of {summary.total}
      <span class="dot-sep">·</span>
      {summary.enabled} enabled
      <span class="dot-sep">·</span>
      {summary.mine} yours
    </p>

    {#if config.skillsets.length > 0}
      <CollapseGroup
        title="Skillsets"
        count={config.skillsets.length}
        collapsed={store.isGroupCollapsed('skillsets')}
        onToggle={() => store.toggleGroup('skillsets')}
      >
        <p class="precedence">
          An individual skill's own rule wins over a skillset. Toggling a skillset
          sets the default for its members.
        </p>
        <div class="skillsets">
          {#each config.skillsets as skillset (skillset.name)}
            {@const setOn = store.skillsetOn(skillset)}
            {@const members = store.skillsetMembers.get(skillset.name) ?? []}
            {@const rowKey = 'skillset:' + skillset.name}
            <Accordion
              open={members.length > 0 && store.isRowExpanded(rowKey)}
              onToggle={() => store.toggleRow(rowKey)}
            >
              {#snippet header()}
                <span class="skillset-name">{skillset.name}</span>
                <span class="member-count">{members.length} member{members.length === 1 ? '' : 's'}</span>
                {#if skillset.state === 'inherit'}
                  <Badge role="quiet" title="No explicit rule; members fall back to their own rules">
                    default
                  </Badge>
                {/if}
              {/snippet}

              {#snippet trailing()}
                <Toggle
                  on={setOn}
                  label={`Toggle skillset ${skillset.name}`}
                  onToggle={() =>
                    store.setSkillset(skillset.name, setOn ? 'disabled' : 'enabled')}
                />
              {/snippet}

              <ul class="members">
                {#each members as member (skillKey(member))}
                  {@const status = store.skillsetMemberStatus(member, skillset.name)}
                  <li class="member">
                    <span class="member-name">{member.name ?? skillKey(member)}</span>
                    {#if status === 'via-set'}
                      <Badge title="This skillset's rule is what resolves this member">
                        via this set
                      </Badge>
                    {:else if status === 'your-override'}
                      <Badge title="Your own rule for this skill wins over the set">
                        your override wins
                      </Badge>
                    {:else}
                      <Badge title="A more specific rule wins over this set">
                        more specific
                      </Badge>
                    {/if}
                  </li>
                {/each}
              </ul>
            </Accordion>
          {/each}
        </div>
      </CollapseGroup>
    {/if}

    {#if groups.length === 0}
      <div class="placeholder">
        {#if store.skillFilter.trim() || facets.on || facets.off || facets.mine || facets.unmaterialized}
          <p>No skills match the current filters.</p>
        {:else if store.allInherited}
          <p>You have inherited everything. Add your own skill source or rule to start customizing.</p>
        {:else}
          <p>No skills resolved.</p>
        {/if}
      </div>
    {:else}
      {#each groups as group (group.namespace)}
        {@const nsKey = group.namespace + ':*'}
        {@const nsUserRule = store.isUserRule(nsKey)}
        {@const nsExceptions = store.groupExceptions(nsKey, group.skills)}
        <CollapseGroup
          title={group.namespace}
          count={group.skills.length}
          collapsed={store.isGroupCollapsed('ns:' + group.namespace)}
          onToggle={() => store.toggleGroup('ns:' + group.namespace)}
        >
          {#snippet lead()}
            <MasterControl
              state={store.groupRule(nsKey, childOns(group.skills))}
              label={`Toggle namespace ${group.namespace}`}
              onToggle={(next) => setNamespace(group.namespace, next)}
            />
          {/snippet}
          {#snippet trailing()}
            {#if nsExceptions > 0}
              <span class="exceptions" title="Members governed by a more specific rule, not by this group toggle">
                {exceptionsNote(nsExceptions)}
              </span>
            {/if}
            {#if nsUserRule}
              <button
                type="button"
                class="link"
                title="Remove the namespace rule; skills fall back to their own rules"
                onclick={() => store.unsetSkill(nsKey)}
              >
                Reset group
              </button>
            {/if}
          {/snippet}

          <div class="skills">
            {#each group.skills as skill (skillKey(skill))}
              {@const key = skillKey(skill)}
              {@const on = store.skillOn(skill)}
              {@const inherited = isInherited(skill)}
              {@const overridden = store.isSkillOverridden(skill)}
              {@const resetKey = store.skillResetKey(skill)}
              <Accordion
                id={anchorFor('skills', key)}
                open={store.isRowExpanded(key)}
                onToggle={() => store.toggleRow(key)}
              >
                {#snippet header()}
                  <span class="skill-name">{skill.name ?? key}</span>
                  {#if skill.reason}
                    <span class="reason" title="Resolves to: {skill.reason.via}: {skill.reason.pattern}">
                      {skill.reason.pattern}
                    </span>
                  {/if}
                  {#if skill.materialization}
                    <Badge role="quiet" title="How this skill is materialized on disk">
                      {skill.materialization}
                    </Badge>
                  {/if}
                {/snippet}

                {#snippet trailing()}
                  <span class="provenance-slot">
                    {#if overridden}
                      <EditedPip title="You overrode this skill" />
                    {:else if inherited}
                      <Lock />
                    {/if}
                  </span>
                  <Toggle
                    {on}
                    label={`Toggle skill ${key}`}
                    onToggle={() => store.setSkill(key, on ? 'disabled' : 'enabled')}
                  />
                {/snippet}

                <div class="detail">
                  <p class="desc">{skill.description ?? 'No description provided.'}</p>

                  <dl class="facts">
                    <dt>Declared</dt>
                    <dd>
                      {on ? 'Enabled' : 'Disabled'}
                    </dd>

                    <dt>Resolves to</dt>
                    <dd>
                      {#if skill.reason}
                        <code>{skill.reason.pattern}</code>
                        <span class="via">via {skill.reason.via || 'default'}</span>
                      {:else}
                        <span class="muted">No rule matched (off by default).</span>
                      {/if}
                    </dd>

                    <dt>On disk</dt>
                    <dd>
                      {skill.materialization
                        ? `Materialized as ${skill.materialization}.`
                        : on
                          ? 'Enabled but not yet materialized. Regenerate to apply.'
                          : 'Not materialized.'}
                    </dd>
                  </dl>

                  <div class="action">
                    <button
                      type="button"
                      class="secondary"
                      onclick={() => store.setSkill(key, on ? 'disabled' : 'enabled')}
                    >
                      {#if on}
                        {inherited && !overridden ? 'Override and disable' : 'Disable this skill'}
                      {:else}
                        {inherited && !overridden ? 'Override and enable' : 'Enable this skill'}
                      {/if}
                    </button>
                    {#if resetKey}
                      <button
                        type="button"
                        class="link"
                        title="Remove your rule; falls back to the namespace, source, or base default"
                        onclick={() => store.unsetSkill(resetKey)}
                      >
                        Reset to default
                      </button>
                    {/if}
                  </div>
                </div>
              </Accordion>
            {/each}
          </div>
        </CollapseGroup>
      {/each}
    {/if}
  {/if}
{/if}

<style>
  .sources {
    display: flex;
    flex-direction: column;
    gap: 0.6rem;
    padding: 0.2rem 0.3rem 0.4rem;
  }

  .source-group {
    display: flex;
    flex-direction: column;
    gap: 0.3rem;
  }

  .exposure-label {
    text-transform: uppercase;
    letter-spacing: 0.05em;
    font-size: 0.72em;
    color: var(--default-fg-subdued);
  }

  .source-row {
    display: flex;
    align-items: center;
    gap: 0.5rem;
  }

  .source-path {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-family: var(--mono);
    font-size: 0.85em;
  }

  .source-path.missing {
    color: var(--critical-bg-emphasis);
  }

  .add-source {
    display: flex;
    gap: 0.4rem;
    margin-top: 0.2rem;
  }

  .add-source input {
    flex: 1;
    min-width: 0;
  }

  .controls {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: var(--space-2);
    margin: 0 0 var(--space-3);
  }

  .filter {
    flex: 1;
    min-width: 10rem;
  }

  .facets {
    display: flex;
    gap: 0.3rem;
  }

  /* The active facet keeps its brand tint even on hover; the shared chip hover
     would otherwise win on specificity. */
  .chip.active,
  .chip.active:hover {
    background: var(--brand-bg-neutral);
    border-color: transparent;
    color: var(--brand-fg-emphasis);
    font-weight: 600;
  }

  .collapse-all {
    white-space: nowrap;
  }

  .summary {
    margin: 0 0 var(--space-5);
    color: var(--default-fg-muted);
    font-size: 0.84em;
    font-variant-numeric: tabular-nums;
  }

  .dot-sep {
    color: var(--default-fg-subdued);
    margin: 0 0.15rem;
  }

  .precedence {
    margin: 0.1rem 0 var(--space-3);
    color: var(--default-fg-muted);
    font-size: 0.84em;
    line-height: 1.45;
  }

  .skillsets,
  .skills {
    display: flex;
    flex-direction: column;
    gap: 0.1rem;
  }

  .skillset-name,
  .skill-name {
    font-weight: 500;
  }

  .member-count {
    color: var(--default-fg-subdued);
    font-size: 0.82em;
    font-variant-numeric: tabular-nums;
  }

  .members {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 0.25rem;
  }

  .member {
    display: flex;
    align-items: center;
    gap: 0.5rem;
  }

  .member-name {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .reason {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    max-width: 16rem;
    padding: 0.05rem 0.4rem;
    border-radius: 4px;
    background: color-mix(in srgb, var(--default-fg-emphasis) 7%, transparent);
    color: var(--default-fg-muted);
    font-family: var(--mono);
    font-size: 0.76em;
  }

  /* The trailing edge is a fixed pipeline: a reserved provenance column (lock or
     pip, transparent when neither) then the toggle, so the toggle lands at the
     same x on every row. */
  .provenance-slot {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 0.85rem;
    flex-shrink: 0;
  }

  .detail {
    display: flex;
    flex-direction: column;
    gap: 0.7rem;
  }

  .desc {
    margin: 0;
    color: var(--default-fg-emphasis);
    line-height: 1.5;
  }

  .facts {
    display: grid;
    grid-template-columns: auto 1fr;
    gap: 0.2rem 0.8rem;
    margin: 0;
  }

  .facts dt {
    color: var(--default-fg-subdued);
    text-transform: uppercase;
    letter-spacing: 0.05em;
    font-size: 0.74em;
    padding-top: 0.1rem;
  }

  .facts dd {
    margin: 0;
  }

  .via {
    color: var(--default-fg-muted);
    margin-left: 0.4rem;
    font-size: 0.88em;
  }

  .action {
    display: flex;
    gap: 0.7rem;
    align-items: center;
  }

  /* A quiet note that some group members are governed by a more specific rule, so
     the master toggle does not control them. Kept muted, never a loud badge. */
  .exceptions {
    color: var(--default-fg-subdued);
    font-size: 0.78em;
    white-space: nowrap;
  }
</style>
