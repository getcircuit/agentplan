<script lang="ts">
  // A small button that copies a string to the clipboard and flashes "Copied"
  // for a moment. This is a local dashboard, so clipboard is the whole job;
  // there is no shell-open. The confirmation reverts on a timer set inside the
  // click handler, so no effect is needed.
  let { value, label }: { value: string; label: string } = $props()

  let copied = $state(false)

  async function copy() {
    try {
      await navigator.clipboard.writeText(value)
      copied = true
      setTimeout(() => (copied = false), 1200)
    } catch {
      // Clipboard can be blocked (no permission, insecure context). Leave the
      // label unchanged rather than claiming a copy that did not happen.
    }
  }
</script>

<button
  type="button"
  class="copy"
  class:copied
  aria-label={label}
  title={label}
  onclick={(event) => {
    event.stopPropagation()
    copy()
  }}
>
  {copied ? 'Copied' : 'Copy'}
</button>

<style>
  /* The base copy affordance is global; this is the component-only confirmation
     state after a successful copy. It must hold its tint even on hover, where the
     shared copy hover would otherwise win on specificity. */
  .copy.copied,
  .copy.copied:hover {
    color: var(--success-bg-emphasis);
    border-color: color-mix(in srgb, var(--success-bg-emphasis) 45%, transparent);
  }
</style>
