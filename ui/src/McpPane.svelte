<script lang="ts">
  // The MCP working column. An "Add server" button reveals an inline form
  // (name, transport, then the fields that transport needs). Below it, one card
  // per declared server: name, transport badge, enabled toggle, a red drift flag
  // when its materialized artifact diverged, and a lock when inherited. Expand a
  // card to edit its fields inline (mcp.set on save). Inherited servers are
  // read-only and can only be suppressed (mcp.enable enabled:false); only your
  // own servers can be removed (mcp.remove). Servers go to all active harnesses.
  import { store } from './store.svelte'
  import type { McpServer, McpServerDef } from './types'
  import Accordion from './lib/Accordion.svelte'
  import Toggle from './lib/Toggle.svelte'
  import Badge from './lib/Badge.svelte'
  import Lock from './lib/Lock.svelte'

  const config = $derived(store.config)
  const drifted = $derived(store.driftedMcpServers)

  type Transport = 'local' | 'remote'

  // One editor model that backs both the add-form and the per-card field editor.
  type Draft = {
    name: string
    transport: Transport
    command: string
    args: string
    env: string
    url: string
    headers: string
  }

  function emptyDraft(): Draft {
    return { name: '', transport: 'local', command: '', args: '', env: '', url: '', headers: '' }
  }

  // Parses `KEY=value` lines into a record; blank lines and lines without `=`
  // are skipped. Used for both env and headers.
  function parseRecord(text: string): Record<string, string> {
    const out: Record<string, string> = {}
    for (const line of text.split('\n')) {
      const trimmed = line.trim()
      if (!trimmed) continue
      const eq = trimmed.indexOf('=')
      if (eq === -1) continue
      out[trimmed.slice(0, eq).trim()] = trimmed.slice(eq + 1).trim()
    }
    return out
  }

  function parseArgs(text: string): string[] {
    return text
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0)
  }

  function buildServer(draft: Draft): McpServerDef {
    if (draft.transport === 'remote') {
      const headers = parseRecord(draft.headers)
      return {
        enabled: true,
        type: 'remote',
        url: draft.url.trim() || undefined,
        ...(Object.keys(headers).length ? { headers } : {}),
      }
    }
    const env = parseRecord(draft.env)
    return {
      enabled: true,
      type: 'local',
      command: draft.command.trim() || undefined,
      args: parseArgs(draft.args),
      ...(Object.keys(env).length ? { env } : {}),
    }
  }

  // Add-server form state.
  let adding = $state(false)
  let addDraft = $state<Draft>(emptyDraft())

  function submitAdd() {
    const name = addDraft.name.trim()
    if (!name) return
    store.setMcpServer(name, buildServer(addDraft))
    addDraft = emptyDraft()
    adding = false
  }

  // Per-card edit drafts, keyed by server name. Seeded from the server when the
  // card is first expanded for editing.
  let editDrafts = $state<Record<string, Draft>>({})

  function startEdit(server: McpServer) {
    editDrafts = {
      ...editDrafts,
      [server.name]: {
        name: server.name,
        transport: server.type === 'remote' ? 'remote' : 'local',
        command: '',
        args: '',
        env: '',
        url: '',
        headers: '',
      },
    }
  }

  function submitEdit(name: string) {
    const draft = editDrafts[name]
    if (!draft) return
    store.setMcpServer(name, buildServer(draft))
    const { [name]: _removed, ...rest } = editDrafts
    editDrafts = rest
  }
</script>

