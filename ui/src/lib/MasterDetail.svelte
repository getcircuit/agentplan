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
  // Layout: side by side when there is room, the list taking the free space (so
  // long paths and names stay readable) and the detail capped at ~25rem (it holds
  // short facts and a narrow editor, so it has no reason to grow). The shell is its
  // own container, so when it gets too narrow for a readable list AND the 400px
  // detail to coexist, it collapses to ONE column: the list when nothing is
  // selected, the detail (with a Back affordance) when something is. `onBack` is the
  // deselect the Back button calls; it exists only in the collapsed layout.
  import type { Snippet } from 'svelte'

  let {
    selected,
    list,
    detail,
    empty,
    onBack,
  }: {
    selected: boolean
    list: Snippet
    detail?: Snippet
    empty?: Snippet
    onBack?: () => void
  } = $props()
</script>

<!-- The shell is the query container; the grid is a descendant so the container
     query can restyle its columns (a container query cannot style the container
     element itself). -->
<div class="md-shell">
  <div class="master-detail" class:has-selection={selected}>
    <div class="list">{@render list()}</div>
    <div class="detail">
      {#if onBack}
        <button type="button" class="btn muted back" onclick={onBack}>
          <span aria-hidden="true">‹</span> Back to list
        </button>
      {/if}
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
</div>

<style>
  /* The shell carries container-type so the grid below it responds to the space
     actually available here, not the viewport. */
  .md-shell {
    container-type: inline-size;
  }

  /* Side-by-side: the list takes the free space (minmax(0, 1fr) so its long paths
     and names get the room and never push the grid past its box), and the detail
     is capped at ~25rem (400px) so it does not stretch across a wide window. */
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

  /* The Back affordance only exists in the collapsed single-column layout, where
     the detail covers the list; at wide widths the list already sits beside it. */
  .back {
    display: none;
    margin-bottom: var(--space-3);
  }

  /* Below the point where a readable list and the fixed 400px detail can no longer
     coexist, collapse to one column: the list fills it when nothing is selected,
     and the detail takes over (border and inset dropped, Back revealed) when
     something is. Container-query driven, no JS width measurement. */
  @container (max-width: 42rem) {
    .master-detail {
      grid-template-columns: minmax(0, 1fr);
    }

    .master-detail.has-selection .list {
      display: none;
    }

    .master-detail:not(.has-selection) .detail {
      display: none;
    }

    .detail {
      border-left: none;
      padding-left: 0;
    }

    .back {
      display: inline-flex;
    }
  }
</style>
