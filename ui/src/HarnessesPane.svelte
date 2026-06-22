<script lang="ts">
  // The Harnesses working column. One row per agent from config.targets: the
  // agent id, a detected badge driven by its active flag, and a single global
  // on/off toggle (target.set). Inherited targets show a lock and are read-only.
  // No per-skill matrix; one note explains the spread.
  import { store, targetOn } from './store.svelte'
  import Toggle from './lib/Toggle.svelte'
  import Badge from './lib/Badge.svelte'
  import Lock from './lib/Lock.svelte'

  const targets = $derived(store.config?.targets ?? [])
</script>

<section>
  <p class="note">Enabled harnesses receive all active skills and MCP servers.</p>

  {#if targets.length === 0}
    <div class="placeholder">
      <p>No harnesses known yet. Generate to detect installed agents.</p>
    </div>
  {:else}
    <ul class="rows">
      {#each targets as target (target.agentId)}
        {@const on = targetOn(target)}
        {@const inherited = target.provenance === 'inherited'}
        <li class="row" id={'row-harnesses-' + target.agentId.replace(/[^a-zA-Z0-9_-]/g, '_')}>
          <span class="agent">{target.agentId}</span>
          {#if target.active}
            <Badge tone="accent">detected</Badge>
          {:else}
            <Badge>not detected</Badge>
          {/if}
          <span class="spacer"></span>
          {#if inherited}
            <Lock title="Inherited target; suppress only" />
          {/if}
          <Toggle
            {on}
            label={`Toggle harness ${target.agentId}`}
            onToggle={() => store.setTarget(target.agentId, on ? 'disabled' : 'enabled')}
          />
        </li>
      {/each}
    </ul>
  {/if}
</section>

<style>
  .note {
    margin: 0 0 0.9rem;
    color: var(--text-muted);
  }

  .rows {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 0.1rem;
  }

  .row {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    padding: 0.55rem 0.6rem;
    border-radius: var(--radius);
  }

  .row:hover {
    background: var(--hover);
  }

  .agent {
    font-weight: 500;
  }

  .spacer {
    flex: 1;
  }

  .placeholder {
    padding: 2rem 0.5rem;
    color: var(--text-muted);
    text-align: center;
  }
</style>
