<script lang="ts">
  // The Skills working column, an orchestrator. Top to bottom: the Sources block
  // (skill roots), the controls bar (filter, facets, summary, collapse-all), the
  // Skillsets block, then skills grouped by namespace, one SkillGroup per
  // namespace. Each child owns its own slice; this pane only wires the store's
  // derived collections to them and renders the empty states.
  import { store } from './store.svelte'
  import PaneHeader from './lib/PaneHeader.svelte'
  import SkillSources from './SkillSources.svelte'
  import SkillFilters from './SkillFilters.svelte'
  import SkillsetList from './SkillsetList.svelte'
  import SkillGroup from './SkillGroup.svelte'

  const config = $derived(store.config)
  const plan = $derived(store.plan)
  const groups = $derived(store.skillGroups)
  const facets = $derived(store.skillFacets)

  // Whether every shown group is collapsed, so the controls button reads expand
  // vs collapse.
  const allCollapsed = $derived(
    groups.length > 0 && groups.every((group) => store.isGroupCollapsed('ns:' + group.namespace)),
  )

  // Whether any filter is narrowing the list, so the empty state can explain it.
  const filtering = $derived(
    Boolean(store.skillFilter.trim()) ||
      facets.on ||
      facets.off ||
      facets.mine ||
      facets.unmaterialized,
  )
</script>

{#if config}
  <PaneHeader description="Toggle a skill, set a namespace or source default with a master control, or reset your overrides. An individual rule always wins over a group default." />

  <SkillSources sources={config.sources.skills} />

  {#if !plan}
    <div class="placeholder">
      <p>No skill plan resolved yet.</p>
    </div>
  {:else}
    <SkillFilters {allCollapsed} />

    {#if config.skillsets.length > 0}
      <SkillsetList skillsets={config.skillsets} />
    {/if}

    {#if groups.length === 0}
      <div class="placeholder">
        {#if filtering}
          <p>No skills match the current filters.</p>
        {:else if store.allInherited}
          <p>You have inherited everything. Add your own skill source or rule to start customizing.</p>
        {:else}
          <p>No skills resolved.</p>
        {/if}
      </div>
    {:else}
      {#each groups as group (group.namespace)}
        <SkillGroup namespace={group.namespace} skills={group.skills} />
      {/each}
    {/if}
  {/if}
{/if}
