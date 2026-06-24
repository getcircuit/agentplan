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
  // Responsive: the root is a container, and below a narrow threshold the detail
  // overlays the list when something is selected (the list is hidden), so a
  // single column is never split too thin. Above the threshold both columns show
  // side by side.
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

<div class="master-detail" class:has-selection={selected}>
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
  /* A container so the layout responds to its own width, not the viewport: the
     shell can sit inside a pane of any size and still flip to the stacked layout
     when IT is narrow. */
  .master-detail {
    container-type: inline-size;
    display: grid;
    /* minmax(0, 1fr) on both tracks so neither column overflows its content; a
       bare 1fr would let a long path or wide table push the grid past its box. */
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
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

  /* Narrow: a single column. The detail overlays the list by taking the whole
     width when something is selected; otherwise the list owns the column. The
     border/padding the side-by-side detail carries would be dead chrome stacked,
     so drop them here. */
  @container (max-width: 40rem) {
    .master-detail {
      grid-template-columns: minmax(0, 1fr);
      gap: var(--space-3);
    }

    .detail {
      border-left: none;
      padding-left: 0;
    }

    .master-detail.has-selection .list {
      display: none;
    }

    .master-detail:not(.has-selection) .detail {
      display: none;
    }
  }
</style>
