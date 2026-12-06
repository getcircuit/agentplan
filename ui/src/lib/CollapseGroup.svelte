<script lang="ts">
  // A collapsible group header with a count, used for source root groups and the
  // top config blocks (Sources, Skillsets). The body collapses, not the header,
  // so the structure stays legible when everything is folded.
  //
  // `lead` renders before the title (a group master control) and `trailing`
  // renders at the far right (a reset affordance); both sit outside the toggle
  // button so they take their own clicks. The count is right-aligned and tabular.
  import type { Snippet } from 'svelte'

  let {
    title,
    count,
    collapsed,
    onToggle,
    lead,
    trailing,
    children,
  }: {
    title: string
    count?: number
    collapsed: boolean
    onToggle: () => void
    lead?: Snippet
    trailing?: Snippet
    children: Snippet
  } = $props()
</script>

<section class="group">
  <div class="head-row">
    {#if lead}
      <span class="lead">{@render lead()}</span>
    {/if}
    <button type="button" class="head" aria-expanded={!collapsed} onclick={onToggle}>
      <span class="chevron" class:open={!collapsed} aria-hidden="true">›</span>
      <span class="title">{title}</span>
      {#if count !== undefined}
        <span class="count">({count})</span>
      {/if}
    </button>
    {#if trailing}
      <span class="trailing">{@render trailing()}</span>
    {/if}
  </div>
  {#if !collapsed}
    <div class="body">{@render children()}</div>
  {/if}
</section>

<style>
  .group {
    margin-bottom: var(--space-4);
  }

  .head-row {
    display: flex;
    align-items: center;
    gap: var(--space-2);
  }

  .lead {
    display: inline-flex;
    align-items: center;
    flex-shrink: 0;
  }

  .head {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    flex: 1;
    min-width: 0;
    padding: var(--space-1) var(--space-2);
    border: none;
    background: transparent;
    color: var(--default-fg-muted);
    font: inherit;
    font-weight: 600;
    text-align: left;
    cursor: pointer;
  }

  .head:hover {
    color: var(--default-fg-emphasis);
  }

  .head:focus-visible {
    outline: 2px solid var(--brand-bg-emphasis);
    outline-offset: -2px;
    border-radius: var(--radius-sm);
  }

  .chevron {
    color: var(--default-fg-subdued);
    font-size: var(--text-lg);
    transition: transform 0.15s ease;
  }

  .chevron.open {
    transform: rotate(90deg);
  }

  .title {
    text-transform: uppercase;
    font-size: var(--text-sm);
    letter-spacing: 0.06em;
  }

  /* The count reads as "(n)" right after the label, not pinned to the far right:
     it is part of the heading, so it sits with it. Quiet and tabular. */
  .count {
    color: var(--default-fg-subdued);
    font-variant-numeric: tabular-nums;
    font-weight: 500;
    font-size: var(--text-md);
  }

  .trailing {
    display: inline-flex;
    align-items: center;
    flex-shrink: 0;
  }

  .body {
    padding-top: var(--space-2);
    padding-left: var(--space-1);
  }
</style>
