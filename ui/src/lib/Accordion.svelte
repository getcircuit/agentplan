<script lang="ts">
  // A row whose body expands inline beneath it when clicked. The header is a
  // button so the whole strip is one keyboard target; `trailing` holds controls
  // (a toggle, a lock) that must not trigger the expand, so callers stop
  // propagation on those. `lead` is a fixed leading slot (a master control)
  // rendered OUTSIDE the header button so it takes its own clicks, mirroring
  // CollapseGroup. The body renders only while open. `attach` lets a caller hang
  // an attachment on the root (used to scroll-and-flash the row an issue points
  // at).
  //
  // The lead gutter is reserved only when a `lead` snippet is passed OR
  // `reserveLead` is set; otherwise it collapses so the row owns no dead space.
  // `reserveLead` lets a row that nests under a parent's master control align to
  // it without owning a control of its own (skill rows under a group master).
  //
  // When `expandable` is false the row has nothing to drill into: no chevron, no
  // body, and the header is a plain element (not a button) so it never looks
  // clickable. `open`/`onToggle` are ignored in that mode.
  import type { Snippet } from 'svelte'
  import type { Attachment } from 'svelte/attachments'

  let {
    open,
    onToggle,
    id,
    attach,
    expandable = true,
    toggleLabel,
    lead,
    reserveLead = false,
    header,
    trailing,
    children,
  }: {
    open: boolean
    onToggle: () => void
    id?: string
    attach?: Attachment<HTMLElement>
    expandable?: boolean
    toggleLabel?: string
    lead?: Snippet
    reserveLead?: boolean
    header: Snippet
    trailing?: Snippet
    children?: Snippet
  } = $props()

  const showLead = $derived(!!lead || reserveLead)
</script>

<div class="accordion" class:open={expandable && open} {id} {@attach (node) => attach?.(node)}>
  <div class="strip">
    {#if showLead}
      <span class="lead">{@render lead?.()}</span>
    {/if}
    {#if expandable}
      <button
        type="button"
        class="header"
        aria-expanded={open}
        aria-label={toggleLabel}
        onclick={onToggle}
      >
        <span class="chevron" class:open aria-hidden="true">›</span>
        <span class="header-body">{@render header()}</span>
      </button>
    {:else}
      <div class="header static">
        <span class="chevron" aria-hidden="true"></span>
        <span class="header-body">{@render header()}</span>
      </div>
    {/if}
    {#if trailing}
      <div class="trailing">{@render trailing()}</div>
    {/if}
  </div>

  {#if expandable && open}
    <div class="body">{@render children?.()}</div>
  {/if}
</div>

<style>
  .accordion {
    border-radius: var(--radius-md);
  }

  .accordion.open {
    background: var(--default-bg-subtle);
  }

  .strip {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    padding-right: var(--space-2);
  }

  .strip:hover {
    background: var(--default-bg-hover);
    border-radius: var(--radius-md);
  }

  /* A fixed leading slot (a master control) outside the header button, so it
     takes its own clicks while the chevron and name stay aligned to its right. */
  .lead {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    width: 1.1rem;
    margin-left: var(--space-2);
  }

  .header {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    flex: 1;
    min-width: 0;
    padding: var(--space-2) var(--space-2);
    border: none;
    background: transparent;
    color: inherit;
    font: inherit;
    text-align: left;
    cursor: pointer;
  }

  /* A non-expandable row has nothing to toggle, so its header is a plain element
     that never reads as clickable. */
  .header.static {
    cursor: default;
  }

  .header:focus-visible {
    outline: 2px solid var(--brand-bg-emphasis);
    outline-offset: -2px;
    border-radius: var(--radius-md);
  }

  .chevron {
    flex-shrink: 0;
    width: 1rem;
    text-align: center;
    color: var(--default-fg-subdued);
    font-size: var(--text-lg);
    transition: transform 0.15s ease;
  }

  .chevron.open {
    transform: rotate(90deg);
  }

  .header-body {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    flex: 1;
    min-width: 0;
  }

  .trailing {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    flex-shrink: 0;
  }

  .body {
    padding: var(--space-1) var(--space-3) var(--space-3) var(--space-6);
  }
</style>
