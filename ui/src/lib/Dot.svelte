<script lang="ts">
  // A single health dot. Present only when a section has an issue; its color
  // reflects the worst severity. Navigational, never a message of its own.
  let { tone = 'error' }: { tone?: 'error' | 'warning' } = $props()
</script>

<span class="dot" class:warning={tone === 'warning'} aria-hidden="true"></span>

<style>
  .dot {
    flex-shrink: 0;
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--critical-bg-emphasis);
  }

  .dot.warning {
    background: var(--warning-bg-emphasis);
  }
</style>
