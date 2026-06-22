<script lang="ts">
  // The persistent header. It folds the old Overview into one strip: app name,
  // the config path (muted mono), an issues pill that opens a floating tray, and
  // the Generate button with idle / working / result states. The issues tray is
  // the one source of truth for problems; clicking a row scrolls to it.
  import { store, type Issue } from './store.svelte'
  import Dot from './lib/Dot.svelte'

  const issues = $derived(store.issues)
  const issueCount = $derived(issues.length)
  const worstTone = $derived<'error' | 'warning'>(
    issues.some((issue) => issue.severity === 'error') ? 'error' : 'warning',
  )

  const result = $derived(store.generateResult)
  const generateLabel = $derived.by(() => {
    if (store.busy) return 'Working…'
    if (result) {
      const parts: string[] = []
      if (result.written) parts.push(`${result.written} written`)
      if (result.removed) parts.push(`${result.removed} removed`)
      if (result.linked) parts.push(`${result.linked} linked`)
      if (result.unlinked) parts.push(`${result.unlinked} unlinked`)
      return parts.length ? `Done · ${parts.join(', ')}` : 'No changes'
    }
    return 'Generate'
  })

  function goTo(issue: Issue) {
    store.goToIssue(issue)
  }
</script>

<header class="topbar">
  <div class="identity">
    <span class="brand">Agentplan</span>
    {#if store.configPath}
      <span class="path" title={store.configPath}>{store.configPath}</span>
    {/if}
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

    <button
      type="button"
      class="generate"
      class:result={result !== null && !store.busy}
      disabled={store.busy}
      onclick={() => store.generate()}
    >
      {generateLabel}
    </button>
  </div>
</header>

<style>
  .topbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 1rem;
    padding: 0.55rem 1rem;
    background: var(--bg-raised);
    border-bottom: 1px solid var(--border);
  }

  .identity {
    display: flex;
    align-items: baseline;
    gap: 0.7rem;
    min-width: 0;
  }

  .brand {
    font-weight: 700;
    font-size: 1rem;
  }

  .path {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--text-muted);
    font-family: var(--mono);
    font-size: 0.82em;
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
    border: 1px solid var(--border);
    border-radius: 999px;
    background: var(--bg);
    color: var(--text);
    font: inherit;
    font-weight: 600;
    font-size: 0.82em;
    cursor: pointer;
  }

  .issues-pill:hover:not(:disabled) {
    background: var(--hover);
  }

  .issues-pill.none {
    color: var(--text-muted);
    cursor: default;
  }

  .tray {
    position: absolute;
    top: calc(100% + 0.5rem);
    right: 0;
    width: min(26rem, 80vw);
    max-height: 24rem;
    overflow-y: auto;
    background: var(--bg-raised);
    border: 1px solid var(--border-strong);
    border-radius: var(--radius);
    box-shadow: 0 12px 30px rgb(0 0 0 / 0.22);
    z-index: 40;
  }

  .tray-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 0.5rem 0.75rem;
    border-bottom: 1px solid var(--border);
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    font-size: 0.74em;
    color: var(--text-muted);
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
    background: var(--hover);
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
    color: var(--text-faint);
  }

  .issue-message {
    color: var(--text-muted);
    font-size: 0.88em;
    line-height: 1.4;
  }

  .generate {
    padding: 0.35rem 0.95rem;
    border: 1px solid transparent;
    border-radius: 7px;
    background: var(--accent);
    color: white;
    font: inherit;
    font-weight: 600;
    cursor: pointer;
    white-space: nowrap;
  }

  .generate:hover:not(:disabled) {
    background: color-mix(in srgb, var(--accent) 85%, black);
  }

  .generate:disabled {
    opacity: 0.65;
    cursor: default;
  }

  .generate.result {
    background: var(--on);
  }
</style>
