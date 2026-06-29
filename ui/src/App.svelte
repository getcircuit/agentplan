<script lang="ts">
  // The whole app: a persistent header, a five-item sidebar (Skills, Custom
  // Agents, MCP, Instructions, Harnesses), and one working column that swaps
  // panes. The store is the single source of truth; every control posts
  // immediately and re-renders from the returned state. No dirty/save state;
  // each pane uses a master-detail layout with the detail opening beside the
  // list when an item is selected.
  import { store } from './store.svelte'
  import Header from './Header.svelte'
  import Sidebar from './Sidebar.svelte'
  import SkillsPane from './SkillsPane.svelte'
  import CustomAgentsPane from './CustomAgentsPane.svelte'
  import McpPane from './McpPane.svelte'
  import InstructionsPane from './InstructionsPane.svelte'
  import HarnessesPane from './HarnessesPane.svelte'

  const ready = $derived(store.state !== null)
</script>

<div class="app" class:busy={store.busy} aria-busy={store.busy}>
  <Header />

  {#if !ready}
    <main class="loading">
      <p>Loading…</p>
    </main>
  {:else}
    <div class="body">
      <Sidebar />
      <main class="content">
        {#if store.section === 'skills'}
          <SkillsPane />
        {:else if store.section === 'custom-agents'}
          <CustomAgentsPane />
        {:else if store.section === 'mcp'}
          <McpPane />
        {:else if store.section === 'instructions'}
          <InstructionsPane />
        {:else if store.section === 'harnesses'}
          <HarnessesPane />
        {/if}
      </main>
    </div>
  {/if}

  {#if store.error}
    <div class="toast" role="alert">
      <span class="toast-message">{store.error}</span>
      <button
        type="button"
        class="toast-dismiss"
        aria-label="Dismiss error"
        onclick={() => store.dismissError()}>×</button
      >
    </div>
  {:else if store.notices.length > 0}
    <div class="toast notice" role="status">
      <span class="toast-message">{store.notices.join('\n')}</span>
      <button
        type="button"
        class="toast-dismiss"
        aria-label="Dismiss notices"
        onclick={() => store.dismissNotices()}>×</button
      >
    </div>
  {/if}
</div>

<style>
  .app {
    display: grid;
    grid-template-rows: auto 1fr;
    height: 100vh;
    position: relative;
  }

  .app.busy {
    cursor: progress;
  }

  .body {
    display: grid;
    grid-template-columns: minmax(12rem, 15rem) 1fr;
    min-height: 0;
    overflow: hidden;
  }

  .content {
    min-width: 0;
    overflow-y: auto;
    padding: var(--space-6) var(--space-6) 4rem;
  }

  .loading {
    display: flex;
    align-items: center;
    justify-content: center;
    color: var(--default-fg-muted);
  }

  .toast {
    position: fixed;
    bottom: 1.1rem;
    left: 50%;
    transform: translateX(-50%);
    display: flex;
    align-items: center;
    gap: var(--space-3);
    max-width: min(40rem, 90vw);
    padding: var(--space-2) var(--space-4);
    border-radius: var(--radius-md);
    background: color-mix(in srgb, var(--critical-bg-emphasis) 16%, var(--default-bg-surface));
    border: 1px solid color-mix(in srgb, var(--critical-bg-emphasis) 45%, transparent);
    box-shadow: var(--shadow-raised);
    z-index: 50;
  }

  .toast.notice {
    background: color-mix(in srgb, var(--warning-bg-emphasis) 16%, var(--default-bg-surface));
    border-color: color-mix(in srgb, var(--warning-bg-emphasis) 45%, transparent);
  }

  .toast-message {
    font-size: var(--text-md);
    word-break: break-word;
    white-space: pre-wrap;
  }

  .toast-dismiss {
    flex-shrink: 0;
    padding: 0 var(--space-1);
    border: none;
    background: transparent;
    color: inherit;
    font-size: var(--text-glyph);
    line-height: 1;
    cursor: pointer;
  }
</style>
