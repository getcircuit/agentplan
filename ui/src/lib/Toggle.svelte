<script lang="ts">
  // The on/off control. A compact pill-switch so a long list of rows reads as a
  // column of states at a glance. Clicking flips it; the click never bubbles to
  // the row that owns the accordion.
  //
  // In `presentational` mode it renders the same pill as a non-interactive,
  // aria-hidden span. Use it when an enclosing element is itself the switch (a
  // whole row that toggles): that element owns role/aria-checked/keyboard, and
  // this is only the visual indicator, so there is no second control to confuse
  // assistive tech.
  let {
    on,
    label,
    disabled = false,
    onToggle,
    presentational = false,
  }: {
    on: boolean
    label?: string
    disabled?: boolean
    onToggle?: () => void
    presentational?: boolean
  } = $props()
</script>

{#if presentational}
  <span class="switch" class:on aria-hidden="true">
    <span class="knob"></span>
  </span>
{:else}
  <button
    type="button"
    class="switch"
    class:on
    role="switch"
    aria-checked={on}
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

  .switch.on {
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

  .switch.on .knob {
    transform: translateX(0.75rem);
  }
</style>
