<script lang="ts">
  // One selectable canonical-agent row in the agents list: the name on the left
  // and a quiet "N written / M harnesses" summary on the right, so the list scans
  // as which agents resolved and how widely each materializes. The row IS the
  // selectable item, a single `role="button"`; selecting it opens the agent's
  // detail, which carries the per-harness target rows. Read-only: no toggle, no
  // destructive control.
  import type { CustomAgent } from './types'

  let {
    agent,
    selected,
    onSelect,
  }: {
    agent: CustomAgent
    selected: boolean
    onSelect: () => void
  } = $props()

  const total = $derived(agent.harnesses.length)
  const written = $derived(
    agent.harnesses.filter((harness) => harness.status === 'written').length,
  )
</script>

<div
  class="agent-row"
  class:selected
  role="button"
  tabindex="0"
  aria-label={`Select agent ${agent.name}`}
  aria-current={selected ? 'true' : undefined}
  onclick={onSelect}
  onkeydown={(event) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      onSelect()
    }
  }}
>
  <span class="identity">
    <span class="agent-name">{agent.name}</span>
  </span>

  <span class="summary">
    {#if total > 0}
      {written}/{total} written
    {:else}
      no harnesses
    {/if}
  </span>
</div>

<style>
  /* Identity left, summary right, mirroring the skill row chassis so the two panes
     read as one aligned stack (the Balance principle). */
  .agent-row {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    width: 100%;
    padding: var(--space-2) var(--space-2);
    border: none;
    background: transparent;
    color: inherit;
    font: inherit;
    text-align: left;
    cursor: pointer;
  }

  .agent-row:hover {
    background: var(--default-bg-hover);
  }

  .agent-row.selected {
    background: var(--brand-bg-subtle);
  }

  .agent-row:focus-visible {
    outline: 2px solid var(--brand-bg-emphasis);
    outline-offset: -2px;
  }

  .identity {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    flex: 1;
    min-width: 0;
  }

  .agent-name {
    font-weight: 500;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  /* The summary sits on the right rail, quiet and tabular, the same weight the
     source-row count carries. */
  .summary {
    flex-shrink: 0;
    white-space: nowrap;
    color: var(--default-fg-subdued);
    font-size: var(--text-sm);
    font-variant-numeric: tabular-nums;
  }
</style>
