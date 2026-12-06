<script lang="ts">
  // One selectable skill row in a source root group's body: identity on the left
  // (the provenance marker, the name, and the rule chip Badge only when a
  // non-obvious rule governs it), the enable Switch on the fixed right rail. The
  // row IS the selectable item, so it is a single `role="button"` element;
  // clicking it selects the skill and opens its detail. The Switch is a real
  // button nested inside that stops propagation, so toggling enable never
  // selects the row. The detail owns the why, the action, and the reset.
  import Switch from './lib/Switch.svelte'
  import Badge from './lib/Badge.svelte'
  import Provenance from './lib/Provenance.svelte'
  import { store } from './store.svelte'
  import { skillKey, ruleChip } from './skills'
  import type { Skill } from './types'

  let {
    skill,
    on,
    inherited,
    overridden,
    selected,
    onSelect,
    onToggle,
  }: {
    skill: Skill
    on: boolean
    inherited: boolean
    overridden: boolean
    selected: boolean
    onSelect: () => void
    onToggle: () => void
  } = $props()

  const key = $derived(skillKey(skill))
  const chip = $derived(ruleChip(skill.reason ?? undefined, store.groupKeyOf(skill)))
</script>

<div
  class="skill-row"
  class:selected
  role="button"
  tabindex="0"
  aria-label={`Select skill ${skill.name ?? key}`}
  aria-current={selected ? 'true' : undefined}
  onclick={onSelect}
  onkeydown={(event) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      onSelect()
    }
  }}
>
  <span class="identity">
    <span class="provenance-slot">
      <Provenance {inherited} {overridden} label={false} pipTitle="You overrode this skill" />
    </span>
    <span class="skill-name">{skill.name ?? key}</span>
    {#if chip}
      <Badge role="quiet" title={`Rule: ${skill.reason?.pattern}`}>
        {chip}
      </Badge>
    {/if}
  </span>

  <Switch
    state={on ? 'on' : 'off'}
    label={`Toggle skill ${key}`}
    onToggle={onToggle}
  />
</div>

<style>
  /* Identity left, state right, the gap doing real work: the row reads left to
     right and the Switch lands on a fixed right rail so a column of rows reads as
     one aligned stack (the Balance principle). */
  .skill-row {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    width: 100%;
    padding: var(--space-2) var(--space-2);
    border: none;
    background: transparent;
    color: inherit;
    font: inherit;
    text-align: left;
    cursor: pointer;
  }

  .skill-row:hover {
    background: var(--default-bg-hover);
  }

  /* The selected row is the one whose detail is open: a flat, quiet brand wash
     spanning the full row width, no rail and no radius, so selection and hover
     read as clean full-width bands. */
  .skill-row.selected {
    background: var(--brand-bg-subtle);
  }

  .skill-row:focus-visible {
    outline: 2px solid var(--brand-bg-emphasis);
    outline-offset: -2px;
  }

  .identity {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    flex: 1;
    min-width: 0;
  }

  /* A fixed leading gutter (matching the source rows' provenance column) so every
     skill name lands on the same rail whether the row carries a lock, a pip, or
     nothing, and so names align with the source paths above. */
  .provenance-slot {
    flex: none;
    display: inline-flex;
    justify-content: center;
    width: 0.85rem;
  }

  .skill-name {
    font-weight: 500;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
</style>
