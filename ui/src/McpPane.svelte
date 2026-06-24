<script lang="ts">
  // The MCP working column, master-detail: a scannable list of selectable server
  // rows on the left, and a detail panel on the right that opens for the selected
  // server or, while adding, the add form. A non-inherited server edits in place:
  // selecting it seeds an edit draft, so the detail column is its editor with no
  // separate "edit" step. This pane owns two pieces of state: whether the add form
  // is open (adding is itself a selection state, taking over the detail panel),
  // and the per-server edit-draft map keyed by server name, seeded value-blind
  // from each server's non-secret fields. Saving sends an `mcp.edit` patch
  // carrying ONLY changed fields, so untouched secret values survive on disk.
  // Selection itself lives in the store.
  import { store } from './store.svelte'
  import PaneHeader from './lib/PaneHeader.svelte'
  import MasterDetail from './lib/MasterDetail.svelte'
  import McpAddForm from './McpAddForm.svelte'
  import McpServerRow from './McpServerRow.svelte'
  import McpServerDetail from './McpServerDetail.svelte'
  import { editDraftFor, buildEdit, type EditDraft } from './mcp-draft'

  const config = $derived(store.config)
  const drifted = $derived(store.driftedMcpServers)
  const selectedName = $derived(store.selectedId('mcp'))
  const selectedServer = $derived(
    config?.mcp.find((server) => server.name === selectedName) ?? null,
  )

  let adding = $state(false)

  // Per-server edit drafts, keyed by server name. A non-inherited server's draft
  // is seeded the moment it is selected and kept thereafter; an inherited server
  // gets none (it is read-only).
  let editDrafts = $state<Record<string, EditDraft>>({})

  function startAdd() {
    adding = true
  }

  // Seeds (or re-seeds) a draft value-blind from the server's current non-secret
  // fields. Only non-inherited servers are editable.
  function seedDraft(name: string) {
    const server = config?.mcp.find((s) => s.name === name)
    if (server && server.provenance !== 'inherited') {
      editDrafts = { ...editDrafts, [name]: editDraftFor(server) }
    }
  }

  function selectServer(name: string) {
    adding = false
    store.selectItem('mcp', name)
    if (!editDrafts[name]) seedDraft(name)
  }

  // Revert drops the unsaved edits by re-seeding from the server's current values.
  function revertEdit(name: string) {
    seedDraft(name)
  }

  function submitEdit(name: string) {
    const draft = editDrafts[name]
    if (!draft) return
    const changes = buildEdit(draft)
    // An edit with no changes is a no-op.
    if (Object.keys(changes).length) store.editMcpServer(name, changes)
    // Re-seed so the editor reflects the saved state: added secrets become plain
    // rows and any "change" inputs return to masked.
    seedDraft(name)
  }
</script>

{#if config}
  <PaneHeader description="MCP servers go to all active harnesses.">
    {#snippet action()}
      <!-- Stays in place while adding (disabled, not hidden), so opening the add
           form never shifts the header layout. -->
      <button type="button" class="btn lead" onclick={startAdd} disabled={adding}>Add server</button>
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
          onRevertEdit={() => revertEdit(selectedServer.name)}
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
