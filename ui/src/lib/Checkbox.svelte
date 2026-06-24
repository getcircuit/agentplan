<script lang="ts">
  // The tri-state master control. A binary Switch is the wrong shape for a group
  // master, which can be partially on; a checkbox is the honest one: a filled box
  // with a check when every member is on, a dash when some are on, an empty
  // outline when all are off. Clicking flips it; the click never bubbles to the
  // group header that owns the accordion. The caller owns the flip policy (it
  // knows the ambient default, so it resolves the indeterminate state to a real
  // change rather than a no-op).
  type CheckState = 'on' | 'off' | 'mixed'

  let {
    state,
    label,
    disabled = false,
    onToggle,
  }: {
    state: CheckState
    label?: string
    disabled?: boolean
    onToggle?: () => void
  } = $props()

  const checked = $derived(state === 'on')
  const mixed = $derived(state === 'mixed')
</script>

<button
  type="button"
  class="checkbox"
  class:checked
  class:mixed
  role="checkbox"
  aria-checked={mixed ? 'mixed' : checked}
  aria-label={label}
  {disabled}
  onclick={(event) => {
    event.stopPropagation()
    onToggle?.()
  }}
>
  {#if mixed}
    <svg viewBox="0 0 16 16" aria-hidden="true"><line x1="4" y1="8" x2="12" y2="8" /></svg>
  {:else if checked}
    <svg viewBox="0 0 16 16" aria-hidden="true"><polyline points="3.5,8.5 6.5,11.5 12.5,5" /></svg>
  {/if}
</button>

<style>
  .checkbox {
    flex-shrink: 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 1.15rem;
    height: 1.15rem;
    padding: 0;
    border: 1.5px solid var(--default-border-emphasis);
    border-radius: var(--radius-xs);
    background: transparent;
    color: light-dark(#ffffff, #f5f5f7);
    cursor: pointer;
    transition:
      background 0.16s ease,
      border-color 0.16s ease;
  }

  /* Checked and indeterminate both fill brand so "all on" and "some on" both read
     as engaged; the glyph (check vs dash) tells them apart. Off is an empty
     outline. */
  .checkbox.checked,
  .checkbox.mixed {
    background: var(--brand-bg-emphasis);
    border-color: var(--brand-bg-emphasis);
  }

  .checkbox:disabled {
    opacity: 0.45;
    cursor: default;
  }

  .checkbox:focus-visible {
    outline: 2px solid var(--brand-bg-emphasis);
    outline-offset: 2px;
  }

  svg {
    width: 0.8rem;
    height: 0.8rem;
    fill: none;
    stroke: currentColor;
    stroke-width: 2;
    stroke-linecap: round;
    stroke-linejoin: round;
  }
</style>
