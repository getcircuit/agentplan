<script lang="ts">
  // The on/off control. A compact pill-switch so a long list of rows reads as a
  // column of states at a glance. Clicking flips it; the click never bubbles to
  // the row that owns the accordion.
  let {
    on,
    label,
    disabled = false,
    onToggle,
  }: {
    on: boolean
    label: string
    disabled?: boolean
    onToggle: () => void
  } = $props()
</script>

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
    onToggle()
  }}
>
  <span class="knob"></span>
</button>

<style>
  .switch {
    flex-shrink: 0;
    width: 1.85rem;
    height: 1.1rem;
    padding: 2px;
    border: none;
    border-radius: 999px;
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
