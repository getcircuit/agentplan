<script lang="ts">
  // The provenance marker for one entity. An overridden row shows the accent pip;
  // an inherited row shows the lock, paired with the word `inherited` only where
  // there is horizontal room (label=true). In a tight aligned control slot the
  // lock alone carries the meaning through its title, so label stays false there.
  import Lock from './Lock.svelte'
  import EditedPip from './EditedPip.svelte'

  let {
    inherited = false,
    overridden = false,
    label = false,
    lockTitle,
    pipTitle,
  }: {
    inherited?: boolean
    overridden?: boolean
    label?: boolean
    lockTitle?: string
    pipTitle?: string
  } = $props()
</script>

{#if overridden}
  <EditedPip title={pipTitle} />
{:else if inherited}
  {#if label}
    <span class="labeled">
      <Lock title={lockTitle} />inherited
    </span>
  {:else}
    <Lock title={lockTitle} />
  {/if}
{/if}

<style>
  .labeled {
    display: inline-flex;
    align-items: center;
    gap: var(--space-1);
    color: var(--default-fg-subdued);
    font-size: var(--text-sm);
  }
</style>
