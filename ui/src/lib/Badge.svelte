<script lang="ts">
  // A quiet metadata tag: materialization (proxied/linked), transport
  // (local/remote), or provenance. `tone` only nudges color; the default is
  // deliberately low-contrast so badges never compete with the row name.
  import type { Snippet } from 'svelte'

  let {
    tone = 'neutral',
    children,
  }: { tone?: 'neutral' | 'accent' | 'danger'; children: Snippet } = $props()
</script>

<span class="badge" class:accent={tone === 'accent'} class:danger={tone === 'danger'}>
  {@render children()}
</span>

<style>
  .badge {
    display: inline-flex;
    align-items: center;
    padding: 0.05rem 0.4rem;
    border-radius: 4px;
    background: color-mix(in srgb, var(--text) 8%, transparent);
    color: var(--text-muted);
    font-size: 0.78em;
    font-weight: 500;
    letter-spacing: 0.01em;
    white-space: nowrap;
  }

  .badge.accent {
    background: var(--accent-soft);
    color: var(--accent-text);
  }

  .badge.danger {
    background: color-mix(in srgb, var(--danger) 16%, transparent);
    color: var(--danger);
  }
</style>
