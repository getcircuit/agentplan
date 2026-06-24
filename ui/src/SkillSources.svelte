<script lang="ts">
  // The SOURCES block: one aligned table of every declared skill root, in
  // declared order regardless of exposure. Each row shows the root path, an
  // exposure tag (global links the skill by its own name, scoped namespaces it),
  // how many skills the root loads, and a lock (inherited) or Remove (user).
  // A row that loads at least one skill expands inline to list those skills by
  // name. Below the table sits an Add root row and one quiet help line. There is
  // no per-root master: a root's contribution is shown, not toggled here.
  import { store } from './store.svelte'
  import CollapseGroup from './lib/CollapseGroup.svelte'
  import Provenance from './lib/Provenance.svelte'
  import { autofocus } from './lib/attachments'
  import { skillKey } from './skills'
  import type { Exposure, Source } from './types'

  let { sources }: { sources: Source[] } = $props()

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
    {#if sources.length === 0}
      <p class="empty">No skill roots declared yet.</p>
    {:else}
      <table>
        <colgroup>
          <col class="c-chevron" />
          <col class="c-path" />
          <col class="c-tag" />
          <col class="c-count" />
          <col class="c-action" />
        </colgroup>
        <tbody>
          {#each sources as source (source.path)}
            {@const exposure = source.exposure ?? 'global'}
            {@const members = store.sourceMembers(source)}
            {@const isGlob = source.isGlob ?? false}
            {@const matchedCount = (source.matched ?? []).length}
            {@const missing = !isGlob && matchedCount === 0}
            {@const expandKey = 'source-skills:' + source.path}
            {@const expanded = store.isRowExpanded(expandKey)}
            <tr>
              <td class="chevron-cell">
                {#if members.length > 0}
                  <button
                    type="button"
                    class="chevron-btn"
                    aria-expanded={expanded}
                    aria-label={`Show skills loaded from ${source.path}`}
                    onclick={() => store.toggleRow(expandKey)}
                  >
                    <span class="chevron" class:open={expanded} aria-hidden="true">›</span>
                  </button>
                {/if}
              </td>
              <td class="path-cell">
                <span class="path" class:missing>{source.path}</span>
              </td>
              <td class="tag-cell">
                <span class="tag" class:scoped={exposure === 'scoped'}>{exposure}</span>
              </td>
              <td class="count-cell">
                {#if members.length > 0}
                  {members.length} skill{members.length === 1 ? '' : 's'}
                {:else if isGlob}
                  <span class="quiet">matches nothing</span>
                {:else if matchedCount === 0}
                  <span class="bad">not found</span>
                {:else}
                  <span class="quiet">no skills</span>
                {/if}
              </td>
              <td class="action-cell">
                {#if source.provenance === 'inherited'}
                  <Provenance
                    inherited
                    label
                    lockTitle="Declared by the base config; remove it there"
                  />
                {:else}
                  <button
                    type="button"
                    class="btn normal danger remove"
                    onclick={() =>
                      store.removeSkillSource(source.exposure ?? 'global', source.path)}
                  >
                    Remove
                  </button>
                {/if}
              </td>
            </tr>
            {#if expanded && members.length > 0}
              <tr class="skills-row">
                <td colspan="5">
                  <ol class="source-skills">
                    {#each members as skill (skillKey(skill))}
                      <li class="source-skill" class:off={!store.skillOn(skill)}>{skill.name}</li>
                    {/each}
                  </ol>
                </td>
              </tr>
            {/if}
          {/each}
        </tbody>
      </table>
    {/if}

    <form class="add-root field-row" onsubmit={(event) => { event.preventDefault(); addSource() }}>
      <span class="add-label">Add root</span>
      <input
        type="text"
        placeholder="Path to a skills folder"
        bind:value={newSourcePath}
        aria-label="New skill source path"
        {@attach autofocus}
      />
      <button type="button" class="btn normal" onclick={browse} disabled={picking}>Browse</button>
      <select bind:value={newSourceExposure} aria-label="Exposure">
        <option value="global">global</option>
        <option value="scoped">scoped</option>
      </select>
      <button type="submit" class="btn lead" disabled={!newSourcePath.trim()}>Add</button>
    </form>

    <p class="sources-help">
      global links a skill by its own name; scoped namespaces it by its folder (frontend/pr becomes
      frontend-pr)
    </p>
  </div>
</CollapseGroup>

<style>
  .sources {
    padding: var(--space-1) var(--space-1) var(--space-2);
  }

  .empty {
    margin: 0;
    font-size: var(--text-sm);
    font-style: italic;
    color: var(--default-fg-subdued);
  }

  /* Fixed column tracks: every row's path, tag, count, and action land on the
     same rails no matter how wide the content is. The path column takes the rest
     and ellipsizes. This is what makes the columns actually align. */
  table {
    width: 100%;
    border-collapse: collapse;
    table-layout: fixed;
  }

  .c-chevron {
    width: 1.5rem;
  }
  .c-tag {
    width: 4.75rem;
  }
  .c-count {
    width: 7rem;
  }
  .c-action {
    width: 6.5rem;
  }

  td {
    padding: var(--space-2) 0;
    vertical-align: middle;
  }

  /* A subtle divider between roots; the expanded skills row reads as part of the
     row above it, so it carries no border of its own. */
  tbody tr:not(.skills-row) td {
    border-bottom: 0.5px solid var(--default-border-neutral);
  }

  .chevron-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 1.5rem;
    padding: 0;
    border: none;
    background: transparent;
    color: inherit;
  }

  .chevron {
    color: var(--default-fg-subdued);
    font-size: var(--text-lg);
    transition: transform 0.15s ease;
  }

  .chevron.open {
    transform: rotate(90deg);
  }

  .path-cell {
    padding-right: var(--space-3);
    overflow: hidden;
  }

  .path {
    display: block;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-family: var(--mono);
    font-size: var(--text-md);
  }

  .path.missing {
    color: var(--critical-bg-emphasis);
  }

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

  /* Counts sit on a clean LEFT rail (text left edges aligned), not right-aligned
     with ragged left edges. */
  .count-cell {
    white-space: nowrap;
    color: var(--default-fg-subdued);
    font-size: var(--text-sm);
  }

  .count-cell .bad {
    color: var(--critical-bg-emphasis);
  }

  /* Inherited label and Remove share a right rail so the action edge is stable. */
  .action-cell {
    text-align: right;
    white-space: nowrap;
  }

  .remove {
    font-size: var(--text-sm);
    padding: var(--space-0) var(--space-2);
  }

  /* The skills a root loads, indented under it. A name struck through and
     subdued reads as "what this root could contribute" without implying the
     skill is currently active. */
  .source-skills {
    list-style: none;
    margin: 0;
    padding: 0 0 0 var(--space-6);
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

  /* Layout (flex, gap, baseline, control heights) comes from .field-row in
     app.css; this rule only adds the divider that sets the form off the table. */
  .add-root {
    margin-top: var(--space-3);
    padding-top: var(--space-3);
    border-top: 0.5px solid var(--default-border-neutral);
  }

  .add-label {
    color: var(--default-fg-subdued);
    font-size: var(--text-md);
    white-space: nowrap;
  }

  .add-root input {
    flex: 1;
    min-width: 0;
  }

  .sources-help {
    margin: var(--space-2) 0 0;
    font-size: var(--text-sm);
    line-height: 1.45;
    color: var(--default-fg-subdued);
  }
</style>
