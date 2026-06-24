<script lang="ts">
  // The skills controls bar: a text filter, the facet chips (On / Off / Mine /
  // Unmaterialized, composed with the text filter), a collapse-all toggle, and a
  // one-line "Showing X of Y" summary. Filter state and the facets live in the
  // store so the grouping and summary derive from one source of truth.
  import { store } from './store.svelte'

  let { allCollapsed }: { allCollapsed: boolean } = $props()

  const facets = $derived(store.skillFacets)
  const summary = $derived(store.skillSummary)

  const FACET_LABELS = [
    { key: 'on', label: 'On' },
    { key: 'off', label: 'Off' },
    { key: 'mine', label: 'Mine' },
    { key: 'unmaterialized', label: 'Unmaterialized' },
  ] as const
</script>

<div class="controls">
  <input
    class="filter"
    type="search"
    placeholder="Filter skills…"
    bind:value={store.skillFilter}
    aria-label="Filter skills"
  />
  <div class="facets" role="group" aria-label="Filter by state">
    {#each FACET_LABELS as facet (facet.key)}
      <button
        type="button"
        class="chip"
        class:active={facets[facet.key]}
        aria-pressed={facets[facet.key]}
        onclick={() => store.toggleSkillFacet(facet.key)}
      >
        {facet.label}
      </button>
    {/each}
  </div>
</div>

<div class="summary-row">
  <p class="summary">
    Showing {summary.shown} of {summary.total}
    <span class="dot-sep">·</span>
    {summary.enabled} enabled
    <span class="dot-sep">·</span>
    {summary.mine} yours
  </p>
  <button
    type="button"
    class="btn quiet collapse-all"
    onclick={() => store.setAllSkillGroupsCollapsed(!allCollapsed)}
  >
    {allCollapsed ? 'Expand all' : 'Collapse all'}
  </button>
</div>

<style>
  .controls {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: var(--space-2);
    margin: 0 0 var(--space-2);
  }

  /* The summary and the collapse toggle share one line: the count reads on the
     left, the toggle sits quietly on the right rail instead of dangling on its
     own wrapped line. */
  .summary-row {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: var(--space-2);
    margin: 0;
  }

  .filter {
    flex: 1;
    min-width: 10rem;
  }

  .facets {
    display: flex;
    gap: var(--space-1);
  }

  /* The active facet keeps its brand tint even on hover; the shared chip hover
     would otherwise win on specificity. */
  .chip.active,
  .chip.active:hover {
    background: var(--brand-bg-neutral);
    border-color: transparent;
    color: var(--brand-fg-emphasis);
    font-weight: 600;
  }

  /* A quiet utility toggle, not a brand link: muted by default, emphasis on hover,
     so it never competes with the section headers. Scoped under .summary-row to
     outrank the brand color the shared .btn.quiet sets. */
  .collapse-all {
    white-space: nowrap;
  }

  .summary-row .collapse-all {
    color: var(--default-fg-muted);
  }

  .summary-row .collapse-all:hover {
    color: var(--default-fg-emphasis);
  }

  .summary {
    margin: 0;
    color: var(--default-fg-muted);
    font-size: var(--text-md);
    font-variant-numeric: tabular-nums;
  }

  .dot-sep {
    color: var(--default-fg-subdued);
    margin: 0 var(--space-0);
  }
</style>
