<script lang="ts">
  // The Harnesses working column. One row per agent from config.targets, laid
  // out as an authority-tier pipeline: the human harness name, a quiet detection
  // badge, then on the trailing edge the provenance marker (an accent pip when
  // you set the gate, a lock when it is inherited) and the on/off toggle.
  //
  // A user-set gate is marked with the edited pip; it is reverted through the
  // global "Reset changes" in the sidebar, not per row. There is no per-row reset
  // and no per-skill matrix; the pane header explains the spread.
  import { store, anchorFor } from './store.svelte'
  import Switch from './lib/Switch.svelte'
  import Badge from './lib/Badge.svelte'
  import Provenance from './lib/Provenance.svelte'
  import PaneHeader from './lib/PaneHeader.svelte'

  const targets = $derived(store.config?.targets ?? [])
</script>

<section>
  <PaneHeader
    title="Harnesses"
    description="Enabled harnesses receive all active skills and MCP servers."
  />

  {#if targets.length === 0}
    <div class="placeholder">
      <p>No harnesses detected yet.</p>
    </div>
  {:else}
    <ul class="rows">
      {#each targets as target (target.agentId)}
        {@const on = store.targetOn(target)}
        {@const inherited = target.provenance === 'inherited'}
        {@const overridden = store.isTargetOverridden(target)}
        <li class="row" id={anchorFor('harnesses', target.agentId)}>
          <!-- The whole strip IS the switch: a single focusable control that is
               clickable and keyboard-operable across its full width, with the
               pill as its visual indicator and the provenance marker showing
               whether the gate is user-set (pip) or inherited (lock). -->
          <button
            type="button"
            class="gate"
            role="switch"
            aria-checked={on}
            aria-label={`Toggle harness ${target.label}`}
            onclick={() => store.setTarget(target.agentId, on ? 'disabled' : 'enabled')}
          >
            <span class="agent">{target.label}</span>
            {#if target.active}
              <Badge role="quiet" title="This tool looks installed and its bridge is active">
                detected
              </Badge>
            {:else}
              <Badge role="quiet" title="This tool was not detected on this host">
                not detected
              </Badge>
            {/if}
            <span class="spacer"></span>
            <span class="provenance-slot">
              <Provenance
                {inherited}
                {overridden}
                label={false}
                pipTitle="You set this harness gate"
                lockTitle="Inherited gate; suppress only"
              />
            </span>
            <Switch state={on ? 'on' : 'off'} presentational />
          </button>
        </li>
      {/each}
    </ul>
  {/if}
</section>

<style>
  .rows {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: var(--space-0);
  }

  .row {
    display: flex;
    align-items: center;
    gap: var(--space-2);
  }

  /* The row strip is the switch: it owns the click, the keyboard, and the focus
     ring, and stretches to fill the row so the whole strip is the hit target. */
  .gate {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    flex: 1;
    min-width: 0;
    padding: var(--space-2) var(--space-2);
    border: none;
    border-radius: var(--radius-md);
    background: transparent;
    color: inherit;
    font: inherit;
    text-align: left;
    cursor: pointer;
  }

  .gate:hover {
    background: var(--default-bg-hover);
  }

  .gate:focus-visible {
    outline: 2px solid var(--brand-bg-emphasis);
    outline-offset: -2px;
    border-radius: var(--radius-md);
  }

  .agent {
    font-weight: 500;
  }

  .spacer {
    flex: 1;
  }
</style>
