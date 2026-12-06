<script lang="ts">
  // One source root group: a CollapseGroup whose header carries a tri-state
  // master over the root's path glob key (eg. `skills/**`) and a quiet exceptions
  // note for members held by a more-specific rule. Skills outside every declared
  // root form a group with no master. The body is the group's selectable skill rows. Writing the wildcard is
  // minimal: toggling the master back to the ambient default unsets the rule, so
  // the master doubles as the reset (no separate reset control). The group master
  // and the collapse/expand are unchanged; only the body rows are now selectable.
  import { store } from './store.svelte'
  import CollapseGroup from './lib/CollapseGroup.svelte'
  import Checkbox from './lib/Checkbox.svelte'
  import SkillRow from './SkillRow.svelte'
  import { skillKey, exceptionsNote } from './skills'
  import { skillGroupCollapseKey } from './store-selectors'
  import type { Skill } from './types'

  let {
    sourceRoot,
    ruleKey,
    skills,
  }: { sourceRoot: string | null; ruleKey: string | null; skills: Skill[] } = $props()

  const title = $derived(sourceRoot ?? 'Other skills')
  const collapseKey = $derived(skillGroupCollapseKey(sourceRoot))
  const exceptions = $derived(ruleKey ? store.groupExceptions(ruleKey, skills) : 0)
  const childOns = $derived(skills.map((skill) => store.skillOn(skill)))
  const masterState = $derived(ruleKey ? store.groupRule(ruleKey, childOns) : 'off')
  const selectedKey = $derived(store.selectedId('skills'))
</script>

<CollapseGroup
  {title}
  count={skills.length}
  collapsed={store.isGroupCollapsed(collapseKey)}
  onToggle={() => store.toggleGroup(collapseKey)}
>
  {#snippet lead()}
    {#if ruleKey}
      <Checkbox
        state={masterState}
        label={`Toggle source ${title}`}
        onToggle={() => store.toggleGroupRule(ruleKey, masterState)}
      />
    {/if}
  {/snippet}
  {#snippet trailing()}
    {#if exceptions > 0}
      <span class="exceptions" title="Members governed by a more specific rule, not by this group toggle">
        {exceptionsNote(exceptions)}
      </span>
    {/if}
  {/snippet}

  <div class="skills">
    {#each skills as skill (skillKey(skill))}
      {@const key = skillKey(skill)}
      <SkillRow
        {skill}
        on={store.skillOn(skill)}
        inherited={skill.provenance === 'inherited'}
        overridden={store.isSkillOverridden(skill)}
        selected={key === selectedKey}
        onSelect={() => store.selectItem('skills', key)}
        onToggle={() => store.setSkill(key, store.skillOn(skill) ? 'disabled' : 'enabled')}
      />
    {/each}
  </div>
</CollapseGroup>

<style>
  .skills {
    display: flex;
    flex-direction: column;
    gap: var(--space-0);
  }

  /* A quiet note that some group members are governed by a more specific rule, so
     the master toggle does not control them. Kept muted, never a loud badge. */
  .exceptions {
    color: var(--default-fg-subdued);
    font-size: var(--text-sm);
    white-space: nowrap;
  }
</style>
