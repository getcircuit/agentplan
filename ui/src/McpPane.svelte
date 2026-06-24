<script lang="ts">
  // The MCP working column, an orchestrator over the server cards. An "Add
  // server" button reveals the add form; below it, one McpServerCard per declared
  // server. This pane owns the add-form visibility and the per-card edit-draft
  // map (keyed by server name): a card enters edit mode when its draft exists,
  // seeded value-blind from the server's non-secret fields. Saving sends an
  // `mcp.edit` patch carrying ONLY changed fields, so untouched secret values
  // survive on disk.
  import { store } from './store.svelte'
  import PaneHeader from './lib/PaneHeader.svelte'
  import McpAddForm from './McpAddForm.svelte'
  import McpServerCard from './McpServerCard.svelte'
  import { editDraftFor, buildEdit, type EditDraft } from './mcp-draft'
  import type { McpServer } from './types'

  const config = $derived(store.config)
  const drifted = $derived(store.driftedMcpServers)

  let adding = $state(false)

  // Per-card edit drafts, keyed by server name. A card is in edit mode while its
  // entry exists; seeded the moment the card enters edit mode and cleared on
  // save or cancel.
  let editDrafts = $state<Record<string, EditDraft>>({})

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
        <button type="button" class="btn lead" onclick={() => (adding = true)}>Add server</button>
      {/if}
    {/snippet}
  </PaneHeader>

  {#if adding}
    <McpAddForm onSaved={() => (adding = false)} onCancel={() => (adding = false)} />
  {/if}

  {#if config.mcp.length === 0}
    <div class="placeholder">
      <p>No MCP servers declared. Add one above to expose it to every active harness.</p>
    </div>
  {:else}
    <div class="cards">
      {#each config.mcp as server (server.name)}
        <McpServerCard
          {server}
          drifted={drifted.has(server.name)}
          bind:draft={editDrafts[server.name]}
          onStartEdit={() => startEdit(server)}
          onCancelEdit={() => cancelEdit(server.name)}
          onSubmitEdit={() => submitEdit(server.name)}
        />
      {/each}
    </div>
  {/if}
{/if}

<style>
  .cards {
    display: flex;
    flex-direction: column;
    gap: var(--space-0);
  }
</style>
