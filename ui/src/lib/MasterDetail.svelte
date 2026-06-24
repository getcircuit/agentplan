<script lang="ts">
  // The master-detail layout shell: a scannable `list` on the left and a `detail`
  // panel on the right that opens only for the selected item. When nothing is
  // selected the detail column shows an educative `empty` placeholder instead, so
  // the reader always knows what the right column is for. The section rail (the
  // existing Sidebar) sits OUTSIDE this shell; this component owns only the two
  // inner columns.
  //
  // Selection is the caller's: it passes `selected` (read from the store's
  // per-section selection) and the snippets. This component renders structure,
  // never selection state, so it stays a pure layout primitive the panes adopt.
  //
  // Layout: a fixed-width list column on the left and a detail column that fills
  // the rest on the right, side by side. This is a desktop dev tool, so the two
  // columns always show together; there is no narrow-width collapse.
  import type { Snippet } from 'svelte'

  let {
    selected,
    list,
    detail,
    empty,
  }: {
    selected: boolean
    list: Snippet
    detail?: Snippet
    empty?: Snippet
  } = $props()
</script>

<div class="master-detail">
  <div class="list">{@render list()}</div>
  <div class="detail">
    {#if selected}
      {@render detail?.()}
    {:else}
      <div class="placeholder">
        {#if empty}
          {@render empty()}
        {:else}
          Select an item to see details.
        {/if}
      </div>
    {/if}
  </div>
</div>

<style>
  /* Side-by-side: a fixed-width list column (17-22rem) and a detail column that
     takes the rest. minmax(0, 1fr) on the detail track so a long path or wide
     table never pushes the grid past its box. */
  .master-detail {
    display: grid;
    grid-template-columns: minmax(17rem, 22rem) minmax(0, 1fr);
    gap: var(--space-4);
    align-items: start;
  }

  .list {
    min-width: 0;
  }

  .detail {
    min-width: 0;
    border-left: 1px solid var(--default-border-neutral);
    padding-left: var(--space-4);
  }
</style>
