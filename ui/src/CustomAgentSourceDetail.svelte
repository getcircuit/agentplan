<script lang="ts">
  // The detail panel for one selected custom-agent source root: a DetailHeader
  // (the root path as the title, the exposure tag as the eyebrow, provenance) over
  // a body that lists the directories the root resolves to on disk, or the
  // matches-nothing / not-found verdict when it resolves to nothing. Read-only: an
  // inherited root is locked and a user root is still edited in the config file,
  // not here, so there is no Remove in v1.
  import DetailHeader from './lib/DetailHeader.svelte'
  import Provenance from './lib/Provenance.svelte'
  import type { Source } from './types'

  let { source }: { source: Source } = $props()

  const exposure = $derived(source.exposure ?? 'global')
  const inherited = $derived(source.provenance === 'inherited')
  const matched = $derived(source.matched ?? [])
  const isGlob = $derived(source.isGlob ?? false)
</script>

<DetailHeader title={source.path}>
  {#snippet eyebrow()}
    <span class="tag" class:scoped={exposure === 'scoped'}>{exposure}</span>
  {/snippet}

  {#snippet provenance()}
    <Provenance
      {inherited}
      label={true}
      lockTitle="Declared by the base config; remove it there"
    />
  {/snippet}
</DetailHeader>

<div class="body">
  {#if matched.length > 0}
    <p class="lead">
      Resolves to {matched.length} director{matched.length === 1 ? 'y' : 'ies'}.
    </p>
    <ol class="dirs">
      {#each matched as dir (dir)}
        <li class="dir">{dir}</li>
      {/each}
    </ol>
  {:else if isGlob}
    <p class="verdict">This glob matches no directory on disk yet.</p>
  {:else}
    <p class="verdict bad">This root was not found on disk.</p>
  {/if}
</div>

<style>
  .tag {
    font-size: var(--text-xs);
    padding: var(--space-0) var(--space-2);
    border-radius: var(--radius-xs);
    white-space: nowrap;
    background: color-mix(in srgb, var(--brand-bg-emphasis) 12%, transparent);
    color: var(--brand-fg-emphasis);
  }

  .tag.scoped {
    background: var(--default-bg-subtle);
    color: var(--default-fg-subdued);
  }

  .body {
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
    margin-top: var(--space-3);
  }

  .lead {
    margin: 0;
    color: var(--default-fg-muted);
    font-size: var(--text-md);
  }

  .verdict {
    margin: 0;
    color: var(--default-fg-muted);
    font-size: var(--text-md);
  }

  .verdict.bad {
    color: var(--critical-fg-emphasis);
  }

  .dirs {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: var(--space-0);
  }

  .dir {
    font-family: var(--mono);
    font-size: var(--text-sm);
    color: var(--default-fg-muted);
  }
</style>
