<script lang="ts">
  // The one state control: on, off, or mixed. A row toggle and a group master are
  // the same control; the master is just the Switch in its mixed state. Clicking
  // flips it; the click never bubbles to the row or group header that owns the
  // accordion. The caller owns the flip policy (it knows the ambient default, so
  // it can resolve `mixed` to a real change rather than a no-op).
  //
  // In `presentational` mode it renders the same pill as a non-interactive,
  // aria-hidden span. Use it when an enclosing element is itself the switch (a
  // whole row that toggles): that element owns role/aria-checked/keyboard, and
  // this is only the visual indicator, so there is no second control to confuse
  // assistive tech.
  type SwitchState = 'on' | 'off' | 'mixed'

  let {
    state,
    label,
    disabled = false,
    onToggle,
    presentational = false,
  }: {
    state: SwitchState
    label?: string
    disabled?: boolean
    onToggle?: () => void
    presentational?: boolean
  } = $props()

  const on = $derived(state === 'on')
  const mixed = $derived(state === 'mixed')
</script>

{#if presentational}
  <span class="switch" class:on class:mixed aria-hidden="true">
    <span class="knob"></span>
  </span>
{:else}
  <button
    type="button"
    class="switch"
    class:on
    class:mixed
    role="switch"
    aria-checked={mixed ? 'mixed' : on}
    aria-label={label}
    {disabled}
    onclick={(event) => {
      event.stopPropagation()
      onToggle?.()
    }}
  >
    <span class="knob"></span>
  </button>
{/if}

<style>
  .switch {
    flex-shrink: 0;
    width: 1.85rem;
    height: 1.1rem;
    padding: 2px;
    border: none;
    border-radius: var(--radius-pill);
    background: var(--default-border-neutral);
    cursor: pointer;
    transition: background 0.16s ease;
  }

  /* On and mixed both fill the track (brand) so "some on" reads as engaged, not
     off; off stays neutral. The knob position distinguishes them: left, centered,
     right. */
  .switch.on,
  .switch.mixed {
    background: var(--brand-bg-emphasis);
  }

  .switch:disabled {
    opacity: 0.45;
    cursor: default;
  }

  .switch:focus-visible {
    outline: 2px solid var(--brand-bg-emphasis);
    outline-offset: 2px;
  }

  .knob {
    display: block;
    width: 0.8rem;
    height: 0.8rem;
    border-radius: 50%;
    background: light-dark(#ffffff, #f5f5f7);
    box-shadow: 0 1px 2px rgb(0 0 0 / 0.25);
    transform: translateX(0);
    transition: transform 0.16s ease;
  }

  /* off: knob left (translateX 0). on: knob right. mixed: knob centered, so the
     three states read distinctly at a glance. */
  .switch.mixed .knob {
    transform: translateX(0.375rem);
  }

  .switch.on .knob {
    transform: translateX(0.75rem);
  }
</style>
