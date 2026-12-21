<script lang="ts">
  // The Instructions working column, now master-detail: a scannable list of
  // selectable pattern rows on the left, and a detail panel on the right that
  // opens for the selected pattern and reads the content it contributes. Every
  // declared instruction pattern is shown, inherited and user, in compose order.
  // Each row carries its provenance (lock when inherited) and a resolve badge
  // from `match`:
  //   - resolves to files  -> `count` pill `N files`
  //   - covered            -> quiet `covered`: a glob whose matches were already
  //                           contributed by an earlier pattern (redundant, not
  //                           dead, NOT an error)
  //   - glob, no match     -> amber `matches nothing` (a warning)
  //   - literal, no file   -> red `file not found` (the only real failure here)
  // Selecting a pattern opens its detail: the files it matches, each with its
  // absolute path, a `covered` tag when an earlier pattern already claimed it, a
  // per-file Copy, and the read-only content it contributes. The composed
  // Each output is the concatenation of its selected contributed files. Copy and Remove
  // live in the detail; the "Add pattern" form stays at the bottom of the list.
  import { store } from './store.svelte'
  import PaneHeader from './lib/PaneHeader.svelte'
  import MasterDetail from './lib/MasterDetail.svelte'
  import InstructionRow from './InstructionRow.svelte'
  import InstructionDetail from './InstructionDetail.svelte'
  import { autofocus } from './lib/attachments'

  const config = $derived(store.config)
  const sources = $derived(config?.sources.instructions ?? [])

  const selectedPath = $derived(store.selectedId('instructions'))
  const selectedSource = $derived(
    sources.find((source) => (source.key ?? source.path) === selectedPath) ?? null,
  )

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
</script>

{#if config}
  <PaneHeader
    title="Instruction patterns"
    description={config.atHome
      ? "Instruction outputs are assembled from these patterns in order. Sources without harnesses feed every agent's user-level instruction file, such as ~/.codex/AGENTS.md; sources with harnesses feed only those agents' files."
      : "Instruction outputs are assembled from these patterns in order. Sources without harnesses feed AGENTS.md; sources with harnesses feed only those harnesses' own instruction files."}
  />

  <MasterDetail selected={selectedSource != null} onBack={() => store.clearSelection('instructions')}>
    {#snippet list()}
      {#if sources.length === 0}
        <div class="placeholder">
          <p>
            No instruction patterns declared. Add a glob or path to compose
            {config.atHome ? "each agent's user-level instruction file" : 'AGENTS.md'}
            from your own markdown.
          </p>
        </div>
      {:else}
        <div class="rows">
          {#each sources as source (source.key ?? source.path)}
            <InstructionRow
              {source}
              {abs}
              inherited={source.provenance === 'inherited'}
              selected={(source.key ?? source.path) === selectedPath}
              onSelect={() => store.selectItem('instructions', source.key ?? source.path)}
            />
          {/each}
        </div>
      {/if}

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
          class="btn normal browse"
          onclick={browse}
          disabled={picking}
          title="Pick a file on disk"
        >
          Browse
        </button>
        <button type="submit" class="btn lead" disabled={!newPattern.trim()}>Add</button>
      </form>
    {/snippet}

    {#snippet detail()}
      {#if selectedSource}
        <InstructionDetail
          source={selectedSource}
          {abs}
          inherited={selectedSource.provenance === 'inherited'}
        />
      {/if}
    {/snippet}

    {#snippet empty()}
      <p>Select a pattern to read the content it contributes.</p>
    {/snippet}
  </MasterDetail>
{/if}

<style>
  .rows {
    display: flex;
    flex-direction: column;
    gap: var(--space-0);
  }

  /* Layout (flex, gap, baseline, control heights) comes from .field-row in
     app.css; this rule only sets the form off the rows above it. */
  .add-form {
    margin-top: var(--space-3);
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
