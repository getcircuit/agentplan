<script lang="ts">
  // A filled accent pip marking a row the user has overridden, distinct from the
  // inherited lock. It is a provenance marker at the list level: "you edited
  // this". Title carries the hover explanation.
  let { title = 'Edited by you' }: { title?: string } = $props()
</script>

<span class="pip" {title} aria-label={title}></span>

<style>
  .pip {
    flex-shrink: 0;
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--brand-bg-emphasis);
  }
</style>
