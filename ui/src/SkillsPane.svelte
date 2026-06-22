<script lang="ts">
  // The Skills working column. Top to bottom: a collapsible Sources block (skill
  // roots you can add or remove), a filter box, a Skillsets group of toggle
  // rows, then skills grouped by namespace. Each skill row is an accordion: the
  // strip carries the on/off toggle, name, the rule pill, a materialization
  // badge and a lock when inherited; the body explains the rule, the disk state
  // and the single action. Empty states are handled honestly: nothing generated
  // yet vs. everything inherited.
  import { store, anchorFor, type Exposure } from './store.svelte'
  import type { Skill } from './types'
  import CollapseGroup from './lib/CollapseGroup.svelte'
  import Accordion from './lib/Accordion.svelte'
  import Toggle from './lib/Toggle.svelte'
  import Badge from './lib/Badge.svelte'
  import Lock from './lib/Lock.svelte'

  const config = $derived(store.config)
  const plan = $derived(store.plan)
  const groups = $derived(store.skillGroups)

  // The Sources add-form. Local ephemeral state only; submitting posts and the
  // store re-renders from the response.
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

  function configLine(skill: Skill, target: 'enabled' | 'disabled'): string {
    return `"skills": { "${skillKey(skill)}": "${target}" }`
  }
</script>

