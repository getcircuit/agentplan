<script lang="ts">
  // The detail panel for one selected skill source root: a DetailHeader (the root
  // path as the title, the exposure tag as the eyebrow, provenance, and Remove as
  // the danger action for a user root only) over the body. An inherited root shows
  // the locked provenance and no Remove; it can only be removed from the base
  // config. The body lists the skills this root loads, by name, each struck and
  // dimmed when it is currently off, or the matches-nothing / not-found verdict
  // when the root resolves to nothing.
  import { store } from './store.svelte'
  import DetailHeader from './lib/DetailHeader.svelte'
  import Provenance from './lib/Provenance.svelte'
  import { skillKey } from './skills'
  import type { Source } from './types'

  let { source }: { source: Source } = $props()

  const exposure = $derived(source.exposure ?? 'global')
  const inherited = $derived(source.provenance === 'inherited')
  const members = $derived(store.sourceMembers(source))
  const isGlob = $derived(source.isGlob ?? false)
  const matchedCount = $derived((source.matched ?? []).length)
</script>

<DetailHeader title={source.path}>
  {#snippet eyebrow()}
    <span class="tag" class:scoped={exposure === 'scoped'}>{exposure}</span>
  {/snippet}

  {#snippet provenance()}
    <Provenance
      {inherited}
      label={true}
      lockTitle="Declared by the base config; remove it there"
    />
  {/snippet}

  {#snippet dangerAction()}
    {#if !inherited}
      <button
        type="button"
        class="btn normal danger"
        onclick={() => store.removeSkillSource(source.exposure ?? 'global', source.path)}
      >
        Remove
      </button>
    {/if}
  {/snippet}
</DetailHeader>

<div class="body">
  {#if members.length > 0}
    <p class="lead">
      Loads {members.length} skill{members.length === 1 ? '' : 's'}.
    </p>
    <ol class="source-skills">
      {#each members as skill (skillKey(skill))}
        <li class="source-skill" class:off={!store.skillOn(skill)}>{skill.name}</li>
      {/each}
    </ol>
  {:else if isGlob}
    <p class="verdict">This glob matches no directory on disk yet.</p>
  {:else if matchedCount === 0}
    <p class="verdict bad">This root was not found on disk.</p>
  {:else}
    <p class="verdict">This root resolves but loads no skills.</p>
  {/if}
</div>

<style>
  /* The exposure chip is a meaningful indicator (global vs scoped), so it keeps
     its brand/neutral colors; only its padding and radius snap onto the badge
     scale so it sits level with the Badge chips beside it. */
  .tag {
    font-size: var(--text-xs);
    padding: var(--space-0) var(--space-2);
    border-radius: var(--radius-xs);
    white-space: nowrap;
    background: color-mix(in srgb, var(--brand-bg-emphasis) 12%, transparent);
    color: var(--brand-fg-emphasis);
  }

  .tag.scoped {
    background: var(--default-bg-subtle);
    color: var(--default-fg-subdued);
  }

  .body {
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
    margin-top: var(--space-3);
  }

  .lead {
    margin: 0;
    color: var(--default-fg-muted);
    font-size: var(--text-md);
  }

  .verdict {
    margin: 0;
    color: var(--default-fg-muted);
    font-size: var(--text-md);
  }

  .verdict.bad {
    color: var(--critical-fg-emphasis);
  }

  /* The skills a root loads, listed by name. A name struck through and subdued
     reads as "what this root could contribute" without implying the skill is
     currently active. */
  .source-skills {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: var(--space-0);
  }

  .source-skill {
    font-family: var(--mono);
    font-size: var(--text-sm);
    color: var(--default-fg-muted);
  }

  .source-skill.off {
    color: var(--default-fg-subdued);
    text-decoration: line-through;
  }
</style>
