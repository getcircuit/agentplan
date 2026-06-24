<script lang="ts">
  // The Skills working column, an orchestrator. Below a full-width PaneHeader sits
  // a MasterDetail: the LIST column holds the whole index top to bottom (the
  // Sources block, the controls bar, the Skillsets block, then the namespace
  // groups, each a SkillGroup whose body is selectable skill rows), and the DETAIL
  // column on the right shows EITHER the SkillDetail for the selected skill OR the
  // SourceDetail for the selected source root. The two share the single detail
  // column, dispatched by the selection key: a source selection carries a
  // `source:` prefix, a skill selection is the bare skill key. Selection lives in
  // the store; this pane wires the store's derived collections to the children and
  // resolves the selection for the detail. The Sources block is also selectable:
  // its rows write `source:<path>` and open SourceDetail.
  import { store } from './store.svelte'
  import PaneHeader from './lib/PaneHeader.svelte'
  import MasterDetail from './lib/MasterDetail.svelte'
  import SkillSources from './SkillSources.svelte'
  import SkillSourceAddForm from './SkillSourceAddForm.svelte'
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

  // The add-source form is its own detail-panel state (like McpPane's `adding`).
  // Opening it clears any selection; the moment a skill or source row is selected,
  // `selectedSkill`/`selectedSource` becomes non-null and wins the detail dispatch
  // below, so the form is replaced without an effect or any row rewiring.
  let addingSource = $state(false)

  function openAddSource() {
    addingSource = true
    store.clearSelection('skills')
  }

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

  <MasterDetail
    selected={selectedSkill != null || selectedSource != null || addingSource}
    onBack={() => {
      addingSource = false
      store.clearSelection('skills')
    }}
  >
    {#snippet list()}
      <div class="zone zone-sources">
        <SkillSources sources={config.sources.skills} onAddRoot={openAddSource} />
      </div>

      {#if !plan}
        <div class="placeholder">
          <p>No skill plan resolved yet.</p>
        </div>
      {:else}
        <div class="zone zone-controls">
          <SkillFilters {allCollapsed} />
        </div>

        <div class="zone zone-skills">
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
        </div>
      {/if}
    {/snippet}

    {#snippet detail()}
      {#if selectedSkill}
        <SkillDetail skill={selectedSkill} />
      {:else if selectedSource}
        <SourceDetail source={selectedSource} />
      {:else if addingSource}
        <SkillSourceAddForm
          onSaved={() => (addingSource = false)}
          onCancel={() => (addingSource = false)}
        />
      {/if}
    {/snippet}

    {#snippet empty()}
      <p>Select a skill or source to see details.</p>
    {/snippet}
  </MasterDetail>
{/if}

<style>
  /* The list column reads as three distinct blocks: (a) Sources, (b) the skills
     controls + summary, (c) the namespace groups. A subtle divider plus one
     consistent vertical rhythm sets each zone off from the next, so the column
     scans as stacked blocks rather than one run-on list. All three share the same
     left rail: their content (CollapseGroup eyebrows, source rows, filter input,
     summary, group headers) already lands on the same edge, so the zones only add
     vertical structure, never horizontal indentation. */
  .zone-controls,
  .zone-skills {
    padding-top: var(--space-4);
    border-top: 1px solid var(--default-border-subdued);
  }

  /* Each zone's last block carries its own trailing margin (the Sources
     CollapseGroup, the controls' summary line); the divider on the next zone is
     the real boundary, so drop those trailing margins and let the zone padding
     own the rhythm evenly. */
  .zone-sources :global(.group) {
    margin-bottom: 0;
  }

  .zone-controls :global(.summary) {
    margin-bottom: 0;
  }
</style>
