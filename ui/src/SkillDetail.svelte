<script lang="ts">
  // The detail panel for one selected skill: a DetailHeader (name, the rule chip
  // as the eyebrow, provenance, the enable/disable action plus an optional reset,
  // and the enable Switch as the status line) over the body. The body is the
  // read-only Status / Why / On disk facts the old inline row showed, including
  // the plain-language `whyText` plus the winning `reason.pattern` code. The
  // detail attaches the scroll-to/flash so navigating to an issue's skill reveals
  // it (selection drives the detail, so revealing the detail reveals the skill).
  import { store, anchorFor } from './store.svelte'
  import DetailHeader from './lib/DetailHeader.svelte'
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
  const chip = $derived(ruleChip(skill.reason ?? undefined, store.groupKeyOf(skill)))
</script>

<div
  id={anchor}
  {@attach scrollToOnPending(store.pendingScrollAnchor === anchor, () => store.clearPendingScroll())}
>
  <DetailHeader title={skill.name ?? key}>
    {#snippet eyebrow()}
      {#if chip}
        <Badge role="quiet" title={`Rule: ${skill.reason?.pattern}`}>
          {chip}
        </Badge>
      {/if}
    {/snippet}

    {#snippet provenance()}
      <Provenance {inherited} {overridden} label={true} pipTitle="You overrode this skill" />
    {/snippet}

    {#snippet actions()}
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
          title="Remove your rule; falls back to a name, skillset, source, or base default"
          onclick={() => store.unsetSkill(resetKey)}
        >
          Reset to default
        </button>
      {/if}
    {/snippet}

    {#snippet status()}
      <Switch
        state={on ? 'on' : 'off'}
        label={`Toggle skill ${key}`}
        onToggle={() => store.setSkill(key, on ? 'disabled' : 'enabled')}
      />
      <span>{on ? 'Enabled' : 'Disabled'}</span>
    {/snippet}
  </DetailHeader>

  <div class="body">
    <p class="desc">{skill.description ?? 'No description provided.'}</p>

    <dl class="facts">
      <dt>Status</dt>
      <dd>
        {on ? 'Enabled' : 'Disabled'}
      </dd>

      <dt>Why</dt>
      <dd>
        {whyText(skill.reason ?? undefined, on, skill.provenance ?? 'user')}
        {#if skill.reason}
          <code class="rule-key" title="The winning preference key">{skill.reason.pattern}</code>
        {/if}
      </dd>

      <dt>On disk</dt>
      <dd>
        {skill.materialization
          ? `Materialized (${skill.materialization}).`
          : on
            ? 'Enabled but not yet materialized. Run agentplan generate to apply.'
            : 'Not materialized.'}
      </dd>
    </dl>
  </div>
</div>

<style>
  .body {
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
    margin-top: var(--space-3);
  }

  .desc {
    margin: 0;
    color: var(--default-fg-emphasis);
    line-height: 1.5;
  }

  /* The grid + dt/dd term styling is shared in app.css (.facts). The detail runs a
     denser type size to match the MCP detail. */
  .facts {
    font-size: var(--text-md);
  }

  .facts dd {
    min-width: 0;
    overflow-wrap: anywhere;
  }

  /* The raw winning key, kept beside the plain-language reason for the curious.
     Quiet and monospace so it reads as a reference, not the primary explanation. */
  .rule-key {
    margin-left: var(--space-2);
    font-size: var(--text-sm);
    color: var(--default-fg-subdued);
  }
</style>
