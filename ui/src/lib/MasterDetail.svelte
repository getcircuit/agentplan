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
  // Layout: the list takes the free space on the left so long paths and skill
  // names stay readable, and the detail is a capped-width column on the right (it
  // holds short facts and a narrow editor, so it has no reason to grow). Side by
  // side; this is a desktop dev tool, so the two columns always show together with
  // no narrow-width collapse.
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
  /* Side-by-side: the list takes the free space (minmax(0, 1fr) so its long
     paths and names get the room and never push the grid past its box), and the
     detail is capped at ~25rem (400px) so it does not stretch across a wide
     window. The detail shrinks to 20rem before the list gives up its space. */
  .master-detail {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(20rem, 25rem);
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
