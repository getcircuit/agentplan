<script lang="ts">
  // One selectable instruction-pattern row in the master list: the provenance
  // marker on the leading slot, the pattern (an absolute path) as the name, and
  // its resolution Badge. Instructions have no enable state, so there is no
  // Switch on the right rail; the resolution Badge is the trailing status. The
  // row IS the selectable item, so it is a single `role="button"` element;
  // clicking it selects the pattern and opens its detail (the content it
  // contributes). Copy and Remove live in the detail, not on the row.
  import Badge from './lib/Badge.svelte'
  import Provenance from './lib/Provenance.svelte'
  import type { Source } from './types'

  let {
    source,
    abs,
    inherited,
    selected,
    onSelect,
  }: {
    source: Source
    abs: (p: string) => string
    inherited: boolean
    selected: boolean
    onSelect: () => void
  } = $props()

  const resolution = $derived(source.match?.resolution ?? 'not-found')
  const count = $derived(source.match?.files.length ?? 0)
  // Two declarations may name the same pattern but feed different audiences.
  // Keep that distinction in both the visible row and its accessible name.
  const audience = $derived(source.harnesses?.join(', ') ?? 'universal')
</script>

<div
  class="instruction-row"
  class:selected
  role="button"
  tabindex="0"
  aria-label={`Select pattern ${abs(source.path)} for ${audience}`}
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
    <span class="provenance-slot">
      <Provenance {inherited} overridden={!inherited} label={false} />
    </span>
    <span class="pattern" class:failed={resolution === 'not-found'}>{abs(source.path)}</span>
    {#if source.harnesses}
      <span class="harnesses">→ {audience}</span>
    {/if}
  </span>

  {#if resolution === 'files'}
    <Badge role="count" title="Files this pattern contributes to its instruction output">
      {count} file{count === 1 ? '' : 's'}
    </Badge>
  {:else if resolution === 'covered'}
    <Badge role="quiet" title="Matches files already contributed by an earlier pattern">
      covered
    </Badge>
  {:else if resolution === 'excluded'}
    <Badge role="quiet" title="An instruction exclusion skips these files">
      excluded
    </Badge>
  {:else if resolution === 'matches-nothing'}
    <Badge role="warn" title="A glob that matches no files on disk">
      matches nothing
    </Badge>
  {:else}
    <Badge role="danger" title="A literal path that does not exist on disk">
      file not found
    </Badge>
  {/if}
</div>

<style>
  /* Identity left, status right, the gap doing real work: the row reads left to
     right and the resolution Badge lands on a fixed right rail so a column of
     rows reads as one aligned stack (the Balance principle). */
  .instruction-row {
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

  .instruction-row:hover {
    background: var(--default-bg-hover);
  }

  /* The selected row is the one whose detail is open: a flat, quiet brand wash
     spanning the full row width, no rail and no radius, so selection and hover
     read as clean full-width bands. */
  .instruction-row.selected {
    background: var(--brand-bg-subtle);
  }

  .instruction-row:focus-visible {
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

  .pattern {
    font-family: var(--mono);
    font-size: var(--text-md);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .pattern.failed {
    color: var(--critical-bg-emphasis);
  }

  .harnesses {
    color: var(--default-fg-subdued);
    font-size: var(--text-sm);
    white-space: nowrap;
  }
</style>
