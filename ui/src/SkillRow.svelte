<script lang="ts">
  // One skill row: a strip (name, a plain-language chip only when a non-obvious
  // rule governs it, the provenance marker, and the enabled toggle) over an
  // expanded detail (description, the Status / Why / On-disk facts, the
  // enable/disable action, and a reset-to-default when the user overrode it).
  import { store, anchorFor } from './store.svelte'
  import Accordion from './lib/Accordion.svelte'
  import Switch from './lib/Switch.svelte'
  import Badge from './lib/Badge.svelte'
  import Provenance from './lib/Provenance.svelte'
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
  reserveLead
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
      <Provenance
        {inherited}
        {overridden}
        label={false}
        pipTitle="You overrode this skill"
      />
    </span>
    <Switch
      state={on ? 'on' : 'off'}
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
        class="btn normal"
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
          class="btn quiet"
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

  .action {
    display: flex;
    gap: var(--space-3);
    align-items: center;
  }
</style>
