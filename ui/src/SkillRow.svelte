<script lang="ts">
  // One skill row: a strip (name, a plain-language chip only when a non-obvious
  // rule governs it, the provenance marker, and the enabled toggle) over an
  // expanded detail (description, the Status / Why / On-disk facts, the
  // enable/disable action, and a reset-to-default when the user overrode it).
  import { store, anchorFor } from './store.svelte'
  import Accordion from './lib/Accordion.svelte'
  import Toggle from './lib/Toggle.svelte'
  import Badge from './lib/Badge.svelte'
  import Lock from './lib/Lock.svelte'
  import EditedPip from './lib/EditedPip.svelte'
  import { scrollToOnPending } from './lib/attachments'
  import { skillKey, ruleChip, whyText } from './skills'
  import type { Skill } from './types'

  let { skill }: { skill: Skill } = $props()

  const key = $derived(skillKey(skill))
  const anchor = $derived(anchorFor('skills', key))
  const on = $derived(store.skillOn(skill))
  const inherited = $derived(skill.provenance === 'inherited')
  const overridden = $derived(store.isSkillOverridden(skill))
  const resetKey = $derived(store.skillResetKey(skill))
  const chip = $derived(ruleChip(skill.reason ?? undefined))
</script>

<Accordion
  id={anchor}
  attach={scrollToOnPending(store.pendingScrollAnchor === anchor, () => store.clearPendingScroll())}
  open={store.isRowExpanded(key)}
  onToggle={() => store.toggleRow(key)}
>
  {#snippet header()}
    <span class="skill-name">{skill.name ?? key}</span>
    {#if chip}
      <Badge role="quiet" title={`Rule: ${skill.reason?.pattern}`}>
        {chip}
      </Badge>
    {/if}
  {/snippet}

  {#snippet trailing()}
    <span class="provenance-slot">
      {#if overridden}
        <EditedPip title="You overrode this skill" />
      {:else if inherited}
        <Lock />
      {/if}
    </span>
    <Toggle
      {on}
      label={`Toggle skill ${key}`}
      onToggle={() => store.setSkill(key, on ? 'disabled' : 'enabled')}
    />
  {/snippet}

  <div class="detail">
    <p class="desc">{skill.description ?? 'No description provided.'}</p>

    <dl class="facts">
      <dt>Status</dt>
      <dd>
        {on ? 'Enabled' : 'Disabled'}
      </dd>

      <dt>Why</dt>
      <dd>
        {whyText(skill.reason ?? undefined, on, skill.provenance)}
        {#if skill.reason}
          <code class="rule-key" title="The winning preference key">{skill.reason.pattern}</code>
        {/if}
      </dd>

      <dt>On disk</dt>
      <dd>
        {skill.materialization
          ? `Materialized (${skill.materialization}).`
          : on
            ? 'Enabled but not yet materialized. Run make generate to apply.'
            : 'Not materialized.'}
      </dd>
    </dl>

    <div class="action">
      <button
        type="button"
        class="secondary"
        onclick={() => store.setSkill(key, on ? 'disabled' : 'enabled')}
      >
        {#if on}
          {inherited && !overridden ? 'Override and disable' : 'Disable this skill'}
        {:else}
          {inherited && !overridden ? 'Override and enable' : 'Enable this skill'}
        {/if}
      </button>
      {#if resetKey}
        <button
          type="button"
          class="link"
          title="Remove your rule; falls back to the namespace, source, or base default"
          onclick={() => store.unsetSkill(resetKey)}
        >
          Reset to default
        </button>
      {/if}
    </div>
  </div>
</Accordion>

<style>
  .skill-name {
    font-weight: 500;
  }

  /* The raw winning key, kept in the expanded detail for the curious. Quiet and
     monospace so it reads as a reference, not the primary explanation. */
  .rule-key {
    margin-left: var(--space-2);
    font-size: var(--text-sm);
    color: var(--default-fg-subdued);
  }

  /* The trailing edge is a fixed pipeline: a reserved provenance column (lock or
     pip, transparent when neither) then the toggle, so the toggle lands at the
     same x on every row. */
  .provenance-slot {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 0.85rem;
    flex-shrink: 0;
  }

  .detail {
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
  }

  .desc {
    margin: 0;
    color: var(--default-fg-emphasis);
    line-height: 1.5;
  }

  .facts {
    display: grid;
    grid-template-columns: auto 1fr;
    gap: var(--space-1) var(--space-3);
    margin: 0;
  }

  .facts dt {
    color: var(--default-fg-subdued);
    text-transform: uppercase;
    letter-spacing: 0.05em;
    font-size: var(--text-xs);
    padding-top: var(--space-0);
  }

  .facts dd {
    margin: 0;
  }

  .action {
    display: flex;
    gap: var(--space-3);
    align-items: center;
  }
</style>
