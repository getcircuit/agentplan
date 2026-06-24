<script lang="ts">
  // The Skills working column, an orchestrator, now master-detail below the
  // controls. Top to bottom: the Sources block (skill roots), the controls bar
  // (filter, facets, summary, collapse-all), the Skillsets block, then a
  // MasterDetail whose list is the namespace groups (one SkillGroup each, whose
  // bodies are selectable skill rows) and whose detail is the SkillDetail for the
  // selected skill. Selection lives in the store; this pane wires the store's
  // derived collections to the children and resolves the selected skill for the
  // detail. The Sources block stays exactly as today (its selectable migration is
  // a later bead).
  import { store } from './store.svelte'
  import PaneHeader from './lib/PaneHeader.svelte'
  import MasterDetail from './lib/MasterDetail.svelte'
  import SkillSources from './SkillSources.svelte'
  import SkillFilters from './SkillFilters.svelte'
  import SkillsetList from './SkillsetList.svelte'
  import SkillGroup from './SkillGroup.svelte'
  import SkillDetail from './SkillDetail.svelte'
  import { skillKey } from './skills'

  const config = $derived(store.config)
  const plan = $derived(store.plan)
  const groups = $derived(store.skillGroups)
  const facets = $derived(store.skillFacets)

  const selectedKey = $derived(store.selectedId('skills'))
  const selectedSkill = $derived(
    config?.skills.find((skill) => skillKey(skill) === selectedKey) ?? null,
  )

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
  <PaneHeader description="Toggle a skill, or set a whole namespace with its master control. An individual rule always wins over a group default." />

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

    <MasterDetail selected={selectedSkill != null}>
      {#snippet list()}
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
      {/snippet}

      {#snippet detail()}
        {#if selectedSkill}
          <SkillDetail skill={selectedSkill} />
        {/if}
      {/snippet}

      {#snippet empty()}
        <p>Select a skill to see why it resolves the way it does.</p>
      {/snippet}
    </MasterDetail>
  {/if}
{/if}
