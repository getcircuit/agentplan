<script lang="ts">
  // The Skills working column, an orchestrator, now master-detail below the
  // controls. Top to bottom: the Sources block (skill roots), the controls bar
  // (filter, facets, summary, collapse-all), the Skillsets block, then a
  // MasterDetail whose list is the namespace groups (one SkillGroup each, whose
  // bodies are selectable skill rows) and whose detail is EITHER the SkillDetail
  // for the selected skill OR the SourceDetail for the selected source root. The
  // two share the single detail column, dispatched by the selection key: a source
  // selection carries a `source:` prefix, a skill selection is the bare skill key.
  // Selection lives in the store; this pane wires the store's derived collections
  // to the children and resolves the selection for the detail. The Sources block
  // is also selectable now: its rows write `source:<path>` and open SourceDetail.
  import { store } from './store.svelte'
  import PaneHeader from './lib/PaneHeader.svelte'
  import MasterDetail from './lib/MasterDetail.svelte'
  import SkillSources from './SkillSources.svelte'
  import SkillFilters from './SkillFilters.svelte'
  import SkillsetList from './SkillsetList.svelte'
  import SkillGroup from './SkillGroup.svelte'
  import SkillDetail from './SkillDetail.svelte'
  import SourceDetail from './SourceDetail.svelte'
  import { skillKey } from './skills'

  const config = $derived(store.config)
  const plan = $derived(store.plan)
  const groups = $derived(store.skillGroups)
  const facets = $derived(store.skillFacets)

  const selectedId = $derived(store.selectedId('skills'))
  // A source selection is keyed `source:<path>`; anything else is a skill key.
  const selectedSourcePath = $derived(
    selectedId?.startsWith('source:') ? selectedId.slice('source:'.length) : null,
  )
  const selectedSource = $derived(
    selectedSourcePath != null
      ? (config?.sources.skills.find((source) => source.path === selectedSourcePath) ?? null)
      : null,
  )
  const selectedSkill = $derived(
    selectedSourcePath == null
      ? (config?.skills.find((skill) => skillKey(skill) === selectedId) ?? null)
      : null,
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

    <MasterDetail
      selected={selectedSkill != null || selectedSource != null}
      onBack={() => store.clearSelection('skills')}
    >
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
        {#if selectedSource}
          <SourceDetail source={selectedSource} />
        {:else if selectedSkill}
          <SkillDetail skill={selectedSkill} />
        {/if}
      {/snippet}

      {#snippet empty()}
        <p>Select a skill or source to see details.</p>
      {/snippet}
    </MasterDetail>
  {/if}
{/if}
