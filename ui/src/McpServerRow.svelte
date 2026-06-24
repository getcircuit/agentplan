<script lang="ts">
  // One selectable MCP server row in the master list: identity on the left
  // (provenance marker, name, transport + built/suppressed/drift badges), the
  // enable Switch on the fixed right rail. The row IS the selectable item, so it
  // is a single `role="button"` element; the Switch is a real button nested
  // inside it that stops propagation, so toggling enable never selects the row.
  // Selecting opens the server's detail; the detail owns editing and removal.
  import Switch from './lib/Switch.svelte'
  import Badge from './lib/Badge.svelte'
  import Provenance from './lib/Provenance.svelte'
  import type { McpServer } from './types'

  let {
    server,
    drifted,
    enabledOn,
    inherited,
    selected,
    onSelect,
    onToggle,
  }: {
    server: McpServer
    drifted: boolean
    enabledOn: boolean
    inherited: boolean
    selected: boolean
    onSelect: () => void
    onToggle: () => void
  } = $props()
</script>

<div
  class="server-row"
  class:selected
  role="button"
  tabindex="0"
  aria-label={`Select server ${server.name}`}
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
    <span class="server-name">{server.name}</span>
    <Badge
      role="quiet"
      title={server.type === 'remote'
        ? 'Remote transport (connects over the network)'
        : 'Local transport (runs a command on this host)'}
    >
      {server.type ?? 'unknown'}
    </Badge>
    <Badge
      role="quiet"
      title={server.materializedTargets.length
        ? 'Built into at least one active harness'
        : 'Declared but not yet built into a harness'}
    >
      {server.materializedTargets.length ? 'built' : 'not built'}
    </Badge>
    {#if !enabledOn}
      <Badge>suppressed</Badge>
    {/if}
    {#if drifted}
      <Badge role="danger" title="Materialized config diverged from the plan">drift</Badge>
    {/if}
  </span>

  <Switch
    state={enabledOn ? 'on' : 'off'}
    label={`Toggle server ${server.name}`}
    disabled={inherited && !enabledOn}
    onToggle={onToggle}
  />
</div>

<style>
  /* Identity left, state right, the gap doing real work: the row reads left to
     right and the Switch lands on a fixed right rail so a column of rows reads as
     one aligned stack (the Balance principle). */
  .server-row {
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

  .server-row:hover {
    background: var(--default-bg-hover);
  }

  /* The selected row is the one whose detail is open: a quiet brand wash plus an
     inset accent rail on the leading edge, so the selection reads without a
     second control. */
  .server-row.selected {
    background: var(--brand-bg-subtle);
    box-shadow: inset 2px 0 0 var(--brand-bg-emphasis);
  }

  .server-row:focus-visible {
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

  .server-name {
    font-weight: 500;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
</style>
