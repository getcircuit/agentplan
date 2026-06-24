<script lang="ts">
  // The add-server form. A new server has no pre-existing secrets, so its
  // env/header values are typed here and written whole with `mcp.set`. The
  // transport select swaps the visible fields between local (command/cwd/env)
  // and remote (url/headers). The local "Command" field takes a whole command
  // line that is shell-split into command + args at write time.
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

<form class="form form-card" onsubmit={(event) => { event.preventDefault(); submit() }}>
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
      <input type="text" bind:value={draft.command} placeholder="npx -y @sveltejs/mcp" />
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
    <button type="submit" class="btn lead" disabled={!draft.name.trim()}>Save server</button>
    <button type="button" class="btn normal" onclick={onCancel}>Cancel</button>
  </div>
</form>

<style>
  /* The card frame and field-label styling come from .form-card in app.css; only
     this form's two-up Name + Transport row and its footer offset live here. */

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
