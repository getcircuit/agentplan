<script lang="ts">
  // The secrets-aware field editor for one existing server. It binds the live
  // edit draft: command line/cwd (or url), plus the secret key rows with their
  // Change/Remove/Add affordances. It never sees a secret value; each existing
  // key is a value-blind row that the user can remove or overwrite. The detail
  // column edits in place, so this is always live for a non-inherited server;
  // Save persists, Revert drops unsaved edits. Both are owned by the parent,
  // which holds the draft lifecycle.
  import Badge from './lib/Badge.svelte'
  import { buildEdit, type EditDraft } from './mcp-draft'

  let {
    draft = $bindable(),
    onSave,
    onRevert,
  }: { draft: EditDraft; onSave: () => void; onRevert: () => void } = $props()

  // The form's live state, so Save and Revert are never silent no-ops:
  //  - `dirty` is true only when the draft diverges from the server on disk
  //    (buildEdit emits an empty patch otherwise). Save and Revert are disabled
  //    when clean, so a click always does something visible.
  //  - `missingRequired` flags the one required field (command for local, url for
  //    remote) being blank: an error state that blocks Save until it is filled.
  const dirty = $derived(Object.keys(buildEdit(draft)).length > 0)
  const missingRequired = $derived(
    draft.transport === 'remote' ? draft.url.trim() === '' : draft.command.trim() === '',
  )

  // Appends a typed key/value as a committed new-secret row so it persists and
  // is sent on save. Duplicate keys overwrite the existing row's intent.
  function addSecret() {
    const key = draft.newKey.trim()
    if (!key) return
    const value = draft.newValue
    const existing = draft.secrets.find((row) => row.key === key)
    if (existing) {
      existing.removed = false
      existing.changing = true
      existing.value = value
    } else {
      draft.secrets = [...draft.secrets, { key, isNew: true, removed: false, changing: true, value }]
    }
    draft.newKey = ''
    draft.newValue = ''
  }
</script>

