<script lang="ts">
  // The four concept destinations. Each shows a count and a single health dot
  // when that section has any issue. Overview is not here, it lives in the
  // header. The dot is navigational only; the message lives in the issues tray.
  import { store, SECTIONS } from './store.svelte'
  import Dot from './lib/Dot.svelte'

  const counts = $derived(store.counts)
  const hasIssue = $derived(store.sectionHasIssue)
</script>

<nav class="sidebar" aria-label="Sections">
  <ul>
    {#each SECTIONS as item (item.id)}
      <li>
        <button
          type="button"
          class="dest"
          class:active={store.section === item.id}
          aria-current={store.section === item.id ? 'page' : undefined}
          onclick={() => store.select(item.id)}
        >
          <span class="label">{item.label}</span>
          {#if hasIssue[item.id]}
            <Dot />
          {/if}
          <span class="count">{counts[item.id]}</span>
        </button>
      </li>
    {/each}
  </ul>
</nav>

<style>
  .sidebar {
    border-right: 1px solid var(--border);
    background: var(--bg-sunken);
    overflow-y: auto;
    padding: 0.6rem 0.5rem;
  }

  ul {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 0.15rem;
  }

  .dest {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    width: 100%;
    padding: 0.45rem 0.65rem;
    border: none;
    border-radius: 7px;
    background: transparent;
    color: var(--text);
    font: inherit;
    text-align: left;
    cursor: pointer;
  }

  .dest:hover {
    background: var(--hover);
  }

  .dest.active {
    background: var(--accent-soft);
    color: var(--accent-text);
    font-weight: 600;
  }

  .label {
    flex: 1;
    min-width: 0;
  }

  .count {
    color: var(--text-faint);
    font-variant-numeric: tabular-nums;
    font-size: 0.88em;
  }

  .dest.active .count {
    color: var(--accent-text);
  }
</style>
