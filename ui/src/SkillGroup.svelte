<script lang="ts">
  // One namespace group: a CollapseGroup whose header carries a tri-state master
  // over `<ns>:*`, a quiet exceptions note for members held by a more-specific
  // rule, and a Reset group when the user set the wildcard. The body is the
  // group's skill rows. Writing the wildcard is minimal: setGroupRule unsets a
  // redundant rule that merely restates the ambient cascade.
  import { store } from './store.svelte'
  import CollapseGroup from './lib/CollapseGroup.svelte'
  import MasterControl from './lib/MasterControl.svelte'
  import SkillRow from './SkillRow.svelte'
  import { skillKey, exceptionsNote } from './skills'
  import type { Skill } from './types'

  let { namespace, skills }: { namespace: string; skills: Skill[] } = $props()

  const nsKey = $derived(namespace + ':*')
  const userRule = $derived(store.isUserRule(nsKey))
  const exceptions = $derived(store.groupExceptions(nsKey, skills))
  const childOns = $derived(skills.map((skill) => store.skillOn(skill)))
</script>

<CollapseGroup
  title={namespace}
  count={skills.length}
  collapsed={store.isGroupCollapsed('ns:' + namespace)}
  onToggle={() => store.toggleGroup('ns:' + namespace)}
>
  {#snippet lead()}
    <MasterControl
      state={store.groupRule(nsKey, childOns)}
      label={`Toggle namespace ${namespace}`}
      onToggle={(display) => store.toggleGroupRule(nsKey, display)}
    />
  {/snippet}
  {#snippet trailing()}
    {#if exceptions > 0}
      <span class="exceptions" title="Members governed by a more specific rule, not by this group toggle">
        {exceptionsNote(exceptions)}
      </span>
    {/if}
    {#if userRule}
      <button
        type="button"
        class="link"
        title="Remove the namespace rule; skills fall back to their own rules"
        onclick={() => store.unsetSkill(nsKey)}
      >
        Reset group
      </button>
    {/if}
  {/snippet}

  <div class="skills">
    {#each skills as skill (skillKey(skill))}
      <SkillRow {skill} />
    {/each}
  </div>
</CollapseGroup>

<style>
  .skills {
    display: flex;
    flex-direction: column;
    gap: 0.1rem;
  }

  /* A quiet note that some group members are governed by a more specific rule, so
     the master toggle does not control them. Kept muted, never a loud badge. */
  .exceptions {
    color: var(--default-fg-subdued);
    font-size: 0.78em;
    white-space: nowrap;
  }
</style>
