<script lang="ts">
  // The shared pane-header pattern: an optional title, a one-line description on
  // a single type scale, and an optional top-right primary action. Every working
  // column opens with this so the four panes read as one app, not four.
  import type { Snippet } from 'svelte'

  let {
    title,
    description,
    action,
  }: { title?: string; description: string; action?: Snippet } = $props()
</script>

<div class="pane-header">
  <div class="text">
    {#if title}
      <h2>{title}</h2>
    {/if}
    <p class="description">{description}</p>
  </div>
  {#if action}
    <div class="action">{@render action()}</div>
  {/if}
</div>

<style>
  .pane-header {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: var(--space-4);
    margin-bottom: var(--space-4);
  }

  .text {
    min-width: 0;
  }

  h2 {
    margin: 0 0 var(--space-1);
    font-size: var(--text-title);
    font-weight: 600;
  }

  .description {
    margin: 0;
    color: var(--default-fg-muted);
    font-size: var(--text-md);
    line-height: 1.5;
  }

  .action {
    flex-shrink: 0;
  }
</style>