<form class="form form-card" onsubmit={(event) => { event.preventDefault(); onSave() }}>
  <p class="form-note">
    Transport is <strong>{draft.transport}</strong>. To change it, remove and re-add the server.
  </p>

  {#if draft.transport === 'local'}
    <label>
      <span>Command</span>
      <input
        type="text"
        bind:value={draft.command}
        placeholder="npx -y @sveltejs/mcp"
        aria-invalid={missingRequired}
        aria-describedby={missingRequired ? 'mcp-command-error' : undefined}
      />
      {#if missingRequired}
        <span id="mcp-command-error" class="field-error">Command is required.</span>
      {/if}
    </label>
    <label>
      <span>Working directory</span>
      <input type="text" bind:value={draft.cwd} placeholder="." />
    </label>
  {:else}
    <label>
      <span>URL</span>
      <input
        type="text"
        bind:value={draft.url}
        placeholder="https://…"
        aria-invalid={missingRequired}
        aria-describedby={missingRequired ? 'mcp-url-error' : undefined}
      />
      {#if missingRequired}
        <span id="mcp-url-error" class="field-error">URL is required.</span>
      {/if}
    </label>
  {/if}

  <fieldset class="secrets">
    <legend>{draft.transport === 'remote' ? 'Headers' : 'Environment'}</legend>
    {#if draft.secrets.length === 0}
      <p class="muted small">None yet.</p>
    {/if}
    {#if draft.secrets.length > 0}
      <div class="secret-grid">
        {#each draft.secrets as secret (secret.key)}
          <code class="secret-key" class:removed={secret.removed} title={secret.key}>{secret.key}</code>

          <div class="secret-value">
            {#if secret.changing || secret.isNew}
              <input
                type="text"
                bind:value={secret.value}
                placeholder="New value"
                aria-label={`Value for ${secret.key}`}
              />
            {:else if !secret.removed}
              <span class="masked">••••• (set)</span>
            {/if}
          </div>

          <div class="secret-meta">
            {#if secret.isNew}
              <Badge role="new">new</Badge>
            {:else if secret.removed}
              <Badge role="willRemove">will remove</Badge>
            {/if}
            {#if !secret.isNew && !secret.removed}
              <button
                type="button"
                class="btn quiet"
                aria-label={`${secret.changing ? 'Keep' : 'Change'} ${secret.key}`}
                onclick={() => (secret.changing = !secret.changing)}
              >
                {secret.changing ? 'Keep' : 'Change'}
              </button>
            {/if}
            {#if secret.isNew}
              <button
                type="button"
                class="btn quiet danger"
                aria-label={`Discard ${secret.key}`}
                onclick={() =>
                  (draft.secrets = draft.secrets.filter((row) => row !== secret))}
              >
                Discard
              </button>
            {:else}
              <button
                type="button"
                class={secret.removed ? 'btn quiet' : 'btn quiet danger'}
                aria-label={`${secret.removed ? 'Undo' : 'Remove'} ${secret.key}`}
                onclick={() => (secret.removed = !secret.removed)}
              >
                {secret.removed ? 'Undo' : 'Remove'}
              </button>
            {/if}
          </div>
        {/each}
      </div>
    {/if}

    <div class="add-secret field-row">
      <input
        type="text"
        bind:value={draft.newKey}
        placeholder="KEY"
        aria-label="New secret key"
      />
      <input
        type="text"
        bind:value={draft.newValue}
        placeholder="value"
        aria-label="New secret value"
      />
      <button
        type="button"
        class="btn normal"
        disabled={!draft.newKey.trim()}
        onclick={addSecret}
      >
        {draft.transport === 'remote' ? 'Add header' : 'Add variable'}
      </button>
    </div>
  </fieldset>

  <div class="action field-row">
    <button type="submit" class="btn lead" disabled={!dirty || missingRequired}>Save</button>
    <button type="button" class="btn normal" onclick={onRevert} disabled={!dirty}>
      Revert
    </button>
    {#if !dirty}
      <span class="action-hint">No changes yet.</span>
    {/if}
  </div>
  <p class="muted small">
    Only fields you change are sent. Secret values you do not touch stay exactly as they are.
  </p>
</form>

<style>
  /* The card frame and field-label styling come from .form-card in app.css; this
     editor keeps only its own note, secrets fieldset, and secret-row rules. */
  .form-note {
    margin: 0;
    color: var(--default-fg-muted);
    font-size: var(--text-md);
  }

  .secrets {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    margin: 0;
    padding: var(--space-2);
    border: 1px solid var(--default-border-subdued);
    border-radius: var(--radius-sm);
  }

  .secrets legend {
    padding: 0 var(--space-1);
    color: var(--default-fg-muted);
    font-size: var(--text-sm);
    text-transform: uppercase;
    letter-spacing: 0.05em;
  }

  /* Key, value, and meta as three aligned columns: the key column sizes to the
     widest key across rows, so every value input starts at the same x and the
     status + actions sit on a stable right rail. Balance over a ragged flex row. */
  .secret-grid {
    display: grid;
    grid-template-columns: minmax(0, auto) minmax(4rem, 1fr) auto;
    align-items: center;
    gap: var(--space-1) var(--space-2);
  }

  .secret-key {
    font-family: var(--mono);
    font-size: var(--text-md);
    max-width: 12rem;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .secret-key.removed {
    text-decoration: line-through;
    color: var(--default-fg-subdued);
  }

  .secret-value {
    min-width: 0;
  }

  .secret-value input {
    width: 100%;
  }

  .masked {
    color: var(--default-fg-subdued);
    font-size: var(--text-sm);
    letter-spacing: 0.05em;
  }

  /* The new / will-remove status and the row actions, grouped on the right rail
     so they never push the key or value columns out of alignment. */
  .secret-meta {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    flex-wrap: wrap;
    gap: var(--space-1) var(--space-2);
  }

  /* The add-secret row wraps in the narrow detail column: the KEY and value inputs
     share the first line, and the Add button drops to its own line rather than
     overflowing the panel. */
  .add-secret {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-2);
    margin-top: var(--space-1);
  }

  .add-secret input {
    flex: 1 1 7rem;
    min-width: 0;
  }

  .add-secret button {
    flex: 0 0 auto;
  }

  .action {
    display: flex;
    align-items: center;
    gap: var(--space-3);
  }

  /* A quiet hint beside the disabled Save/Revert, so the disabled state is
     explained rather than just inert. */
  .action-hint {
    color: var(--default-fg-subdued);
    font-size: var(--text-sm);
  }

  code {
    font-family: var(--mono);
    font-size: var(--text-md);
  }
</style>
