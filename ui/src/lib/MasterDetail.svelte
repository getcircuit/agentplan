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
    onBack,
  }: {
    selected: boolean
    list: Snippet
    detail?: Snippet
    empty?: Snippet
    // Called by the narrow-width "Back to list" affordance, which returns to the
    // list by deselecting. The affordance only renders on narrow widths (where the
    // detail overlays the list); wide layouts keep the list beside the detail, so
    // there is nothing to go back to and the control stays hidden.
    onBack?: () => void
  } = $props()
</script>

<div class="master-detail" class:has-selection={selected}>
  <div class="list">{@render list()}</div>
  <div class="detail">
    {#if selected}
      {#if onBack}
        <button type="button" class="btn quiet back" onclick={onBack}>
          <svg
            class="back-icon"
            viewBox="0 0 16 16"
            width="16"
            height="16"
            fill="none"
            stroke="currentColor"
            stroke-width="1.5"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <path d="M10 3 5 8l5 5" />
          </svg>
          Back to list
        </button>
      {/if}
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

  /* Back to list is only meaningful when the detail overlays the list (narrow).
     Wide layouts keep the list beside the detail, so hide it by default and let
     the narrow container query reveal it. Driven purely by the container query,
     no JS width measurement. */
  .back {
    display: none;
    align-items: center;
    gap: var(--space-1);
    margin-bottom: var(--space-3);
  }

  .back-icon {
    flex: none;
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

    /* Narrow: the detail overlays the list, so the Back affordance is the only
       way back. Reveal it at the top of the detail column. */
    .back {
      display: inline-flex;
    }
  }
</style>
