<script lang="ts">
  // The SOURCES list: one selectable row per declared skill root, in declared
  // order regardless of exposure. Each row shows the provenance marker, the root
  // path, an exposure tag (global links the skill by its own name, scoped
  // namespaces it), and how many skills the root loads (or the matches-nothing /
  // not-found verdict). The row IS the selectable item, so it is a single
  // `role="button"` element with no nested interactive controls: selecting it
  // opens the source's detail (which carries Remove and the loaded-skill list).
  // Below the list sits an Add root form and one quiet help line. There is no
  // per-root master: a root's contribution is shown, not toggled here.
  import { store } from './store.svelte'
  import CollapseGroup from './lib/CollapseGroup.svelte'
  import Provenance from './lib/Provenance.svelte'
  import { autofocus } from './lib/attachments'
  import type { Exposure, Source } from './types'

  let { sources }: { sources: Source[] } = $props()

  let newSourcePath = $state('')
  let newSourceExposure = $state<Exposure>('global')
  let picking = $state(false)

  const selectedId = $derived(store.selectedId('skills'))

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
      <ul class="source-list">
        {#each sources as source (source.path)}
          {@const exposure = source.exposure ?? 'global'}
          {@const members = store.sourceMembers(source)}
          {@const isGlob = source.isGlob ?? false}
          {@const matchedCount = (source.matched ?? []).length}
          {@const missing = !isGlob && matchedCount === 0}
          {@const inherited = source.provenance === 'inherited'}
          {@const id = 'source:' + source.path}
          {@const selected = selectedId === id}
          <li>
            <div
              class="source-row"
              class:selected
              role="button"
              tabindex="0"
              aria-label={`Select source ${source.path}`}
              aria-current={selected ? 'true' : undefined}
              onclick={() => store.selectItem('skills', id)}
              onkeydown={(event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault()
                  store.selectItem('skills', id)
                }
              }}
            >
              <span class="provenance-slot">
                <Provenance
                  {inherited}
                  label={false}
                  lockTitle="Declared by the base config; remove it there"
                />
              </span>
              <span class="path" class:missing>{source.path}</span>
              <span class="tag" class:scoped={exposure === 'scoped'}>{exposure}</span>
              <span class="count">
                {#if members.length > 0}
                  {members.length} skill{members.length === 1 ? '' : 's'}
                {:else if isGlob}
                  <span class="quiet">matches nothing</span>
                {:else if matchedCount === 0}
                  <span class="bad">not found</span>
                {:else}
                  <span class="quiet">no skills</span>
                {/if}
              </span>
            </div>
          </li>
        {/each}
      </ul>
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

  .source-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
  }

  /* A fixed-column grid so every row's path, tag, and count land on the same rails
     no matter how wide the content is: a provenance gutter, the path column (takes
     the rest and ellipsizes), an exposure tag column, and a count column. An
     auto-sized layout would reflow per row and produce ragged columns; this is
     what keeps them aligned. */
  .source-row {
    display: grid;
    grid-template-columns: 0.85rem minmax(0, 1fr) 4.75rem 7rem;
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

  .source-row:hover {
    background: var(--default-bg-hover);
  }

  /* The selected row is the one whose detail is open: a flat, quiet brand wash
     spanning the full row width, no rail and no radius, matching the skill row
     treatment. */
  .source-row.selected {
    background: var(--brand-bg-subtle);
  }

  .source-row:focus-visible {
    outline: 2px solid var(--brand-bg-emphasis);
    outline-offset: -2px;
  }

  .path {
    min-width: 0;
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
     scale so it sits level with the Badge chips beside it. Left on its own rail. */
  .tag {
    justify-self: start;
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

  /* Counts sit on a clean LEFT rail (text left edges aligned). */
  .count {
    white-space: nowrap;
    color: var(--default-fg-subdued);
    font-size: var(--text-sm);
  }

  .count .bad {
    color: var(--critical-bg-emphasis);
  }

  /* Layout (flex, gap, baseline, control heights) comes from .field-row in
     app.css; this rule adds the divider that sets the form off the list and the
     left/right padding that lands the form on the same left edge as the row
     content above it (the rows pad their content by space-2). */
  .add-root {
    margin-top: var(--space-3);
    padding: var(--space-3) var(--space-2) 0;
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

  /* The help line shares the rows' left edge (space-2), so it reads as part of the
     same column rather than floating out to the block edge. */
  .sources-help {
    margin: var(--space-2) 0 0;
    padding: 0 var(--space-2);
    font-size: var(--text-sm);
    line-height: 1.45;
    color: var(--default-fg-subdued);
  }
</style>
