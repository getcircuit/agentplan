<script lang="ts">
  // A tri-state master switch for a group (a namespace or a source root). It
  // reads `on` / `off` / `mixed`. The state is rule-first: once a group rule is
  // set the master shows that rule (`on`/`off`) and is never stuck, even when a
  // more-specific rule holds a member off; the caller annotates those divergent
  // members as exceptions. `mixed` only occurs when no group rule is set and the
  // children disagree. Clicking reports the current display state to the caller,
  // which owns the flip policy (it knows the ambient default, so it can resolve
  // `mixed` to a real change rather than a no-op). The click never bubbles to the
  // group header that owns it. A separate Reset affordance is rendered by the
  // caller (only when the group rule is user-set).
  import type { GroupRule } from '../store.svelte'

  let {
    state,
    label,
    onToggle,
  }: { state: GroupRule; label: string; onToggle: (display: GroupRule) => void } = $props()

  const on = $derived(state === 'on')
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
    onToggle(state)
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
    /* ponytail: 1.5px is an intentional sub-token hairline for this small
       checkbox-like glyph, treated like the 0.5px row dividers; a 1px border
       reads too thin at this size and a token would overweight it. */
    border: 1.5px solid var(--default-border-neutral);
    border-radius: var(--radius-xs);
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
    /* ponytail: 1.5px/1px are intentional sub-token hairlines for the mixed dash,
       like the 0.5px dividers; the dash is a 0.6rem-wide indicator glyph, so its
       thickness is hairline-class and stays off the spacing scale on purpose. */
    height: 1.5px;
    border-radius: 1px;
    background: light-dark(#ffffff, #f5f5f7);
  }
</style>
