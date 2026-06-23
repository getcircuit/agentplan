<script lang="ts">
  // A row whose body expands inline beneath it when clicked. The header is a
  // button so the whole strip is one keyboard target; `trailing` holds controls
  // (a toggle, a lock) that must not trigger the expand, so callers stop
  // propagation on those. The body renders only while open. `attach` lets a
  // caller hang an attachment on the root (used to scroll-and-flash the row an
  // issue points at).
  import type { Snippet } from 'svelte'
  import type { Attachment } from 'svelte/attachments'

  let {
    open,
    onToggle,
    id,
    attach,
    header,
    trailing,
    children,
  }: {
    open: boolean
    onToggle: () => void
    id?: string
    attach?: Attachment<HTMLElement>
    header: Snippet
    trailing?: Snippet
    children: Snippet
  } = $props()
</script>

<div class="accordion" class:open {id} {@attach (node) => attach?.(node)}>
  <div class="strip">
    <button
      type="button"
      class="header"
      aria-expanded={open}
      onclick={onToggle}
    >
      <span class="chevron" class:open aria-hidden="true">›</span>
      <span class="header-body">{@render header()}</span>
    </button>
    {#if trailing}
      <div class="trailing">{@render trailing()}</div>
    {/if}
  </div>

  {#if open}
    <div class="body">{@render children()}</div>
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
    gap: 0.5rem;
    padding-right: 0.6rem;
  }

  .strip:hover {
    background: var(--default-bg-hover);
    border-radius: var(--radius-md);
  }

  .header {
    display: flex;
    align-items: center;
    gap: 0.4rem;
    flex: 1;
    min-width: 0;
    padding: 0.55rem 0.5rem;
    border: none;
    background: transparent;
    color: inherit;
    font: inherit;
    text-align: left;
    cursor: pointer;
  }

  .header:focus-visible {
    outline: 2px solid var(--brand-bg-emphasis);
    outline-offset: -2px;
    border-radius: var(--radius-md);
  }

  .chevron {
    flex-shrink: 0;
    color: var(--default-fg-subdued);
    font-size: 1.05em;
    transition: transform 0.15s ease;
  }

  .chevron.open {
    transform: rotate(90deg);
  }

  .header-body {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    flex: 1;
    min-width: 0;
  }

  .trailing {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    flex-shrink: 0;
  }

  .body {
    padding: 0.2rem 0.7rem 0.8rem 1.5rem;
  }
</style>
