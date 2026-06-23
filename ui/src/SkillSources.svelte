<script lang="ts">
  // The SOURCES block: declared skill roots grouped by exposure (global links the
  // root directly, scoped namespaces it), each user root carrying a master over
  // its `source:<root>` rule and a Remove. Every root shows how many skills it
  // loads and expands to list them, so a root's contribution is visible; a literal
  // that resolves to nothing reads "not found", a glob that matches nothing reads
  // "matches nothing". Below the roots, a form to add one. A root's master writes
  // minimally the same way a namespace master does.
  import { store } from './store.svelte'
  import CollapseGroup from './lib/CollapseGroup.svelte'
  import MasterControl from './lib/MasterControl.svelte'
  import Badge from './lib/Badge.svelte'
  import Lock from './lib/Lock.svelte'
  import { autofocus } from './lib/attachments'
  import { exceptionsNote, skillKey } from './skills'
  import type { Exposure, Source } from './types'

  let { sources }: { sources: Source[] } = $props()

  // The two ways a skill root can be exposed, each with a one-line explanation so
  // the dashboard teaches the distinction instead of assuming it. Both sections
  // always render, even when empty, so a new user sees both options exist.
  const EXPOSURE_INFO: Array<{ exposure: Exposure; title: string; blurb: string }> = [
    {
      exposure: 'global',
      title: 'Global',
      blurb:
        'Linked directly. Each skill keeps its own name, so a pr folder is just the pr skill.',
    },
    {
      exposure: 'scoped',
      title: 'Scoped',
      blurb:
        'Namespaced by its folder. A pr skill inside frontend becomes frontend-pr, so same-named skills across repos never clash.',
    },
  ]

  // The declared roots bucketed by exposure, so each section lists its own roots.
  const sourcesByExposure = $derived.by<Record<Exposure, Source[]>>(() => {
    const byExposure: Record<Exposure, Source[]> = { global: [], scoped: [] }
    for (const source of sources) {
      byExposure[source.exposure ?? 'global'].push(source)
    }
    return byExposure
  })

  let newSourcePath = $state('')
  let newSourceExposure = $state<Exposure>('global')
  let picking = $state(false)

  // Browse opens the OS folder dialog (server-side) and drops the chosen path,
  // expressed relative to the workspace, straight into the field. A cancel
  // returns null and leaves the field untouched.
  async function browse() {
    picking = true
    try {
      const picked = await store.pickPath('folder')
      if (picked) newSourcePath = picked
    } finally {
      picking = false
    }
  }

  function addSource() {
    const path = newSourcePath.trim()
    if (!path) return
    store.addSkillSource(newSourceExposure, path)
    newSourcePath = ''
  }
</script>

<CollapseGroup
  title="Sources"
  count={sources.length}
  collapsed={store.isGroupCollapsed('skills-sources')}
  onToggle={() => store.toggleGroup('skills-sources')}
