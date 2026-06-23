<script lang="ts">
  // A tri-state master switch for a group (a namespace or a source root). It
  // reads `on` / `off` / `mixed`. The state is rule-first: once a group rule is
  // set the master shows that rule (`on`/`off`) and is never stuck, even when a
  // more-specific rule holds a member off; the caller annotates those divergent
  // members as exceptions. `mixed` only occurs when no group rule is set and the
  // children disagree. Clicking flips the group: when off or mixed it enables,
  // when on it disables. The click never bubbles to the group header that owns
  // it. A separate Reset affordance is rendered by the caller (only when the
  // group rule is user-set).
  import type { GroupRule } from '../store.svelte'

  let {
    state,
    label,
    onToggle,
  }: { state: GroupRule; label: string; onToggle: (next: 'enabled' | 'disabled') => void } =
    $props()

  const on = $derived(state === 'on')
  // Mixed and off both advance to enabled; on advances to disabled.
  const next = $derived<'enabled' | 'disabled'>(state === 'on' ? 'disabled' : 'enabled')
</script>

<button
  type="button"
  class="master"
  class:on
  class:mixed={state === 'mixed'}
  role="switch"
  aria-checked={state === 'mixed' ? 'mixed' : on}
  aria-label={label}
  onclick={(event) => {
    event.stopPropagation()
    onToggle(next)
  }}
>
  <span class="glyph" aria-hidden="true"></span>
</button>

<style>
  .master {
    flex-shrink: 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 1.1rem;
    height: 1.1rem;
    padding: 0;
    border: 1.5px solid var(--default-border-neutral);
    border-radius: 4px;
    background: var(--default-bg-canvas);
    cursor: pointer;
    transition:
      background 0.15s ease,
      border-color 0.15s ease;
  }

  .master:hover {
    border-color: var(--brand-bg-emphasis);
  }

  .master:focus-visible {
    outline: 2px solid var(--brand-bg-emphasis);
    outline-offset: 2px;
  }

  .master.on,
  .master.mixed {
    background: var(--brand-bg-emphasis);
    border-color: var(--brand-bg-emphasis);
  }

  .glyph {
    width: 0.6rem;
    height: 0.6rem;
  }

  /* A check for fully on, a dash for mixed. */
  .master.on .glyph {
    background: light-dark(#ffffff, #f5f5f7);
    clip-path: polygon(14% 47%, 0 61%, 40% 100%, 100% 22%, 86% 12%, 38% 73%);
  }

  .master.mixed .glyph {
    height: 1.5px;
    border-radius: 1px;
    background: light-dark(#ffffff, #f5f5f7);
  }
</style>
