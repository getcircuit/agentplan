<script lang="ts">
  // The add-server form. A new server has no pre-existing secrets, so its
  // env/header values are typed here and written whole with `mcp.set`. The
  // transport select swaps the visible fields between local (command/args/cwd/
  // env) and remote (url/headers).
  import { store } from './store.svelte'
  import { emptyAddDraft, buildAddServer, type AddDraft } from './mcp-draft'
  import { autofocus } from './lib/attachments'

  let { onSaved }: { onSaved: () => void } = $props()

  let draft = $state<AddDraft>(emptyAddDraft())

  function submit() {
    const name = draft.name.trim()
    if (!name) return
    store.setMcpServer(name, buildAddServer(draft))
    draft = emptyAddDraft()
    onSaved()
  }
</script>

<form class="form" onsubmit={(event) => { event.preventDefault(); submit() }}>
  <label>
    <span>Name</span>
    <input type="text" bind:value={draft.name} placeholder="my-server" {@attach autofocus} />
  </label>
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
      <span>Working directory (optional)</span>
      <input type="text" bind:value={draft.cwd} placeholder="." />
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

  <button type="submit" class="primary" disabled={!draft.name.trim()}>Save server</button>
</form>

<style>
  .form {
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
    margin-bottom: 1rem;
    padding: 0.8rem;
    border: 1px solid var(--default-border-subdued);
    border-radius: var(--radius-md);
    background: var(--default-bg-subtle);
  }

  label {
    display: flex;
    flex-direction: column;
    gap: 0.2rem;
    font-size: 0.86em;
  }

  label span {
    color: var(--default-fg-muted);
  }
</style>
