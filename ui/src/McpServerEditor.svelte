<script lang="ts">
  // The secrets-aware field editor for one existing server. It binds the live
  // edit draft: command/args/cwd (or url), plus the secret key rows with their
  // Change/Remove/Add affordances. It never sees a secret value; each existing
  // key is a value-blind row that the user can remove or overwrite. Save and
  // Cancel are owned by the parent, which holds the draft lifecycle.
  import Badge from './lib/Badge.svelte'
  import { autofocus } from './lib/attachments'
  import type { EditDraft } from './mcp-draft'

  let {
    draft = $bindable(),
    onSave,
    onCancel,
  }: { draft: EditDraft; onSave: () => void; onCancel: () => void } = $props()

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

<form class="form" onsubmit={(event) => { event.preventDefault(); onSave() }}>
  <p class="form-note">
    Transport is <strong>{draft.transport}</strong>. To change it, remove and re-add the server.
  </p>

  {#if draft.transport === 'local'}
    <label>
      <span>Command</span>
      <input type="text" bind:value={draft.command} placeholder="npx" {@attach autofocus} />
    </label>
    <label>
      <span>Args (one per line)</span>
      <textarea bind:value={draft.args} rows="2"></textarea>
    </label>
    <label>
      <span>Working directory</span>
      <input type="text" bind:value={draft.cwd} placeholder="." />
    </label>
  {:else}
    <label>
      <span>URL</span>
      <input type="text" bind:value={draft.url} placeholder="https://…" {@attach autofocus} />
    </label>
  {/if}

  <fieldset class="secrets">
    <legend>{draft.transport === 'remote' ? 'Headers' : 'Environment'}</legend>
    {#if draft.secrets.length === 0}
      <p class="muted small">None yet.</p>
    {/if}
    {#each draft.secrets as secret (secret.key)}
      <div class="secret-row" class:removed={secret.removed}>
        <code class="secret-key">{secret.key}</code>
        {#if secret.isNew}
          <Badge role="new">new</Badge>
        {:else if secret.removed}
          <Badge role="willRemove">will remove</Badge>
        {:else}
          <span class="masked">••••• (set)</span>
        {/if}

        {#if secret.changing || secret.isNew}
          <input
            class="secret-value"
            type="text"
            bind:value={secret.value}
            placeholder="New value"
            aria-label={`Value for ${secret.key}`}
          />
        {/if}

        <span class="secret-actions">
          {#if !secret.isNew && !secret.removed}
            <button
              type="button"
              class="link"
              onclick={() => (secret.changing = !secret.changing)}
            >
              {secret.changing ? 'Keep' : 'Change'}
            </button>
          {/if}
          {#if secret.isNew}
            <button
              type="button"
              class="field-delete"
              onclick={() =>
                (draft.secrets = draft.secrets.filter((row) => row !== secret))}
            >
              Discard
            </button>
          {:else}
            <button
              type="button"
              class={secret.removed ? 'link' : 'field-delete'}
              onclick={() => (secret.removed = !secret.removed)}
            >
              {secret.removed ? 'Undo' : 'Remove'}
            </button>
          {/if}
        </span>
      </div>
    {/each}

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
        class="secondary"
        disabled={!draft.newKey.trim()}
        onclick={addSecret}
      >
        {draft.transport === 'remote' ? 'Add header' : 'Add variable'}
      </button>
    </div>
  </fieldset>

  <div class="action field-row">
    <button type="submit" class="primary">Save</button>
    <button type="button" class="secondary" onclick={onCancel}>
      Cancel
    </button>
  </div>
  <p class="muted small">
    Only fields you change are sent. Secret values you do not touch stay exactly as they are.
  </p>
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

  .form-note {
    margin: 0;
    color: var(--default-fg-muted);
    font-size: var(--text-md);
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

  .secret-row {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    flex-wrap: wrap;
  }

  .secret-row.removed .secret-key {
    text-decoration: line-through;
    color: var(--default-fg-subdued);
  }

  .secret-key {
    font-family: var(--mono);
    font-size: var(--text-md);
  }

  .masked {
    color: var(--default-fg-subdued);
    font-size: var(--text-sm);
    letter-spacing: 0.05em;
  }

  .secret-value {
    flex: 1;
    min-width: 8rem;
  }

  .secret-actions {
    display: flex;
    gap: var(--space-2);
    margin-left: auto;
  }

  .add-secret {
    display: flex;
    gap: var(--space-2);
    margin-top: var(--space-1);
  }

  .add-secret input {
    flex: 1;
    min-width: 0;
  }

  .action {
    display: flex;
    align-items: center;
    gap: var(--space-3);
  }

  code {
    font-family: var(--mono);
    font-size: var(--text-md);
  }
</style>
