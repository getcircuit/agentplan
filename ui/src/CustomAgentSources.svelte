<script lang="ts">
  // The custom-agent SOURCES list: one selectable row per declared source root,
  // inherited roots first then the user's, mirroring SkillSources. Each row shows
  // the provenance marker, the root path, an exposure tag (global vs scoped), and
  // how many directories the root resolves to on disk (or the matches-nothing /
  // not-found verdict). The row IS the selectable item, a single `role="button"`
  // with no nested controls; selecting it opens the source's detail. v1 is
  // read-only, so there is no Add affordance and no per-root toggle: a root's
  // contribution is shown, not edited here.
  import { store } from './store.svelte'
  import CollapseGroup from './lib/CollapseGroup.svelte'
  import Provenance from './lib/Provenance.svelte'
  import type { Source } from './types'

  let { sources }: { sources: Source[] } = $props()

  const selectedId = $derived(store.selectedId('custom-agents'))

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
  collapsed={store.isGroupCollapsed('custom-agents-sources')}
  onToggle={() => store.toggleGroup('custom-agents-sources')}
>
  <div class="sources">
    {#if sources.length === 0}
      <p class="empty">No custom-agent roots declared yet.</p>
    {:else}
      <ul class="source-list">
        {#each ordered as source (source.exposure + ':' + source.path)}
          {@const exposure = source.exposure ?? 'global'}
          {@const isGlob = source.isGlob ?? false}
          {@const matchedCount = (source.matched ?? []).length}
          {@const missing = !isGlob && matchedCount === 0}
          {@const implicit = source.implicit === true}
          {@const inherited = source.provenance === 'inherited'}
          {@const id = 'source:' + source.exposure + ':' + source.path}
          {@const selected = selectedId === id}
          <li>
            <div
              class="source-row"
              class:selected
              role="button"
              tabindex="0"
              aria-label={`Select source ${source.path}`}
              aria-current={selected ? 'true' : undefined}
              onclick={() => store.selectItem('custom-agents', id)}
              onkeydown={(event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault()
                  store.selectItem('custom-agents', id)
                }
              }}
            >
              <span class="provenance-slot">
                <Provenance
                  {inherited}
                  label={false}
                  lockTitle={implicit
                    ? 'Built-in source, always read; cannot be removed'
                    : 'Declared by the base config; remove it there'}
                />
              </span>
              <span class="path" class:missing>{source.path}</span>
              {#if implicit}
                <span class="tag implicit" title="Tool-owned built-in source">built-in</span>
              {:else}
                <span class="tag" class:scoped={exposure === 'scoped'}>{exposure}</span>
              {/if}
              <span class="count">
                {#if matchedCount > 0}
                  {matchedCount} dir{matchedCount === 1 ? '' : 's'}
                {:else if isGlob}
                  <span class="quiet">matches nothing</span>
                {:else}
                  <span class="bad">not found</span>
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
     rail the agent rows use, so source paths and agent names align. */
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
     the rest and ellipsizes), an exposure tag column, and a count column. Mirrors
     the skill Sources table so the two panes read as one chassis. */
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

  /* The exposure chip keeps its brand/neutral colors; only its padding and radius
     snap onto the badge scale so it sits level with the Badge chips beside it. */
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

  .tag.implicit {
    background: var(--default-bg-subtle);
    color: var(--default-fg-subdued);
  }

  .count {
    white-space: nowrap;
    color: var(--default-fg-subdued);
    font-size: var(--text-sm);
  }

  .count .bad {
    color: var(--critical-bg-emphasis);
  }
</style>
