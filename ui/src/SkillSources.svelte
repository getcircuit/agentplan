<script lang="ts">
  // The SOURCES list: one selectable row per declared skill root, inherited roots
  // first and the user's own after (the order the user reads them in: the base,
  // then what you added). Each row shows the provenance marker, the root path, an
  // exposure tag (global links the skill by its own name, scoped prefixes it with its folder),
  // and how many skills the root loads (or the matches-nothing / not-found
  // verdict). The row IS the selectable item, so it is a single `role="button"`
  // element with no nested interactive controls: selecting it opens the source's
  // detail (which carries Remove and the loaded-skill list). A small "Add source"
  // button sits in the section header and opens the add form in the detail column;
  // the help line and exposure choice live there too. There is no per-root master:
  // a root's contribution is shown, not toggled here.
  import { store } from './store.svelte'
  import CollapseGroup from './lib/CollapseGroup.svelte'
  import Provenance from './lib/Provenance.svelte'
  import type { Source } from './types'

  let { sources, onAddRoot }: { sources: Source[]; onAddRoot: () => void } = $props()

  const selectedId = $derived(store.selectedId('skills'))

  // Inherited roots first, then the user's, preserving declared order within each
  // (a stable partition, not a full sort).
  const ordered = $derived([
    ...sources.filter((source) => source.provenance === 'inherited'),
    ...sources.filter((source) => source.provenance !== 'inherited'),
  ])
</script>

<CollapseGroup
  title="Sources"
  count={sources.length}
  collapsed={store.isGroupCollapsed('skills-sources')}
  onToggle={() => store.toggleGroup('skills-sources')}
>
  {#snippet trailing()}
    <button type="button" class="btn muted add-source" aria-label="Add source" onclick={onAddRoot}>
      <span aria-hidden="true">+</span> Add source
    </button>
  {/snippet}

  <div class="sources">
    {#if sources.length === 0}
      <p class="empty">No skill roots declared yet.</p>
    {:else}
      <ul class="source-list">
        {#each ordered as source (source.path)}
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

  </div>
</CollapseGroup>

<style>
  /* No left padding: the rows sit on the collapse body's own left rail, the same
     rail the source group rows use, so source paths and skill names align. */
  .sources {
    display: flex;
    flex-direction: column;
    padding: 0 0 var(--space-2);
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

  /* The "Add root" opener is a quiet, left-aligned button that lands its text on
     the same left rail as the row content above it (the rows pad their content by
     space-2), so the foot of the list reads as part of the same column. */
  .add-source {
    white-space: nowrap;
    font-size: var(--text-sm);
  }
</style>
