<script lang="ts">
  // The add-skill-source form, opened in the detail column. A new root is a path
  // plus an exposure: global links a skill by its own name, scoped namespaces it
  // by its folder. Browse opens the OS folder dialog (server-side) and drops the
  // chosen workspace-relative path into the field; a cancel returns null and
  // leaves the field untouched. On submit the root is added and the form yields.
  import { store } from './store.svelte'
  import { autofocus } from './lib/attachments'
  import type { Exposure } from './types'

  let { onSaved, onCancel }: { onSaved: () => void; onCancel: () => void } = $props()

  let path = $state('')
  let exposure = $state<Exposure>('global')
  let picking = $state(false)

  async function browse() {
    picking = true
    try {
      const picked = await store.pickPath('folder')
      if (picked) path = picked
    } finally {
      picking = false
    }
  }

  function submit() {
    const trimmed = path.trim()
    if (!trimmed) return
    store.addSkillSource(exposure, trimmed)
    onSaved()
  }
</script>

<form
  class="form form-card add-root"
  onsubmit={(event) => {
    event.preventDefault()
    submit()
  }}
>
  <label>
    <span>Path</span>
    <span class="field-row">
      <input
        type="text"
        bind:value={path}
        placeholder="Path to a skills folder"
        aria-label="New skill source path"
        {@attach autofocus}
      />
      <button type="button" class="btn normal" onclick={browse} disabled={picking}>Browse</button>
    </span>
  </label>

  <label>
    <span>Exposure</span>
    <select bind:value={exposure} aria-label="Exposure">
      <option value="global">global</option>
      <option value="scoped">scoped</option>
    </select>
    <span class="help">
      global links a skill by its own name; scoped namespaces it by its folder (frontend/pr becomes
      frontend-pr)
    </span>
  </label>

  <div class="actions field-row">
    <button type="submit" class="btn lead" disabled={!path.trim()}>Add source</button>
    <button type="button" class="btn normal" onclick={onCancel}>Cancel</button>
  </div>
</form>

<style>
  /* The card frame and field-label styling come from .form-card in app.css; only
     the Path input + Browse pairing, the exposure help line, and the footer
     offset live here. */

  /* The Path input takes the room beside its Browse button. */
  .add-root input {
    flex: 1;
    min-width: 0;
  }

  /* The help line sits quietly under the Exposure select it explains. */
  .help {
    font-size: var(--text-sm);
    line-height: 1.45;
    color: var(--default-fg-subdued);
  }

  /* Add source and Cancel sit together in a content-width footer (heights aligned
     by .field-row), never a full-width bar. */
  .actions {
    margin-top: var(--space-1);
  }
</style>
