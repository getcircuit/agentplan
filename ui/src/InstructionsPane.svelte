<script lang="ts">
  // The Instructions working column. Every declared instruction pattern is
  // shown, inherited and user, in compose order. Each row carries its provenance
  // (lock when inherited) and a resolve badge from `match`:
  //   - resolves to files  -> `count` pill `N files`
  //   - covered            -> quiet `covered`: a glob whose matches were already
  //                           contributed by an earlier pattern (redundant, not
  //                           dead, NOT an error)
  //   - glob, no match     -> amber `matches nothing` (a warning)
  //   - literal, no file   -> red `file not found` (the only real failure here)
  // Only a glob that matches something on disk is expandable, and it expands to
  // every file it matches: the ones it contributes render plain, the ones an
  // earlier pattern already claimed render muted with a `covered` tag. A literal
  // resolves to exactly itself, so drilling into it is noise; it and a glob that
  // matches nothing render as flat rows with no caret. The composed AGENTS.md is
  // the concatenation of every contributed file. The pattern row carries a Copy
  // button, and each matched file carries its own, EXCEPT a literal that resolves
  // to itself (the file equals the pattern), where the pattern's Copy already
  // covers it and a second would be redundant. Copy is the whole interaction here.
  import { store } from './store.svelte'
  import type { Source } from './types'
  import Accordion from './lib/Accordion.svelte'
  import Provenance from './lib/Provenance.svelte'
  import Badge from './lib/Badge.svelte'
  import CopyButton from './lib/CopyButton.svelte'
  import PaneHeader from './lib/PaneHeader.svelte'
  import { autofocus } from './lib/attachments'

  const config = $derived(store.config)
  const sources = $derived(config?.sources.instructions ?? [])

  // Instruction patterns and the files they match render as absolute paths,
  // resolved against the workspace root (the directory holding agentplan.jsonc),
  // so the exact file on disk is unambiguous. The relative form is kept only for
  // the internal covered check.
  const repoRoot = $derived(store.configPath.replace(/\/[^/]*$/, ''))

  function abs(p: string): string {
    if (p.startsWith('/')) return p
    const out: string[] = []
    for (const part of `${repoRoot}/${p}`.split('/')) {
      if (part === '' || part === '.') continue
      if (part === '..') out.pop()
      else out.push(part)
    }
    return '/' + out.join('/')
  }

  let newPattern = $state('')
  let picking = $state(false)

  // Browse opens the OS file dialog (server-side) and drops the chosen file,
  // expressed relative to the workspace, into the field. A cancel returns null
  // and leaves the field untouched.
  async function browse() {
    picking = true
    try {
      const picked = await store.pickPath('file')
      if (picked) newPattern = picked
    } finally {
      picking = false
    }
  }

  function addPattern() {
    const pattern = newPattern.trim()
    if (!pattern) return
    store.addInstructionSource(pattern)
    newPattern = ''
  }

  // Any pattern that resolves to at least one file fans out so you can read the
  // content it contributes. A literal expands to its single file, a glob to each
  // matched file. A pattern that matches nothing on disk has no content to show,
  // so it stays a flat row with no disclosure control.
  function isExpandable(source: Source): boolean {
    return (source.match?.matched.length ?? 0) > 0
  }
</script>

