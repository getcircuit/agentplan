<script lang="ts">
  // The detail panel for one selected MCP server: a DetailHeader (name, transport
  // + built eyebrow badges, provenance, the enable Switch as the status line, and
  // the action bar) over the body. A non-inherited server edits in place: the
  // body IS the secrets-aware McpServerEditor, live the moment the server is
  // selected, so there is no separate "edit" step. An inherited server is
  // read-only: its body shows the resolution facts and its action bar carries
  // only Suppress, never Remove. The edit-draft lifecycle is owned by the parent
  // pane; this only renders the editor against the live draft.
  import { store } from './store.svelte'
  import DetailHeader from './lib/DetailHeader.svelte'
  import Switch from './lib/Switch.svelte'
  import Badge from './lib/Badge.svelte'
  import Provenance from './lib/Provenance.svelte'
  import McpServerEditor from './McpServerEditor.svelte'
  import { secretKeysOf, type EditDraft } from './mcp-draft'
  import type { McpServer } from './types'

  let {
    server,
    drifted,
    enabledOn,
    inherited,
    draft = $bindable(),
    onRevertEdit,
    onSubmitEdit,
  }: {
    server: McpServer
    drifted: boolean
    enabledOn: boolean
    inherited: boolean
    draft: EditDraft | undefined
    onRevertEdit: () => void
    onSubmitEdit: () => void
  } = $props()

  const keys = $derived(secretKeysOf(server))
</script>

<DetailHeader title={server.name}>
  {#snippet eyebrow()}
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
      title={server.materializedHarnesses.length
        ? 'Built into at least one active harness'
        : 'Declared but not yet built into a harness'}
    >
      {server.materializedHarnesses.length ? 'built' : 'not built'}
    </Badge>
    {#if drifted}
      <Badge role="danger" title="Materialized config drifted from the plan">drift</Badge>
    {/if}
  {/snippet}

  {#snippet provenance()}
    <Provenance {inherited} overridden={!inherited} label={true} />
  {/snippet}

  {#snippet actions()}
    {#if inherited}
      <button
        type="button"
        class="btn normal"
        disabled={!enabledOn}
        onclick={() => store.setMcpEnabled(server.name, false)}
      >
        Suppress
      </button>
    {/if}
  {/snippet}

  {#snippet dangerAction()}
    {#if !inherited}
      <button
        type="button"
        class="btn normal danger"
        onclick={() => store.removeMcpServer(server.name)}
      >
        Remove server
      </button>
    {/if}
  {/snippet}

  {#snippet status()}
    <Switch
      state={enabledOn ? 'on' : 'off'}
      label={`Toggle server ${server.name}`}
      disabled={inherited && !enabledOn}
      onToggle={() => store.setMcpEnabled(server.name, !enabledOn)}
    />
    <span>{enabledOn ? 'Enabled' : 'Disabled'}</span>
  {/snippet}
</DetailHeader>

<div class="body">
  {#if !inherited && draft}
    <McpServerEditor bind:draft onSave={onSubmitEdit} onRevert={onRevertEdit} />
  {:else}
    <dl class="facts">
      <dt>Resolves to</dt>
      <dd>
        {#if server.type === 'remote'}
          <code>{server.url || 'not set'}</code>{#if server.oauth} <Badge title="Configured with OAuth">OAuth</Badge>{/if}
        {:else}
          <code>{[server.command, ...(server.args ?? [])].filter(Boolean).join(' ') || 'not set'}</code>
          {#if server.cwd}<span class="cwd">in <code>{server.cwd}</code></span>{/if}
        {/if}
        {#if keys.length}
          <span class="reads">reads {server.type === 'remote' ? 'headers' : 'env'} <code>{keys.join(', ')}</code></span>
        {/if}
      </dd>

      <dt>On disk</dt>
      <dd>
        {#if server.materializedHarnesses.length}
          Built into {server.materializedHarnesses.map((id) => store.harnessLabel(id)).join(', ')}.
        {:else}
          <span class="muted">Not built into any active harness yet.</span>
        {/if}
      </dd>
    </dl>

    {#if inherited}
      <p class="muted">Inherited from the base config. You can suppress it, but not edit or remove it.</p>
    {/if}
  {/if}

  {#if drifted}
    <p class="drift-msg">This server's entry was edited by hand, so agentplan keeps it as yours and stops updating it. To hand it back, restore the generated value or delete the entry from the harness config, then run <code>agentplan generate</code>.</p>
  {/if}
</div>

<style>
  .body {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    margin-top: var(--space-3);
  }

  /* The grid + dt/dd term styling is shared in app.css (.facts). The detail runs a
     denser type size and lets long resolved values wrap. */
  .facts {
    font-size: var(--text-md);
  }

  .facts dd {
    min-width: 0;
    overflow-wrap: anywhere;
  }

  .cwd,
  .reads {
    color: var(--default-fg-muted);
    font-size: var(--text-md);
  }

  .cwd {
    margin-left: var(--space-1);
  }

  .reads {
    display: block;
    margin-top: var(--space-0);
  }

  .drift-msg {
    margin: 0;
    color: var(--critical-bg-emphasis);
    font-size: var(--text-md);
  }

  code {
    font-family: var(--mono);
    font-size: var(--text-md);
  }
</style>
