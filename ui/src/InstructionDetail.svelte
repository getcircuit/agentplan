<script lang="ts">
  // The detail panel for one selected instruction pattern: a DetailHeader (the
  // absolute pattern path as the title, its resolution Badge as the eyebrow,
  // provenance, a Copy of the pattern path as the benign action, and Remove as
  // the danger action for a user pattern) over the body. The body is the files
  // this pattern matches: each file's absolute path, a `covered` tag when an
  // earlier pattern already claimed it, a per-file Copy, and the read-only
  // content it contributes. A literal that resolves to itself suppresses its
  // per-file Copy (the file equals the pattern, whose own Copy already covers
  // it). A pattern that resolves to nothing shows its verdict and no file list.
  import { store } from './store.svelte'
  import DetailHeader from './lib/DetailHeader.svelte'
  import Badge from './lib/Badge.svelte'
  import Provenance from './lib/Provenance.svelte'
  import CopyButton from './lib/CopyButton.svelte'
  import type { Source } from './types'

  let {
    source,
    abs,
    inherited,
  }: {
    source: Source
    abs: (p: string) => string
    inherited: boolean
  } = $props()

  const resolution = $derived(source.match?.resolution ?? 'not-found')
  const count = $derived(source.match?.files.length ?? 0)
  const files = $derived(source.match?.files ?? [])
  const matched = $derived(source.match?.matched ?? [])
  const excluded = $derived(source.match?.excluded ?? [])
</script>

<DetailHeader title={abs(source.path)}>
  {#snippet eyebrow()}
    {#if resolution === 'files'}
      <Badge role="count" title="Files this pattern contributes to its instruction output">
        {count} file{count === 1 ? '' : 's'}
      </Badge>
    {:else if resolution === 'covered'}
      <Badge role="quiet" title="Matches files already contributed by an earlier pattern">
        covered
      </Badge>
    {:else if resolution === 'excluded'}
      <Badge role="quiet" title="An instruction exclusion skips these files">
        excluded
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

  {#snippet provenance()}
    <Provenance {inherited} overridden={!inherited} label={true} />
  {/snippet}

  {#snippet actions()}
    <CopyButton value={abs(source.path)} label={`Copy pattern ${abs(source.path)}`} />
  {/snippet}

  {#snippet dangerAction()}
    {#if !inherited}
      <button
        type="button"
        class="btn normal danger"
        onclick={() => store.removeInstructionSource(source.path, source.harnesses)}
      >
        Remove
      </button>
    {/if}
  {/snippet}
</DetailHeader>

<div class="body">
  {#if source.harnesses}
    <p class="muted">
      {#if store.config?.atHome}
        Feeds only the {source.harnesses.join(', ')} user-level instruction files.
      {:else}
        Feeds only the {source.harnesses.join(', ')} instruction files, not AGENTS.md.
      {/if}
    </p>
  {/if}
  {#if matched.length === 0}
    <p class="muted">This pattern contributes no content right now.</p>
  {:else}
    <ol class="files">
      {#each matched as file (file)}
        {@const contributes = files.includes(file)}
        {@const content = source.match?.contents?.[file] ?? ''}
        {@const isPatternItself = abs(file) === abs(source.path)}
        <li class="file" class:covered={!contributes}>
          <div class="file-head">
            <span class="file-path">{abs(file)}</span>
            {#if excluded.includes(file)}
              <span class="covered-tag" title="Skipped by an instruction exclusion">
                excluded
              </span>
            {:else if !contributes}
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
  {/if}
</div>

<style>
  .body {
    margin-top: var(--space-3);
  }

  .muted {
    margin: 0;
    color: var(--default-fg-muted);
    font-size: var(--text-md);
  }

  .files {
    margin: 0;
    padding: 0;
    list-style: none;
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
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

  .file-content {
    margin: var(--space-1) 0 0;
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
</style>
