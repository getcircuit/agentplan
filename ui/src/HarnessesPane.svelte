<script lang="ts">
  // The Harnesses working column, now master-detail: a scannable list of
  // selectable harness rows on the left, and a detail panel on the right that
  // opens for the selected harness (its detection, gate, and what it receives).
  // Each row is one selectable item per harness; the row toggles the gate through
  // the Switch on its right rail, and the detail owns the per-harness reset that
  // reverts a user gate to the inherited default. Selection lives in the store.
  import { store } from './store.svelte'
  import PaneHeader from './lib/PaneHeader.svelte'
  import MasterDetail from './lib/MasterDetail.svelte'
  import HarnessRow from './HarnessRow.svelte'
  import HarnessDetail from './HarnessDetail.svelte'

  const harnesses = $derived(store.config?.harnesses ?? [])
  const selectedId = $derived(store.selectedId('harnesses'))
  const selectedHarness = $derived(harnesses.find((harness) => harness.harnessId === selectedId) ?? null)
</script>

<section>
  <PaneHeader
    title="Harnesses"
    description="Enabled harnesses receive all active skills and MCP servers."
  />

  <MasterDetail selected={selectedHarness != null} onBack={() => store.clearSelection('harnesses')}>
    {#snippet list()}
      {#if harnesses.length === 0}
        <div class="placeholder">
          <p>No harnesses detected yet.</p>
        </div>
      {:else}
        <div class="rows">
          {#each harnesses as harness (harness.harnessId)}
            {@const on = store.harnessOn(harness)}
            <HarnessRow
              {harness}
              {on}
              inherited={harness.provenance === 'inherited'}
              overridden={store.isHarnessOverridden(harness)}
              selected={harness.harnessId === selectedId}
              onSelect={() => store.selectItem('harnesses', harness.harnessId)}
              onToggle={() => store.setHarness(harness.harnessId, on ? 'disabled' : 'enabled')}
            />
          {/each}
        </div>
      {/if}
    {/snippet}

    {#snippet detail()}
      {#if selectedHarness}
        <HarnessDetail harness={selectedHarness} />
      {/if}
    {/snippet}

    {#snippet empty()}
      <p>Select a harness to see what it receives.</p>
    {/snippet}
  </MasterDetail>
</section>

<style>
  .rows {
    display: flex;
    flex-direction: column;
    gap: var(--space-0);
  }
</style>
