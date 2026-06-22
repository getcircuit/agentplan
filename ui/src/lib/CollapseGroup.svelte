<script lang="ts">
  // A collapsible group header with a count, used for namespace buckets and the
  // top config blocks (Sources, Skillsets). The body collapses, not the header,
  // so the structure stays legible when everything is folded.
  import type { Snippet } from 'svelte'

  let {
    title,
    count,
    collapsed,
    onToggle,
    children,
  }: {
    title: string
    count?: number
    collapsed: boolean
    onToggle: () => void
    children: Snippet
  } = $props()
</script>

<section class="group">
  <button type="button" class="head" aria-expanded={!collapsed} onclick={onToggle}>
    <span class="chevron" class:open={!collapsed} aria-hidden="true">›</span>
    <span class="title">{title}</span>
    {#if count !== undefined}
      <span class="count">{count}</span>
    {/if}
  </button>
  {#if !collapsed}
    <div class="body">{@render children()}</div>
  {/if}
</section>

<style>
  .group {
    margin-bottom: 0.2rem;
  }

  .head {
    display: flex;
    align-items: center;
    gap: 0.4rem;
    width: 100%;
    padding: 0.35rem 0.4rem;
    border: none;
    background: transparent;
    color: var(--text-muted);
    font: inherit;
    font-weight: 600;
    text-align: left;
    cursor: pointer;
  }

  .head:hover {
    color: var(--text);
  }

  .head:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
    border-radius: 6px;
  }

  .chevron {
    color: var(--text-faint);
    font-size: 1.05em;
    transition: transform 0.15s ease;
  }

  .chevron.open {
    transform: rotate(90deg);
  }

  .title {
    text-transform: uppercase;
    font-size: 0.78em;
    letter-spacing: 0.06em;
  }

  .count {
    color: var(--text-faint);
    font-variant-numeric: tabular-nums;
    font-weight: 500;
  }

  .body {
    padding-left: 0.3rem;
  }
</style>
