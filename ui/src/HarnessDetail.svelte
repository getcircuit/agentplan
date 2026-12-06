<script lang="ts">
  // The detail panel for one selected harness: a DetailHeader (the harness label,
  // the detected/not-detected Badge as the eyebrow, provenance, the enable Switch
  // as the status line, and a Reset-to-default action shown only when the gate is
  // user-set) over the body. The body explains detection and the gate in prose,
  // and when the harness is enabled it shows what it receives: a count of the
  // active skills and MCP servers materialized for every enabled harness. Resetting
  // reverts the user gate to the inherited default via harness.unset.
  import { store } from './store.svelte'
  import DetailHeader from './lib/DetailHeader.svelte'
  import Switch from './lib/Switch.svelte'
  import Badge from './lib/Badge.svelte'
  import Provenance from './lib/Provenance.svelte'
  import type { Harness } from './types'

  let { harness }: { harness: Harness } = $props()

  const on = $derived(store.harnessOn(harness))
  const inherited = $derived(harness.provenance === 'inherited')
  const overridden = $derived(store.isHarnessOverridden(harness))

  // What an enabled harness receives. Active skills and MCP servers go to EVERY
  // enabled harness uniformly, so the resolved counts are cheap reads off the
  // shared plan and the live MCP enable state, no per-harness materialization.
  const skillCount = $derived(store.plan?.enabled ?? 0)
  const mcpCount = $derived((store.config?.mcp ?? []).filter((server) => store.mcpOn(server)).length)
</script>

<DetailHeader title={harness.label}>
  {#snippet eyebrow()}
    {#if harness.detected}
      <Badge role="quiet" title="This harness looks installed on this machine">
        detected
      </Badge>
    {:else}
      <Badge role="quiet" title="This tool was not detected on this host">
        not detected
      </Badge>
    {/if}
  {/snippet}

  {#snippet provenance()}
    <Provenance
      {inherited}
      {overridden}
      label={true}
      pipTitle="You set this harness gate"
      lockTitle="Inherited gate; suppress only"
    />
  {/snippet}

  {#snippet actions()}
    {#if overridden}
      <button
        type="button"
        class="btn quiet"
        title="Remove your gate; falls back to the inherited default"
        onclick={() => store.unsetHarness(harness.harnessId)}
      >
        Reset to default
      </button>
    {/if}
  {/snippet}

  {#snippet status()}
    <Switch
      state={on ? 'on' : 'off'}
      label={`Toggle harness ${harness.label}`}
      onToggle={() => store.setHarness(harness.harnessId, on ? 'disabled' : 'enabled')}
    />
    <span>{on ? 'Enabled' : 'Disabled'}</span>
  {/snippet}
</DetailHeader>

<div class="body">
  <p class="desc">
    {#if harness.detected}
      Detected on this host: the tool looks installed and its bridge can be built.
    {:else}
      Not detected on this host. You can still enable the gate; the bridge builds once the tool is present.
    {/if}
  </p>

  <p class="desc">
    {#if on}
      Enabled, so this harness receives all active skills and MCP servers.
    {:else}
      Disabled, so this harness receives nothing even when its skills and servers are active.
    {/if}
  </p>

  {#if on}
    <dl class="facts">
      <dt>Receives</dt>
      <dd>
        {skillCount}
        {skillCount === 1 ? 'active skill' : 'active skills'} and
        {mcpCount}
        {mcpCount === 1 ? 'active MCP server' : 'active MCP servers'}.
      </dd>
    </dl>
  {/if}
</div>

<style>
  .body {
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
    margin-top: var(--space-3);
  }

  .desc {
    margin: 0;
    color: var(--default-fg-emphasis);
    line-height: 1.5;
  }

  /* The grid + dt/dd term styling is shared in app.css (.facts). The detail runs a
     denser type size to match the MCP and skill details. */
  .facts {
    font-size: var(--text-md);
  }

  .facts dd {
    min-width: 0;
    overflow-wrap: anywhere;
  }
</style>