{#if config}
  <div class="head">
    <p class="note">Servers go to all active harnesses.</p>
    <button type="button" class="add" onclick={() => (adding = !adding)}>
      {adding ? 'Cancel' : 'Add server'}
    </button>
  </div>

  {#if adding}
    <form class="form" onsubmit={(event) => { event.preventDefault(); submitAdd() }}>
      <label>
        <span>Name</span>
        <input type="text" bind:value={addDraft.name} placeholder="my-server" />
      </label>
      <label>
        <span>Transport</span>
        <select bind:value={addDraft.transport}>
          <option value="local">local</option>
          <option value="remote">remote</option>
        </select>
      </label>

      {#if addDraft.transport === 'local'}
        <label>
          <span>Command</span>
          <input type="text" bind:value={addDraft.command} placeholder="npx" />
        </label>
        <label>
          <span>Args (one per line)</span>
          <textarea bind:value={addDraft.args} rows="2"></textarea>
        </label>
        <label>
          <span>Env (KEY=value per line)</span>
          <textarea bind:value={addDraft.env} rows="2"></textarea>
        </label>
      {:else}
        <label>
          <span>URL</span>
          <input type="text" bind:value={addDraft.url} placeholder="https://…" />
        </label>
        <label>
          <span>Headers (KEY=value per line)</span>
          <textarea bind:value={addDraft.headers} rows="2"></textarea>
        </label>
      {/if}

      <button type="submit" class="add" disabled={!addDraft.name.trim()}>Save server</button>
    </form>
  {/if}

  {#if config.mcp.length === 0}
    <div class="placeholder">
      <p>No MCP servers declared. Add one above to expose it to every active harness.</p>
    </div>
  {:else}
    <div class="cards">
      {#each config.mcp as server (server.name)}
        {@const inherited = server.provenance === 'inherited'}
        {@const isDrifted = drifted.has(server.name)}
        {@const draft = editDrafts[server.name]}
        <Accordion
          id={'row-mcp-' + server.name.replace(/[^a-zA-Z0-9_-]/g, '_')}
          open={store.isRowExpanded('mcp:' + server.name)}
          onToggle={() => store.toggleRow('mcp:' + server.name)}
        >
          {#snippet header()}
            <span class="server-name">{server.name}</span>
            <Badge>{server.type ?? 'unknown'}</Badge>
            {#if isDrifted}
              <Badge tone="danger">drift</Badge>
            {/if}
          {/snippet}

          {#snippet trailing()}
            {#if inherited}
              <Lock />
            {/if}
            <Toggle
              on={server.enabled}
              label={`Toggle server ${server.name}`}
              disabled={inherited && server.enabled === false}
              onToggle={() => store.setMcpEnabled(server.name, !server.enabled)}
            />
          {/snippet}

          <div class="detail">
            <p class="targets">
              Materializes to:
              {#if server.materializedTargets.length}
                {server.materializedTargets.join(', ')}
              {:else}
                <span class="muted">no active harness yet</span>
              {/if}
            </p>

            {#if isDrifted}
              <p class="drift-msg">The materialized config drifted from the plan. Regenerate to restore it.</p>
            {/if}

            {#if inherited}
              <p class="muted">Inherited from the base config. You can suppress it, but not edit or remove it.</p>
              <div class="action">
                <button
                  type="button"
                  class="row-action"
                  disabled={server.enabled === false}
                  onclick={() => store.setMcpEnabled(server.name, false)}
                >
                  Suppress
                </button>
              </div>
            {:else if draft}
              <form class="form" onsubmit={(event) => { event.preventDefault(); submitEdit(server.name) }}>
                <label>
                  <span>Transport</span>
                  <select bind:value={draft.transport}>
                    <option value="local">local</option>
                    <option value="remote">remote</option>
                  </select>
                </label>
                {#if draft.transport === 'local'}
                  <label>
                    <span>Command</span>
                    <input type="text" bind:value={draft.command} placeholder="npx" />
                  </label>
                  <label>
                    <span>Args (one per line)</span>
                    <textarea bind:value={draft.args} rows="2"></textarea>
                  </label>
                  <label>
                    <span>Env (KEY=value per line)</span>
                    <textarea bind:value={draft.env} rows="2"></textarea>
                  </label>
                {:else}
                  <label>
                    <span>URL</span>
                    <input type="text" bind:value={draft.url} placeholder="https://…" />
                  </label>
                  <label>
                    <span>Headers (KEY=value per line)</span>
                    <textarea bind:value={draft.headers} rows="2"></textarea>
                  </label>
                {/if}
                <div class="action">
                  <button type="submit" class="add">Save</button>
                  <button
                    type="button"
                    class="link danger"
                    onclick={() => store.removeMcpServer(server.name)}
                  >
                    Remove
                  </button>
                </div>
                <p class="muted small">
                  Saving rewrites the whole server definition. Fields left blank are cleared.
                </p>
              </form>
            {:else}
              <div class="action">
                <button type="button" class="row-action" onclick={() => startEdit(server)}>
                  Edit fields
                </button>
                <button
                  type="button"
                  class="link danger"
                  onclick={() => store.removeMcpServer(server.name)}
                >
                  Remove
                </button>
              </div>
            {/if}
          </div>
        </Accordion>
      {/each}
    </div>
  {/if}
{/if}

<style>
  .head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 1rem;
    margin-bottom: 0.7rem;
  }

  .note {
    margin: 0;
    color: var(--text-muted);
    font-size: 0.9em;
  }

  .form {
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
    margin-bottom: 1rem;
    padding: 0.8rem;
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--bg-sunken);
  }

  label {
    display: flex;
    flex-direction: column;
    gap: 0.2rem;
    font-size: 0.86em;
  }

  label span {
    color: var(--text-muted);
  }

  input,
  select,
  textarea {
    padding: 0.35rem 0.5rem;
    border: 1px solid var(--border);
    border-radius: 6px;
    background: var(--bg);
    color: var(--text);
    font: inherit;
  }

  textarea {
    font-family: var(--mono);
    resize: vertical;
  }

  input:focus-visible,
  select:focus-visible,
  textarea:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -1px;
  }

  .cards {
    display: flex;
    flex-direction: column;
    gap: 0.1rem;
  }

  .server-name {
    font-weight: 500;
  }

  .detail {
    display: flex;
    flex-direction: column;
    gap: 0.6rem;
  }

  .targets {
    margin: 0;
    color: var(--text);
    font-size: 0.9em;
  }

  .drift-msg {
    margin: 0;
    color: var(--danger);
    font-size: 0.9em;
  }

  .action {
    display: flex;
    align-items: center;
    gap: 0.7rem;
  }

  .row-action,
  .add {
    padding: 0.3rem 0.8rem;
    border-radius: 6px;
    font: inherit;
    font-weight: 500;
    cursor: pointer;
  }

  .row-action {
    border: 1px solid var(--border-strong);
    background: var(--bg);
    color: var(--text);
  }

  .row-action:hover:not(:disabled) {
    background: var(--hover);
  }

  .row-action:disabled {
    opacity: 0.5;
    cursor: default;
  }

  .add {
    border: 1px solid transparent;
    background: var(--accent);
    color: white;
    font-weight: 600;
  }

  .add:disabled {
    opacity: 0.5;
    cursor: default;
  }

  .link {
    border: none;
    background: transparent;
    color: var(--accent-text);
    font: inherit;
    cursor: pointer;
    padding: 0;
  }

  .link.danger {
    color: var(--danger);
  }

  .muted {
    color: var(--text-muted);
  }

  .small {
    font-size: 0.84em;
  }

  .placeholder {
    padding: 2rem 0.5rem;
    color: var(--text-muted);
    text-align: center;
  }
</style>
