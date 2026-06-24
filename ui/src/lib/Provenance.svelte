<script lang="ts">
  // The provenance marker for one entity, expressed through the Badge family:
  // status is one family, not a separate marker set. An overridden row is a
  // `yours` badge (the accent pip); an inherited row is an `inherited` badge (the
  // lock), paired with the word `inherited` only where there is horizontal room
  // (label=true). In a tight aligned control slot the lock alone carries the
  // meaning through its title, so label stays false there.
  import Badge from './Badge.svelte'

  let {
    inherited = false,
    overridden = false,
    label = false,
    lockTitle = 'Inherited from base; suppress only',
    pipTitle = 'Edited by you',
  }: {
    inherited?: boolean
    overridden?: boolean
    label?: boolean
    lockTitle?: string
    pipTitle?: string
  } = $props()
</script>

{#if overridden}
  <Badge role="yours" title={pipTitle}>
    {#if label}yours{/if}
  </Badge>
{:else if inherited}
  <Badge role="inherited" title={lockTitle}>
    {#if label}inherited{/if}
  </Badge>
{/if}
