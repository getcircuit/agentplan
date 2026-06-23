<script lang="ts">
  // A small lock glyph marking an inherited (base) declaration: it can be
  // suppressed but not removed. Title carries the explanation for hover.
  let { title = 'Inherited from base; suppress only' }: { title?: string } = $props()
</script>

<svg
  class="lock"
  viewBox="0 0 16 16"
  width="11"
  height="11"
  aria-hidden="true"
  focusable="false"
  role="img"
  aria-label={title}
>
  <title>{title}</title>
  <path
    fill="currentColor"
    d="M8 1a3.2 3.2 0 0 0-3.2 3.2V6h-.3A1.5 1.5 0 0 0 3 7.5v5A1.5 1.5 0 0 0 4.5 14h7a1.5 1.5 0 0 0 1.5-1.5v-5A1.5 1.5 0 0 0 11.5 6h-.3V4.2A3.2 3.2 0 0 0 8 1Zm1.9 5H6.1V4.2a1.9 1.9 0 0 1 3.8 0V6Z"
  />
</svg>

<style>
  .lock {
    flex-shrink: 0;
    /* Provenance is too important to be near-invisible: muted, not faint. */
    color: var(--default-fg-muted);
  }
</style>
