<script lang="ts">
  // One selectable harness row in the master list: identity on the left (the
  // human harness label, the detected/not-detected Badge, and the provenance
  // marker that shows an accent pip when the gate is user-set), the enable Switch
  // on the fixed right rail. The row IS the selectable item, so it is a single
  // `role="button"` element; the Switch is a real button nested inside it that
  // stops propagation, so toggling the gate never selects the row. Selecting opens
  // the harness detail; the detail owns the explanation and the per-harness reset.
  import Switch from './lib/Switch.svelte'
  import Badge from './lib/Badge.svelte'
  import Provenance from './lib/Provenance.svelte'
  import type { Target } from './types'

  let {
    target,
    on,
    inherited,
    overridden,
    selected,
    onSelect,
    onToggle,
  }: {
    target: Target
    on: boolean
    inherited: boolean
    overridden: boolean
    selected: boolean
    onSelect: () => void
    onToggle: () => void
  } = $props()
</script>

<div
  class="harness-row"
  class:selected
  role="button"
  tabindex="0"
  aria-label={`Select harness ${target.label}`}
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
      <Provenance
        {inherited}
        {overridden}
        label={false}
        pipTitle="You set this harness gate"
        lockTitle="Inherited gate; suppress only"
      />
    </span>
    <span class="harness-name">{target.label}</span>
    {#if target.active}
      <Badge role="quiet" title="This tool looks installed and its bridge is active">
        detected
      </Badge>
    {:else}
      <Badge role="quiet" title="This tool was not detected on this host">
        not detected
      </Badge>
    {/if}
  </span>

  <Switch
    state={on ? 'on' : 'off'}
    label={`Toggle harness ${target.label}`}
    onToggle={onToggle}
  />
</div>

<style>
  /* Identity left, state right, the gap doing real work: the row reads left to
     right and the Switch lands on a fixed right rail so a column of rows reads as
     one aligned stack (the Balance principle). */
  .harness-row {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    width: 100%;
    padding: var(--space-2) var(--space-2);
    border: none;
    border-radius: var(--radius-md);
    background: transparent;
    color: inherit;
    font: inherit;
    text-align: left;
    cursor: pointer;
  }

  .harness-row:hover {
    background: var(--default-bg-hover);
  }

  /* The selected row is the one whose detail is open: a quiet brand wash plus an
     inset accent rail on the leading edge, so the selection reads without a
     second control. */
  .harness-row.selected {
    background: var(--brand-bg-subtle);
    box-shadow: inset 2px 0 0 var(--brand-bg-emphasis);
  }

  .harness-row:focus-visible {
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

  .harness-name {
    font-weight: 500;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
</style>
