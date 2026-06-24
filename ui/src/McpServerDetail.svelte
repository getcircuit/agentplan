<script lang="ts">
  // The detail panel for one selected MCP server: a DetailHeader (name, transport
  // + built eyebrow badges, provenance, the enable Switch as the status line, and
  // the action bar) over the body. The body is the read-only facts ("Resolves
  // to", "On disk") and any drift note when not editing, or the secrets-aware
  // McpServerEditor when editing. Inherited servers are read-only: their action
  // bar carries only Suppress, never Edit or Remove. The edit-draft lifecycle is
  // owned by the parent pane; this only renders the editor against the live draft.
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
    onStartEdit,
    onCancelEdit,
    onSubmitEdit,
  }: {
    server: McpServer
    drifted: boolean
    enabledOn: boolean
    inherited: boolean
    draft: EditDraft | undefined
    onStartEdit: () => void
    onCancelEdit: () => void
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
      title={server.materializedTargets.length
        ? 'Built into at least one active harness'
        : 'Declared but not yet built into a harness'}
    >
      {server.materializedTargets.length ? 'built' : 'not built'}
    </Badge>
    {#if drifted}
      <Badge role="danger" title="Materialized config diverged from the plan">drift</Badge>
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
    {:else if !draft}
      <button type="button" class="btn normal" onclick={onStartEdit}>Edit fields</button>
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
    <McpServerEditor bind:draft onSave={onSubmitEdit} onCancel={onCancelEdit} />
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
        {#if server.materializedTargets.length}
          Built into {server.materializedTargets.map((id) => store.harnessLabel(id)).join(', ')}.
        {:else}
          <span class="muted">Not built into any active harness yet.</span>
        {/if}
      </dd>
    </dl>

    {#if drifted}
      <p class="drift-msg">The materialized config drifted from the plan. Run <code>make generate</code> to restore it.</p>
    {/if}

    {#if inherited}
      <p class="muted">Inherited from the base config. You can suppress it, but not edit or remove it.</p>
    {/if}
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
