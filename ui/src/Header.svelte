<script lang="ts">
  // The persistent header. The config path is the primary title (the most
  // important orientation fact), with the "Agentplan" brand demoted to small
  // muted context beside it. An issues pill opens a floating tray; clicking a
  // row scrolls to it. Edits auto-apply, so the right side carries only the
  // issues pill; the destructive Reset changes control lives quietly in the
  // sidebar footer, not here.
  import { store, type Issue } from './store.svelte'
  import Dot from './lib/Dot.svelte'

  const issues = $derived(store.issues)
  const issueCount = $derived(issues.length)
  const worstTone = $derived<'error' | 'warning'>(
    issues.some((issue) => issue.severity === 'error') ? 'error' : 'warning',
  )

  // The config path, split so the trailing segments read as the primary title
  // and the leading directory reads as quiet context.
  const pathParts = $derived.by(() => {
    const full = store.configPath
    if (!full) return { dir: '', name: '' }
    const slash = full.lastIndexOf('/')
    if (slash === -1) return { dir: '', name: full }
    return { dir: full.slice(0, slash + 1), name: full.slice(slash + 1) }
  })

  function goTo(issue: Issue) {
    store.goToIssue(issue)
  }
</script>

<header class="topbar">
  <div class="identity">
    {#if store.configPath}
      <span class="repo" title={store.configPath}>
        <span class="repo-dir">{pathParts.dir}</span><span class="repo-name">{pathParts.name}</span>
      </span>
    {:else}
      <span class="repo-name">Agentplan</span>
    {/if}
    <span class="brand">Agentplan</span>
  </div>

  <div class="actions">
    <div class="issues">
      <button
        type="button"
        class="issues-pill"
        class:none={issueCount === 0}
        aria-expanded={store.trayOpen}
        aria-haspopup="true"
        disabled={issueCount === 0}
        onclick={() => store.toggleTray()}
      >
        {#if issueCount > 0}
          <Dot tone={worstTone} />
        {/if}
        <span>{issueCount === 0 ? 'No issues' : `${issueCount} issue${issueCount === 1 ? '' : 's'}`}</span>
      </button>

      {#if store.trayOpen && issueCount > 0}
        <div class="tray" role="dialog" aria-label="Issues">
          <div class="tray-head">
            <span>Issues</span>
            <button
              type="button"
              class="tray-close"
              aria-label="Close issues"
              onclick={() => store.closeTray()}>×</button
            >
          </div>
          <ul class="tray-list">
            {#each issues as issue (issue.id)}
              <li>
                <button type="button" class="issue" onclick={() => goTo(issue)}>
                  <span class="issue-top">
                    <Dot tone={issue.severity} />
                    <span class="issue-entity">{issue.entity}</span>
                    <span class="issue-section">{issue.section}</span>
                  </span>
                  <span class="issue-message">{issue.message}</span>
                </button>
              </li>
            {/each}
          </ul>
        </div>
      {/if}
    </div>
  </div>
</header>

<style>
  .topbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 1rem;
    padding: 0.55rem 1rem;
    background: var(--default-bg-surface);
    border-bottom: 1px solid var(--default-border-subdued);
  }

  /* The config path is the primary orientation fact, so it is the title; the
     brand is demoted to small muted context beside it. */
  .identity {
    display: flex;
    align-items: baseline;
    gap: 0.6rem;
    min-width: 0;
  }

  .repo {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    min-width: 0;
    font-family: var(--mono);
    font-size: 0.92rem;
  }

  .repo-dir {
    color: var(--default-fg-subdued);
  }

  .repo-name {
    color: var(--default-fg-emphasis);
    font-weight: 600;
  }

  .brand {
    flex-shrink: 0;
    color: var(--default-fg-subdued);
    font-weight: 500;
    font-size: 0.74em;
    text-transform: uppercase;
    letter-spacing: 0.06em;
  }

  .actions {
    display: flex;
    align-items: center;
    gap: 0.7rem;
    flex-shrink: 0;
  }

  .issues {
    position: relative;
  }

  .issues-pill {
    display: inline-flex;
    align-items: center;
    gap: 0.4rem;
    padding: 0.28rem 0.7rem;
    border: 1px solid var(--default-border-subdued);
    border-radius: 999px;
    background: var(--default-bg-canvas);
    color: var(--default-fg-emphasis);
    font: inherit;
    font-weight: 600;
    font-size: 0.82em;
    cursor: pointer;
  }

  .issues-pill:hover:not(:disabled) {
    background: var(--default-bg-hover);
  }

  .issues-pill.none {
    color: var(--default-fg-muted);
    cursor: default;
  }

  .tray {
    position: absolute;
    top: calc(100% + 0.5rem);
    right: 0;
    width: min(26rem, 80vw);
    max-height: 24rem;
    overflow-y: auto;
    background: var(--default-bg-surface);
    border: 1px solid var(--default-border-neutral);
    border-radius: var(--radius-md);
    box-shadow: 0 12px 30px rgb(0 0 0 / 0.22);
    z-index: 40;
  }

  .tray-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 0.5rem 0.75rem;
    border-bottom: 1px solid var(--default-border-subdued);
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    font-size: 0.74em;
    color: var(--default-fg-muted);
  }

  .tray-close {
    border: none;
    background: transparent;
    color: inherit;
    font-size: 1.1rem;
    line-height: 1;
    cursor: pointer;
  }

  .tray-list {
    list-style: none;
    margin: 0;
    padding: 0.3rem;
  }

  .issue {
    display: flex;
    flex-direction: column;
    gap: 0.2rem;
    width: 100%;
    padding: 0.5rem 0.6rem;
    border: none;
    border-radius: 6px;
    background: transparent;
    color: inherit;
    font: inherit;
    text-align: left;
    cursor: pointer;
  }

  .issue:hover {
    background: var(--default-bg-hover);
  }

  .issue-top {
    display: flex;
    align-items: center;
    gap: 0.4rem;
  }

  .issue-entity {
    font-weight: 600;
  }

  .issue-section {
    margin-left: auto;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    font-size: 0.72em;
    color: var(--default-fg-subdued);
  }

  .issue-message {
    color: var(--default-fg-muted);
    font-size: 0.88em;
    line-height: 1.4;
  }
</style>
