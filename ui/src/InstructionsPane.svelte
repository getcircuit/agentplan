<script lang="ts">
  // The Instructions working column, in three honest blocks:
  //   1. Composed AGENTS.md — there is no composed-text endpoint, so we show the
  //      ordered instruction layers and say plainly that the rendered file is not
  //      available here. We do not fake a preview.
  //   2. Instruction sources — config.sources.instructions, each with a lock when
  //      inherited; add a new pattern, remove your own.
  //   3. Your overlay — there is no overlay-edit endpoint yet, so this is a
  //      labeled read-only block. We do not invent an endpoint.
  import { store } from './store.svelte'
  import Lock from './lib/Lock.svelte'
  import Badge from './lib/Badge.svelte'

  const config = $derived(store.config)
  const sources = $derived(config?.sources.instructions ?? [])

  let newPattern = $state('')

  function addPattern() {
    const pattern = newPattern.trim()
    if (!pattern) return
    store.addInstructionSource(pattern)
    newPattern = ''
  }
</script>

{#if config}
  <section class="block">
    <h2>Composed AGENTS.md</h2>
    <p class="muted">
      The generated AGENTS.md is assembled from the layers below, in order. The
      rendered file is not served here, so this lists the inputs rather than the
      composed text. Run Generate to write it to disk.
    </p>
    <ol class="layers">
      {#each sources as source (source.path)}
        <li>
          <span class="layer-path">{source.path}</span>
          <Badge>{source.provenance}</Badge>
        </li>
      {:else}
        <li class="muted">No instruction layers configured.</li>
      {/each}
    </ol>
  </section>

  <section class="block">
    <h2>Instruction sources</h2>
    <div class="sources">
      {#each sources as source (source.path)}
        <div class="source-row">
          <span class="source-path">{source.path}</span>
          {#if source.provenance === 'inherited'}
            <Lock />
          {:else}
            <button
              type="button"
              class="link danger"
              onclick={() => store.removeInstructionSource(source.path)}
            >
              Remove
            </button>
          {/if}
        </div>
      {/each}

      <form class="add" onsubmit={(event) => { event.preventDefault(); addPattern() }}>
        <input
          type="text"
          placeholder="Glob or path, e.g. docs/agents/*.md"
          bind:value={newPattern}
          aria-label="New instruction pattern"
        />
        <button type="submit" class="primary" disabled={!newPattern.trim()}>Add</button>
      </form>
    </div>
  </section>

  <section class="block">
    <h2>Your overlay</h2>
    <p class="muted">
      Inline overlay editing is not wired up yet. For now, edit your overlay
      markdown directly in the workspace; in-app editing is coming soon.
    </p>
    <div class="overlay" aria-readonly="true">
      <span class="coming">Editor coming soon</span>
    </div>
  </section>
{/if}

<style>
  .block {
    margin-bottom: 1.6rem;
  }

  h2 {
    margin: 0 0 0.4rem;
    font-size: 0.95rem;
    font-weight: 600;
  }

  .muted {
    color: var(--text-muted);
    line-height: 1.5;
    margin: 0 0 0.6rem;
  }

  .layers {
    margin: 0;
    padding-left: 1.2rem;
    display: flex;
    flex-direction: column;
    gap: 0.3rem;
  }

  .layer-path,
  .source-path {
    font-family: var(--mono);
    font-size: 0.85em;
  }

  .sources {
    display: flex;
    flex-direction: column;
    gap: 0.4rem;
  }

  .source-row {
    display: flex;
    align-items: center;
    gap: 0.5rem;
  }

  .source-path {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .add {
    display: flex;
    gap: 0.4rem;
    margin-top: 0.2rem;
  }

  .add input {
    flex: 1;
    min-width: 0;
  }

  input {
    padding: 0.35rem 0.5rem;
    border: 1px solid var(--border);
    border-radius: 6px;
    background: var(--bg);
    color: var(--text);
    font: inherit;
  }

  input:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -1px;
  }

  .primary {
    padding: 0.35rem 0.9rem;
    border: 1px solid transparent;
    border-radius: 6px;
    background: var(--accent);
    color: white;
    font: inherit;
    font-weight: 600;
    cursor: pointer;
  }

  .primary:disabled {
    opacity: 0.5;
    cursor: default;
  }

  .link {
    border: none;
    background: transparent;
    color: var(--danger);
    font: inherit;
    cursor: pointer;
    padding: 0;
  }

  .overlay {
    display: flex;
    align-items: center;
    justify-content: center;
    min-height: 5rem;
    border: 1px dashed var(--border-strong);
    border-radius: var(--radius);
    background: var(--bg-sunken);
  }

  .coming {
    color: var(--text-faint);
    font-size: 0.9em;
  }
</style>