{#if config}
  <CollapseGroup
    title="Sources"
    count={config.sources.skills.length}
    collapsed={store.isGroupCollapsed('skills-sources')}
    onToggle={() => store.toggleGroup('skills-sources')}
  >
    <div class="sources">
      {#if config.sources.skills.length === 0}
        <p class="muted">No extra skill roots. Add one to discover skills outside the defaults.</p>
      {/if}
      {#each config.sources.skills as source (source.exposure + ':' + source.path)}
        <div class="source-row">
          <span class="source-path">{source.path}</span>
          <Badge>{source.exposure ?? 'global'}</Badge>
          {#if source.provenance === 'inherited'}
            <Lock />
          {:else}
            <button
              type="button"
              class="link danger"
              onclick={() =>
                store.removeSkillSource(source.exposure ?? 'global', source.path)}
            >
              Remove
            </button>
          {/if}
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
        <button type="submit" class="add" disabled={!newSourcePath.trim()}>Add</button>
      </form>
    </div>
  </CollapseGroup>

  {#if !plan}
    <div class="placeholder">
      <p>Nothing generated yet. Click Generate to resolve the skill plan.</p>
    </div>
  {:else}
    <input
      class="filter"
      type="search"
      placeholder="Filter skills…"
      bind:value={store.skillFilter}
      aria-label="Filter skills"
    />

    {#if config.skillsets.length > 0}
      <CollapseGroup
        title="Skillsets"
        count={config.skillsets.length}
        collapsed={store.isGroupCollapsed('skillsets')}
        onToggle={() => store.toggleGroup('skillsets')}
      >
        <div class="skillsets">
          {#each config.skillsets as skillset (skillset.name)}
            <div class="skillset-row">
              <Toggle
                on={skillset.state === 'enabled'}
                label={`Toggle skillset ${skillset.name}`}
                onToggle={() =>
                  store.setSkillset(
                    skillset.name,
                    skillset.state === 'enabled' ? 'disabled' : 'enabled',
                  )}
              />
              <span class="skillset-name">{skillset.name}</span>
              <Badge>{skillset.state}</Badge>
            </div>
          {/each}
        </div>
      </CollapseGroup>
    {/if}

    {#if groups.length === 0}
      <div class="placeholder">
        {#if store.skillFilter.trim()}
          <p>No skills match “{store.skillFilter}”.</p>
        {:else if store.allInherited}
          <p>You have inherited everything. Add your own skill source or rule to start customizing.</p>
        {:else}
          <p>No skills resolved.</p>
        {/if}
      </div>
    {:else}
      {#each groups as group (group.namespace)}
        <CollapseGroup
          title={group.namespace}
          count={group.skills.length}
          collapsed={store.isGroupCollapsed('ns:' + group.namespace)}
          onToggle={() => store.toggleGroup('ns:' + group.namespace)}
        >
          <div class="skills">
            {#each group.skills as skill (skillKey(skill))}
              {@const key = skillKey(skill)}
              {@const on = skill.enabled === true}
              {@const inherited = isInherited(skill)}
              <Accordion
                id={anchorFor('skills', key)}
                open={store.isRowExpanded(key)}
                onToggle={() => store.toggleRow(key)}
              >
                {#snippet header()}
                  <span class="skill-name">{skill.name ?? key}</span>
                  {#if skill.reason}
                    <span class="reason" title="{skill.reason.via}: {skill.reason.pattern}">
                      {skill.reason.pattern}
                    </span>
                  {/if}
                  {#if skill.materialization}
                    <Badge>{skill.materialization}</Badge>
                  {/if}
                {/snippet}

                {#snippet trailing()}
                  {#if inherited}
                    <Lock />
                  {/if}
                  <Toggle
                    {on}
                    label={`Toggle skill ${key}`}
                    onToggle={() => store.setSkill(key, on ? 'disabled' : 'enabled')}
                  />
                {/snippet}

                <div class="detail">
                  <p class="desc">{skill.description ?? 'No description provided.'}</p>

                  <dl class="facts">
                    <dt>Rule</dt>
                    <dd>
                      {#if skill.reason}
                        <code>{skill.reason.pattern}</code>
                        <span class="via">via {skill.reason.via || 'default'}</span>
                        <span class="prov">{inherited ? 'inherited' : 'yours'}</span>
                      {:else}
                        <span class="muted">No rule matched (off by default).</span>
                      {/if}
                    </dd>

                    <dt>Disk</dt>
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
                      class="row-action"
                      onclick={() => store.setSkill(key, on ? 'disabled' : 'enabled')}
                    >
                      {#if on}
                        {inherited ? 'Override and disable' : 'Disable this skill'}
                      {:else}
                        {inherited ? 'Override and enable' : 'Enable this skill'}
                      {/if}
                    </button>
                    <code class="config-line"
                      >{configLine(skill, on ? 'disabled' : 'enabled')}</code
                    >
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
    gap: 0.4rem;
    padding: 0.2rem 0.3rem 0.4rem;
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

  .add-source {
    display: flex;
    gap: 0.4rem;
    margin-top: 0.2rem;
  }

  .add-source input {
    flex: 1;
    min-width: 0;
  }

  input,
  select {
    padding: 0.3rem 0.5rem;
    border: 1px solid var(--border);
    border-radius: 6px;
    background: var(--bg);
    color: var(--text);
    font: inherit;
  }

  input:focus-visible,
  select:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -1px;
  }

  .filter {
    width: 100%;
    margin: 0.5rem 0 0.7rem;
  }

  .skillsets,
  .skills {
    display: flex;
    flex-direction: column;
    gap: 0.1rem;
  }

  .skillset-row {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    padding: 0.35rem 0.4rem;
  }

  .skillset-name {
    flex: 1;
    min-width: 0;
  }

  .skill-name {
    font-weight: 500;
  }

  .reason {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    max-width: 16rem;
    padding: 0.05rem 0.4rem;
    border-radius: 4px;
    background: color-mix(in srgb, var(--text) 7%, transparent);
    color: var(--text-muted);
    font-family: var(--mono);
    font-size: 0.76em;
  }

  .detail {
    display: flex;
    flex-direction: column;
    gap: 0.7rem;
  }

  .desc {
    margin: 0;
    color: var(--text);
    line-height: 1.5;
  }

  .facts {
    display: grid;
    grid-template-columns: auto 1fr;
    gap: 0.2rem 0.8rem;
    margin: 0;
  }

  .facts dt {
    color: var(--text-faint);
    text-transform: uppercase;
    letter-spacing: 0.05em;
    font-size: 0.74em;
    padding-top: 0.1rem;
  }

  .facts dd {
    margin: 0;
  }

  .via {
    color: var(--text-muted);
    margin-left: 0.4rem;
    font-size: 0.88em;
  }

  .prov {
    margin-left: 0.4rem;
    color: var(--accent-text);
    font-size: 0.82em;
  }

  .action {
    display: flex;
    flex-direction: column;
    gap: 0.4rem;
    align-items: flex-start;
  }

  .row-action {
    padding: 0.3rem 0.8rem;
    border: 1px solid var(--border-strong);
    border-radius: 6px;
    background: var(--bg);
    color: var(--text);
    font: inherit;
    font-weight: 500;
    cursor: pointer;
  }

  .row-action:hover {
    background: var(--hover);
  }

  .config-line {
    display: block;
    color: var(--text-faint);
    font-family: var(--mono);
    font-size: 0.78em;
  }

  code {
    font-family: var(--mono);
    font-size: 0.85em;
  }

  .add {
    padding: 0.3rem 0.8rem;
    border: 1px solid transparent;
    border-radius: 6px;
    background: var(--accent);
    color: white;
    font: inherit;
    font-weight: 600;
    cursor: pointer;
  }

  .add:disabled {
    opacity: 0.5;
    cursor: default;
  }

  .link {
    border: none;
    background: transparent;
    color: var(--accent-text);
    font: inherit;
    cursor: pointer;
    padding: 0;
  }

  .link.danger {
    color: var(--danger);
  }

  .muted {
    color: var(--text-muted);
  }

  .placeholder {
    padding: 2rem 0.5rem;
    color: var(--text-muted);
    text-align: center;
  }
</style>
