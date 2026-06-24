<script lang="ts">
  // One MCP server: the collapsed strip (name, transport and build badges, the
  // enabled toggle, the provenance lock) and, when expanded, the authority spine,
  // "Resolves to" (command/url and the secret KEYS it reads), "On disk" (where it
  // built), and a drift note. Inherited servers are read-only and can only be
  // suppressed; a user server carries Edit/Remove, swapping in the field editor
  // while editing. The edit-draft lifecycle is owned by the parent pane.
  import { store } from './store.svelte'
  import Accordion from './lib/Accordion.svelte'
  import Toggle from './lib/Toggle.svelte'
  import Badge from './lib/Badge.svelte'
  import Lock from './lib/Lock.svelte'
  import McpServerEditor from './McpServerEditor.svelte'
  import { scrollToOnPending } from './lib/attachments'
  import { secretKeysOf, type EditDraft } from './mcp-draft'
  import type { McpServer } from './types'

  let {
    server,
    drifted,
    draft = $bindable(),
    onStartEdit,
    onCancelEdit,
    onSubmitEdit,
  }: {
    server: McpServer
    drifted: boolean
    draft: EditDraft | undefined
    onStartEdit: () => void
    onCancelEdit: () => void
    onSubmitEdit: () => void
  } = $props()

  const inherited = $derived(server.provenance === 'inherited')
  const enabledOn = $derived(store.mcpOn(server))
  const keys = $derived(secretKeysOf(server))
  const rowId = $derived('row-mcp-' + server.name.replace(/[^a-zA-Z0-9_-]/g, '_'))
  const rowKey = $derived('mcp:' + server.name)
</script>

<Accordion
  id={rowId}
  attach={scrollToOnPending(store.pendingScrollAnchor === rowId, () => store.clearPendingScroll())}
  open={store.isRowExpanded(rowKey)}
  onToggle={() => store.toggleRow(rowKey)}
>
  {#snippet header()}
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
  {/snippet}

  {#snippet trailing()}
    <span class="provenance-slot">
      {#if inherited}
        <Lock />
      {/if}
    </span>
    <Toggle
      on={enabledOn}
      label={`Toggle server ${server.name}`}
      disabled={inherited && !enabledOn}
      onToggle={() => store.setMcpEnabled(server.name, !enabledOn)}
    />
  {/snippet}

  <div class="detail">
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
      <div class="action">
        <button
          type="button"
          class="secondary"
          disabled={!enabledOn}
          onclick={() => store.setMcpEnabled(server.name, false)}
        >
          Suppress
        </button>
      </div>
    {:else if draft}
      <McpServerEditor bind:draft onSave={onSubmitEdit} onCancel={onCancelEdit} />
      <div class="danger-zone">
        <button
          type="button"
          class="danger"
          onclick={() => store.removeMcpServer(server.name)}
        >
          Remove server
        </button>
      </div>
    {:else}
      <div class="action">
        <button type="button" class="secondary" onclick={onStartEdit}>
          Edit fields
        </button>
        <span class="action-spacer"></span>
        <button
          type="button"
          class="danger"
          onclick={() => store.removeMcpServer(server.name)}
        >
          Remove server
        </button>
      </div>
    {/if}
  </div>
</Accordion>

<style>
  .server-name {
    font-weight: 500;
  }

  .detail {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
  }

  .facts {
    display: grid;
    grid-template-columns: auto 1fr;
    gap: var(--space-1) var(--space-3);
    margin: 0;
    font-size: var(--text-md);
  }

  .facts dt {
    color: var(--default-fg-subdued);
    text-transform: uppercase;
    letter-spacing: 0.05em;
    font-size: var(--text-xs);
    padding-top: var(--space-0);
  }

  .facts dd {
    margin: 0;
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

  /* A reserved provenance column so the toggle lands at the same x across cards. */
  .provenance-slot {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 0.85rem;
    flex-shrink: 0;
  }

  .drift-msg {
    margin: 0;
    color: var(--critical-bg-emphasis);
    font-size: var(--text-md);
  }

  .action {
    display: flex;
    align-items: center;
    gap: var(--space-3);
  }

  /* Pushes the entity Remove to the trailing edge of the collapsed-card row, so a
     destructive control never sits flush against the Edit fields button. */
  .action-spacer {
    flex: 1;
  }

  /* The server-level delete lives on its own, fenced off from the Save/Cancel
     footer above by a rule, so a destructive action is never adjacent to Save. */
  .danger-zone {
    display: flex;
    padding-top: var(--space-2);
    border-top: 1px solid var(--default-border-subdued);
  }

  code {
    font-family: var(--mono);
    font-size: var(--text-md);
  }
</style>
