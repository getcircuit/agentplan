<script lang="ts">
  // The Skillsets block: each set is an expandable row (a member-count and a
  // toggle that sets the default for its members) revealing its members, each
  // tagged with how it currently resolves: via this set, via a user override, or
  // via some more-specific rule. The precedence is stated once up top.
  import { store } from './store.svelte'
  import CollapseGroup from './lib/CollapseGroup.svelte'
  import Accordion from './lib/Accordion.svelte'
  import Toggle from './lib/Toggle.svelte'
  import Badge from './lib/Badge.svelte'
  import { skillKey } from './skills'
  import type { Skillset } from './types'

  let { skillsets }: { skillsets: Skillset[] } = $props()
</script>

<CollapseGroup
  title="Skillsets"
  count={skillsets.length}
  collapsed={store.isGroupCollapsed('skillsets')}
  onToggle={() => store.toggleGroup('skillsets')}
>
  <p class="precedence">
    An individual skill's own rule wins over a skillset. Toggling a skillset
    sets the default for its members.
  </p>
  <div class="skillsets">
    {#each skillsets as skillset (skillset.name)}
      {@const setOn = store.skillsetOn(skillset)}
      {@const members = store.skillsetMembers.get(skillset.name) ?? []}
      {@const rowKey = 'skillset:' + skillset.name}
      <Accordion
        open={members.length > 0 && store.isRowExpanded(rowKey)}
        onToggle={() => store.toggleRow(rowKey)}
      >
        {#snippet header()}
          <span class="skillset-name">{skillset.name}</span>
          <span class="member-count">{members.length} member{members.length === 1 ? '' : 's'}</span>
          {#if skillset.state === 'inherit'}
            <Badge role="quiet" title="No explicit rule; members fall back to their own rules">
              default
            </Badge>
          {/if}
        {/snippet}

        {#snippet trailing()}
          <Toggle
            on={setOn}
            label={`Toggle skillset ${skillset.name}`}
            onToggle={() =>
              store.setSkillset(skillset.name, setOn ? 'disabled' : 'enabled')}
          />
        {/snippet}

        <ul class="members">
          {#each members as member (skillKey(member))}
            {@const status = store.skillsetMemberStatus(member, skillset.name)}
            <li class="member">
              <span class="member-name">{member.name ?? skillKey(member)}</span>
              {#if status === 'via-set'}
                <Badge title="This skillset's rule is what resolves this member">
                  via this set
                </Badge>
              {:else if status === 'your-override'}
                <Badge title="Your own rule for this skill wins over the set">
                  your override wins
                </Badge>
              {:else}
                <Badge title="A more specific rule wins over this set">
                  more specific
                </Badge>
              {/if}
            </li>
          {/each}
        </ul>
      </Accordion>
    {/each}
  </div>
</CollapseGroup>

<style>
  .precedence {
    margin: 0.1rem 0 var(--space-3);
    color: var(--default-fg-muted);
    font-size: 0.84em;
    line-height: 1.45;
  }

  .skillsets {
    display: flex;
    flex-direction: column;
    gap: 0.1rem;
  }

  .skillset-name {
    font-weight: 500;
  }

  .member-count {
    color: var(--default-fg-subdued);
    font-size: 0.82em;
    font-variant-numeric: tabular-nums;
  }

  .members {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 0.25rem;
  }

  .member {
    display: flex;
    align-items: center;
    gap: 0.5rem;
  }

  .member-name {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
</style>
