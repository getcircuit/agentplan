<script lang="ts">
  // The add-server form. A new server has no pre-existing secrets, so its
  // env/header values are typed here and written whole with `mcp.set`. The
  // transport select swaps the visible fields between local (command/args/cwd/
  // env) and remote (url/headers).
  import { store } from './store.svelte'
  import { emptyAddDraft, buildAddServer, type AddDraft } from './mcp-draft'
  import { autofocus } from './lib/attachments'

  let { onSaved, onCancel }: { onSaved: () => void; onCancel: () => void } = $props()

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
  <!-- Name carries the form; Transport is a 2-option select, so they share a row
       instead of each taking a full line. -->
  <div class="pair">
    <label class="grow">
      <span>Name</span>
      <input type="text" bind:value={draft.name} placeholder="my-server" {@attach autofocus} />
    </label>
    <label class="transport">
      <span>Transport</span>
      <select bind:value={draft.transport}>
        <option value="local">local</option>
        <option value="remote">remote</option>
      </select>
    </label>
  </div>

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

  <div class="actions field-row">
    <button type="submit" class="primary" disabled={!draft.name.trim()}>Save server</button>
    <button type="button" class="secondary" onclick={onCancel}>Cancel</button>
  </div>
</form>

<style>
  .form {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    margin-bottom: var(--space-4);
    padding: var(--space-3);
    border: 1px solid var(--default-border-subdued);
    border-radius: var(--radius-md);
    background: var(--default-bg-subtle);
  }

  label {
    display: flex;
    flex-direction: column;
    gap: var(--space-1);
    font-size: var(--text-md);
  }

  label span {
    color: var(--default-fg-muted);
  }

  /* Name + Transport on one line: Name takes the room, Transport stays compact. */
  .pair {
    display: flex;
    gap: var(--space-3);
  }

  .pair .grow {
    flex: 1;
    min-width: 0;
  }

  .pair .transport {
    flex: 0 0 9rem;
  }

  /* Save and Cancel sit together in a content-width footer (heights aligned by
     .field-row), never a full-width bar. */
  .actions {
    margin-top: var(--space-1);
  }
</style>
