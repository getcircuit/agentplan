<script lang="ts">
  // The four concept destinations and, pinned to the bottom, the rare and
  // destructive Reset changes control. Each destination shows a count and a
  // single health dot when that section has any issue. Overview is not here, it
  // lives in the header. The dot is navigational only; the message lives in the
  // issues tray.
  //
  // Reset changes is deliberately quiet: a muted text button at the foot of the
  // column, never competing with the nav. It uses a two-step inline confirm in
  // place of a browser confirm() (which does not run in headless tests). The
  // first click reveals the confirm affordance; a successful reset disables the
  // control via hasOverrides, so no explicit reset of this flag is needed after
  // Confirm.
  import { store, SECTIONS } from './store.svelte'
  import Dot from './lib/Dot.svelte'

  const counts = $derived(store.counts)
  const hasIssue = $derived(store.sectionHasIssue)

  let confirmingReset = $state(false)

  function confirmReset() {
    store.resetChanges()
    confirmingReset = false
  }
</script>

<div class="sidebar">
  <nav class="nav" aria-label="Sections">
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
            <span class="gutter">
              {#if hasIssue[item.id]}
                <Dot />
              {/if}
            </span>
            <span class="label">{item.label} <span class="count">({counts[item.id]})</span></span>
          </button>
        </li>
      {/each}
    </ul>
  </nav>

  <div class="footer">
    {#if confirmingReset}
      <div class="reset-confirm" role="group" aria-label="Confirm reset">
        <span class="reset-prompt">Reset everything?</span>
        <button type="button" class="reset-action danger" disabled={store.busy} onclick={confirmReset}>
          Confirm
        </button>
        <button
          type="button"
          class="reset-action"
          disabled={store.busy}
          onclick={() => (confirmingReset = false)}
        >
          Cancel
        </button>
      </div>
    {:else}
      <button
        type="button"
        class="reset-link"
        disabled={!store.hasOverrides}
        title="Remove all your overrides and revert to the inherited base"
        onclick={() => (confirmingReset = true)}
      >
        Reset changes
      </button>
    {/if}
  </div>
</div>

<style>
  .sidebar {
    display: flex;
    flex-direction: column;
    min-height: 0;
    border-right: 1px solid var(--default-border-subdued);
    background: var(--default-bg-subtle);
    padding: var(--space-2) var(--space-2);
  }

  .nav {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
  }

  ul {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: var(--space-0);
  }

  .dest {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    width: 100%;
    padding: var(--space-2) var(--space-3);
    border: none;
    border-radius: var(--radius-sm);
    background: transparent;
    color: var(--default-fg-emphasis);
    font: inherit;
    text-align: left;
    cursor: pointer;
  }

  .dest:hover {
    background: var(--default-bg-hover);
  }

  .dest.active {
    background: var(--brand-bg-neutral);
    color: var(--brand-fg-emphasis);
    font-weight: 600;
  }

  /* A fixed status gutter at the leading edge: transparent when healthy, so the
     label and count never jitter when a health dot appears or clears. */
  .gutter {
    flex-shrink: 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 0.5rem;
  }

  .label {
    flex: 1;
    min-width: 0;
  }

  /* The count rides right after the label as "(n)", not pinned to the far edge. */
  .count {
    color: var(--default-fg-muted);
    font-variant-numeric: tabular-nums;
    font-size: var(--text-md);
  }

  .dest.active .count {
    color: var(--brand-fg-emphasis);
  }

  /* A quiet footer for the rare, destructive reset. It is muted text, never a
     bordered button, so it never competes with the nav above it. */
  .footer {
    flex-shrink: 0;
    display: flex;
    align-items: center;
    padding: var(--space-3) var(--space-3) var(--space-0);
    margin-top: var(--space-2);
    border-top: 1px solid var(--default-border-subdued);
  }

  .reset-link {
    padding: var(--space-1) 0;
    border: none;
    background: transparent;
    color: var(--default-fg-muted);
    font: inherit;
    font-size: var(--text-md);
    text-align: left;
    cursor: pointer;
  }

  .reset-link:hover:not(:disabled) {
    color: var(--default-fg-emphasis);
  }

  .reset-link:disabled {
    opacity: 0.5;
    cursor: default;
  }

  .reset-confirm {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-2);
  }

  .reset-prompt {
    color: var(--default-fg-muted);
    font-size: var(--text-sm);
  }

  /* The two-step confirm pair. Local footer buttons sized down to sit quietly
     under the nav; the danger step sets its own critical color below. This is a
     self-contained control, not the global .btn system. */
  .reset-action {
    min-height: var(--control-height-sm);
    padding: var(--space-1) var(--space-2);
    border: 1px solid var(--default-border-subdued);
    border-radius: var(--radius-sm);
    background: transparent;
    color: var(--default-fg-emphasis);
    font: inherit;
    font-size: var(--text-md);
    font-weight: 500;
    cursor: pointer;
  }

  .reset-action:hover:not(:disabled) {
    background: var(--default-bg-hover);
  }

  .reset-action:disabled {
    opacity: 0.6;
    cursor: default;
  }

  .reset-action.danger {
    border-color: var(--critical-border-neutral);
    color: var(--critical-fg-emphasis);
    font-weight: 600;
  }

  .reset-action.danger:hover:not(:disabled) {
    background: var(--critical-bg-neutral);
    color: var(--critical-fg-emphasis);
  }
</style>