{#if config}
  <section class="block">
    <PaneHeader
      title="Instruction patterns"
      description="AGENTS.md is assembled from these patterns in order. Expand a pattern to read the exact content it contributes. Edits rewrite the composed file automatically."
    />

    <div class="rows">
      {#each sources as source (source.path)}
        {@const inherited = source.provenance === 'inherited'}
        {@const resolution = source.match?.resolution ?? 'not-found'}
        {@const rowKey = 'instruction:' + source.path}

        {#snippet badge()}
          <span class="pattern" class:failed={resolution === 'not-found'}>{abs(source.path)}</span>
          {#if resolution === 'files'}
            {@const count = source.match?.files.length ?? 0}
            <Badge role="count" title="Files this pattern contributes to AGENTS.md">
              {count} file{count === 1 ? '' : 's'}
            </Badge>
          {:else if resolution === 'covered'}
            <Badge
              role="quiet"
              title="Matches files already contributed by an earlier pattern"
            >
              covered
            </Badge>
          {:else if resolution === 'matches-nothing'}
            <Badge role="warn" title="A glob that matches no files on disk">
              matches nothing
            </Badge>
          {:else}
            <Badge role="danger" title="A literal path that does not exist on disk">
              file not found
            </Badge>
          {/if}
        {/snippet}

        {#snippet controls()}
          <CopyButton value={abs(source.path)} label={`Copy pattern ${abs(source.path)}`} />
          {#if inherited}
            <Provenance inherited label />
          {:else}
            <button
              type="button"
              class="danger"
              onclick={(event) => {
                event.stopPropagation()
                store.removeInstructionSource(source.path)
              }}
            >
              Remove
            </button>
          {/if}
        {/snippet}

        {#if isExpandable(source)}
          {@const files = source.match?.files ?? []}
          {@const matched = source.match?.matched ?? []}
          <Accordion
            open={store.isRowExpanded(rowKey)}
            onToggle={() => store.toggleRow(rowKey)}
          >
            {#snippet header()}{@render badge()}{/snippet}
            {#snippet trailing()}{@render controls()}{/snippet}

            <ol class="files">
              {#each matched as file (file)}
                {@const contributes = files.includes(file)}
                {@const content = source.match?.contents?.[file] ?? ''}
                {@const isPatternItself = abs(file) === abs(source.path)}
                <li class="file" class:covered={!contributes}>
                  <div class="file-head">
                    <span class="file-path">{abs(file)}</span>
                    {#if !contributes}
                      <span class="covered-tag" title="Already contributed by an earlier pattern">
                        covered
                      </span>
                    {/if}
                    {#if !isPatternItself}
                      <CopyButton value={abs(file)} label={`Copy path ${abs(file)}`} />
                    {/if}
                  </div>
                  {#if content}
                    <pre class="file-content">{content}</pre>
                  {/if}
                </li>
              {/each}
            </ol>
          </Accordion>
        {:else}
          <div class="flat-row">
            <span class="flat-body">{@render badge()}</span>
            <div class="trailing">{@render controls()}</div>
          </div>
        {/if}
      {:else}
        <p class="intro">
          No instruction patterns declared. Add a glob or path to compose
          AGENTS.md from your own markdown.
        </p>
      {/each}
    </div>

    <form class="add-form field-row" onsubmit={(event) => { event.preventDefault(); addPattern() }}>
      <input
        type="text"
        placeholder="Glob or path, e.g. docs/agents/*.md"
        bind:value={newPattern}
        aria-label="New instruction pattern"
        {@attach autofocus}
      />
      <button
        type="button"
        class="secondary browse"
        onclick={browse}
        disabled={picking}
        title="Pick a file on disk"
      >
        Browse
      </button>
      <button type="submit" class="primary" disabled={!newPattern.trim()}>Add</button>
    </form>
  </section>
{/if}

<style>
  .block {
    margin-bottom: var(--space-6);
  }

  .intro {
    color: var(--default-fg-muted);
    line-height: 1.5;
    margin: 0 0 var(--space-2);
  }

  .rows {
    display: flex;
    flex-direction: column;
    gap: var(--space-0);
  }

  .pattern {
    font-family: var(--mono);
    font-size: var(--text-md);
  }

  .pattern.failed {
    color: var(--critical-bg-emphasis);
  }

  /* A non-expandable row mirrors the Accordion strip chrome, minus the caret and
     the toggle. The left pad lines its pattern up with the expandable rows whose
     chevron sits in that gutter. */
  .flat-row {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    padding-right: var(--space-2);
    border-radius: var(--radius-md);
  }

  .flat-row:hover {
    background: var(--default-bg-hover);
  }

  .flat-body {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    flex: 1;
    min-width: 0;
    padding: var(--space-2) var(--space-2) var(--space-2) var(--space-5);
  }

  .trailing {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    flex-shrink: 0;
  }

  .files {
    margin: 0;
    padding-left: var(--space-5);
    display: flex;
    flex-direction: column;
    gap: var(--space-1);
    font-family: var(--mono);
    font-size: var(--text-sm);
    color: var(--default-fg-muted);
  }

  .file {
    display: flex;
    flex-direction: column;
    align-items: stretch;
  }

  .file-head {
    display: flex;
    align-items: center;
    gap: var(--space-2);
  }

  /* A matched file an earlier pattern already claimed: present so the glob's
     reach is legible, but dimmed and tagged so it does not read as contributed. */
  .file.covered {
    color: var(--default-fg-subdued);
  }

  .file-content {
    margin: var(--space-1) 0 var(--space-1);
    max-height: 22rem;
    overflow: auto;
    padding: var(--space-2) var(--space-3);
    border-radius: var(--radius-sm);
    background: var(--default-bg-subtle);
    color: var(--default-fg-muted);
    font-family: var(--mono);
    font-size: var(--text-sm);
    line-height: 1.5;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    tab-size: 2;
  }

  .file-path {
    flex: 1;
    min-width: 0;
    overflow-wrap: anywhere;
  }

  .covered-tag {
    flex-shrink: 0;
    font-family: var(--sans);
    font-size: var(--text-md);
    color: var(--default-fg-subdued);
  }

  /* Layout (flex, gap, baseline, control heights) comes from .field-row in
     app.css; this rule only sets the form off the rows above it. */
  .add-form {
    margin-top: var(--space-2);
  }

  .add-form input {
    flex: 1;
    min-width: 0;
  }

  .browse {
    display: inline-flex;
    align-items: center;
    white-space: nowrap;
  }
</style>
