<script lang="ts">
  // The MCP working column, now master-detail: a scannable list of selectable
  // server rows on the left, and a detail panel on the right that opens for the
  // selected server (its facts, drift note, and field editor) or, while adding,
  // the add form. This pane owns two pieces of state: whether the add form is
  // open (adding is itself a selection state, taking over the detail panel), and
  // the per-server edit-draft map keyed by server name. A server enters edit mode
  // when its draft exists, seeded value-blind from its non-secret fields. Saving
  // sends an `mcp.edit` patch carrying ONLY changed fields, so untouched secret
  // values survive on disk. Selection itself lives in the store.
  import { store } from './store.svelte'
  import PaneHeader from './lib/PaneHeader.svelte'
  import MasterDetail from './lib/MasterDetail.svelte'
  import McpAddForm from './McpAddForm.svelte'
  import McpServerRow from './McpServerRow.svelte'
  import McpServerDetail from './McpServerDetail.svelte'
  import { editDraftFor, buildEdit, type EditDraft } from './mcp-draft'
  import type { McpServer } from './types'

  const config = $derived(store.config)
  const drifted = $derived(store.driftedMcpServers)
  const selectedName = $derived(store.selectedId('mcp'))
  const selectedServer = $derived(
    config?.mcp.find((server) => server.name === selectedName) ?? null,
  )

  let adding = $state(false)

  // Per-server edit drafts, keyed by server name. A server is in edit mode while
  // its entry exists; seeded the moment editing starts and cleared on save or
  // cancel.
  let editDrafts = $state<Record<string, EditDraft>>({})

  function startAdd() {
    adding = true
  }

  function selectServer(name: string) {
    adding = false
    store.selectItem('mcp', name)
  }

  function startEdit(server: McpServer) {
    editDrafts = { ...editDrafts, [server.name]: editDraftFor(server) }
  }

  function cancelEdit(name: string) {
    const { [name]: _removed, ...rest } = editDrafts
    editDrafts = rest
  }

  function submitEdit(name: string) {
    const draft = editDrafts[name]
    if (!draft) return
    const changes = buildEdit(draft)
    // An edit with no changes is a no-op; just close the form.
    if (Object.keys(changes).length) store.editMcpServer(name, changes)
    cancelEdit(name)
  }
</script>

{#if config}
  <PaneHeader description="MCP servers go to all active harnesses.">
    {#snippet action()}
      {#if !adding}
        <button type="button" class="btn lead" onclick={startAdd}>Add server</button>
      {/if}
    {/snippet}
  </PaneHeader>

  <MasterDetail
    selected={adding || selectedServer != null}
    onBack={() => {
      adding = false
      store.clearSelection('mcp')
    }}
  >
    {#snippet list()}
      {#if config.mcp.length === 0}
        <div class="placeholder">
          <p>No MCP servers declared. Add one to expose it to every active harness.</p>
        </div>
      {:else}
        <div class="rows">
          {#each config.mcp as server (server.name)}
            <McpServerRow
              {server}
              drifted={drifted.has(server.name)}
              enabledOn={store.mcpOn(server)}
              inherited={server.provenance === 'inherited'}
              selected={!adding && server.name === selectedName}
              onSelect={() => selectServer(server.name)}
              onToggle={() => store.setMcpEnabled(server.name, !store.mcpOn(server))}
            />
          {/each}
        </div>
      {/if}
    {/snippet}

    {#snippet detail()}
      {#if adding}
        <McpAddForm onSaved={() => (adding = false)} onCancel={() => (adding = false)} />
      {:else if selectedServer}
        <McpServerDetail
          server={selectedServer}
          drifted={drifted.has(selectedServer.name)}
          enabledOn={store.mcpOn(selectedServer)}
          inherited={selectedServer.provenance === 'inherited'}
          bind:draft={editDrafts[selectedServer.name]}
          onStartEdit={() => startEdit(selectedServer)}
          onCancelEdit={() => cancelEdit(selectedServer.name)}
          onSubmitEdit={() => submitEdit(selectedServer.name)}
        />
      {/if}
    {/snippet}

    {#snippet empty()}
      <p>Select a server to see how it resolves and edit it.</p>
    {/snippet}
  </MasterDetail>
{/if}

<style>
  .rows {
    display: flex;
    flex-direction: column;
    gap: var(--space-0);
  }
</style>