>
  <div class="sources">
    {#each EXPOSURE_INFO as info (info.exposure)}
      {@const groupSources = sourcesByExposure[info.exposure]}
      <section class="source-group">
        <div class="exposure-head">
          <span class="exposure-label">{info.title}</span>
          <p class="exposure-blurb">{info.blurb}</p>
        </div>
        {#if groupSources.length === 0}
          <p class="exposure-empty">No {info.exposure} roots yet.</p>
        {:else}
          {#each groupSources as source (source.path)}
            {@const rootKey = 'source:' + source.path}
            {@const userRule = store.isUserRule(rootKey)}
            {@const members = store.sourceMembers(source)}
            {@const childOns = members.map((skill) => store.skillOn(skill))}
            {@const rootExceptions = store.groupExceptions(rootKey, members)}
            {@const isGlob = source.path.includes('*')}
            {@const matchedCount = (source.matched ?? []).length}
            {@const expandable = members.length > 0}
            {@const expandKey = 'source-skills:' + source.path}
            {@const expanded = store.isRowExpanded(expandKey)}
            <div class="source-item">
              <div class="source-row">
                {#if source.provenance === 'user'}
                  <MasterControl
                    state={store.groupRule(rootKey, childOns)}
                    label={`Toggle source root ${source.path}`}
                    onToggle={(display) => store.toggleGroupRule(rootKey, display)}
                  />
                {/if}
                {#if expandable}
                  <button
                    type="button"
                    class="disclosure"
                    class:open={expanded}
                    aria-expanded={expanded}
                    aria-label={`Show skills loaded from ${source.path}`}
                    onclick={() => store.toggleRow(expandKey)}
                  >›</button>
                {/if}
                <span class="source-path" class:missing={matchedCount === 0 && !isGlob}>{source.path}</span>
                {#if source.provenance === 'user' && rootExceptions > 0}
                  <span class="exceptions" title="Skills governed by a more specific rule, not by this source toggle">
                    {exceptionsNote(rootExceptions)}
                  </span>
                {/if}
                {#if members.length > 0}
                  <Badge role="count" title="Skills this root loads">
                    {members.length} skill{members.length === 1 ? '' : 's'}
                  </Badge>
                {:else if isGlob}
                  <Badge role="warn" title="A glob that matches no directory on disk">
                    matches nothing
                  </Badge>
                {:else if matchedCount === 0}
                  <Badge role="danger" title="The root directory does not exist on disk">
                    not found
                  </Badge>
                {:else}
                  <Badge role="quiet" title="The directory exists but holds no skills">
                    no skills
                  </Badge>
                {/if}
                {#if userRule}
                  <button
                    type="button"
                    class="link"
                    title="Remove the whole-root rule; skills fall back to their own rules"
                    onclick={() => store.unsetSkill(rootKey)}
                  >
                    Reset root
                  </button>
                {/if}
                {#if source.provenance === 'inherited'}
                  <Lock />
                {:else}
                  <button
                    type="button"
                    class="danger"
                    onclick={() =>
                      store.removeSkillSource(source.exposure ?? 'global', source.path)}
                  >
                    Remove
                  </button>
                {/if}
              </div>
              {#if expandable && expanded}
                <ol class="source-skills">
                  {#each members as skill (skillKey(skill))}
                    <li class="source-skill" class:off={!store.skillOn(skill)}>{skill.name}</li>
                  {/each}
                </ol>
              {/if}
            </div>
          {/each}
        {/if}
      </section>
    {/each}

    <form class="add-source" onsubmit={(event) => { event.preventDefault(); addSource() }}>
      <input
        type="text"
        placeholder="Path to a skills root"
        bind:value={newSourcePath}
        aria-label="New skill source path"
        {@attach autofocus}
      />
      <button
        type="button"
        class="secondary browse"
        onclick={browse}
        disabled={picking}
        title="Pick a folder on disk"
      >
        Browse
      </button>
      <select bind:value={newSourceExposure} aria-label="Exposure">
        <option value="global">global</option>
        <option value="scoped">scoped</option>
      </select>
      <button type="submit" class="primary" disabled={!newSourcePath.trim()}>Add</button>
    </form>
  </div>
</CollapseGroup>

<style>
  .sources {
    display: flex;
    flex-direction: column;
    gap: 0.6rem;
    padding: 0.2rem 0.3rem 0.4rem;
  }

  .source-group {
    display: flex;
    flex-direction: column;
    gap: 0.4rem;
  }

  .exposure-head {
    display: flex;
    flex-direction: column;
    gap: 0.12rem;
  }

  .exposure-label {
    text-transform: uppercase;
    letter-spacing: 0.05em;
    font-size: 0.72em;
    color: var(--default-fg-subdued);
  }

  .exposure-blurb {
    margin: 0;
    max-width: 64ch;
    font-size: 0.8em;
    line-height: 1.4;
    color: var(--default-fg-subdued);
  }

  .exposure-empty {
    margin: 0;
    font-size: 0.82em;
    font-style: italic;
    color: var(--default-fg-subdued);
  }

  .source-item {
    display: flex;
    flex-direction: column;
  }

  .source-row {
    display: flex;
    align-items: center;
    gap: 0.5rem;
  }

  /* A small chevron that reveals the skills a root loads. Mirrors the Accordion
     chevron, but inline so the root's master stays on the left. */
  .disclosure {
    flex-shrink: 0;
    padding: 0;
    border: none;
    background: transparent;
    color: var(--default-fg-subdued);
    font-size: 1.05em;
    line-height: 1;
    cursor: pointer;
    transition: transform 0.15s ease;
  }

  .disclosure.open {
    transform: rotate(90deg);
  }

  .source-skills {
    list-style: none;
    margin: 0.1rem 0 0.3rem 1.6rem;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 0.1rem;
  }

  .source-skill {
    font-family: var(--mono);
    font-size: 0.8em;
    color: var(--default-fg-muted);
  }

  /* A skill the root loads but a rule currently holds off, so the list reads as
     "what this root could contribute" without implying everything is active. */
  .source-skill.off {
    color: var(--default-fg-subdued);
    text-decoration: line-through;
  }

  .source-path {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-family: var(--mono);
    font-size: 0.85em;
  }

  .source-path.missing {
    color: var(--critical-bg-emphasis);
  }

  .add-source {
    display: flex;
    gap: 0.4rem;
    margin-top: 0.2rem;
  }

  .add-source input {
    flex: 1;
    min-width: 0;
  }

  /* A quiet note that some root members are governed by a more specific rule, so
     the master toggle does not control them. Kept muted, never a loud badge. */
  .exceptions {
    color: var(--default-fg-subdued);
    font-size: 0.78em;
    white-space: nowrap;
  }

  .browse {
    display: inline-flex;
    align-items: center;
    white-space: nowrap;
  }
</style>
