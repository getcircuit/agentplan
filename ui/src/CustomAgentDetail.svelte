<script lang="ts">
  // The detail panel for one selected canonical agent: a DetailHeader (the agent
  // name as the title) over the body. The body opens with the agent's description
  // and source file, then lists every harness's verdict, one row each, with a
  // status Badge (written / skipped / conflict / not detected / disabled). A
  // `written` row also shows the materialized file path. Read-only: the agent is
  // edited in its source file, not here.
  import { store, anchorFor } from './store.svelte'
  import DetailHeader from './lib/DetailHeader.svelte'
  import Badge from './lib/Badge.svelte'
  import { scrollToOnPending } from './lib/attachments'
  import { statusBadge } from './custom-agents'
  import type { CustomAgent } from './types'

  let { agent }: { agent: CustomAgent } = $props()

  // Navigating to a custom-agents issue selects this agent; the detail carries
  // the scroll-to/flash anchor so the selection reveals and flashes, matching
  // SkillDetail. Selection drives the detail, so revealing the detail reveals
  // the agent.
  const anchor = $derived(anchorFor('custom-agents', agent.name))
</script>

<div
  id={anchor}
  {@attach scrollToOnPending(store.pendingScrollAnchor === anchor, () => store.clearPendingScroll())}
>
  <DetailHeader title={agent.name} />

  <div class="body">
    <p class="description">{agent.description}</p>

    <dl class="facts">
      <dt>Source</dt>
      <dd class="mono">{agent.sourcePath}</dd>
    </dl>

    <section class="harnesses">
      <h3>Harnesses</h3>
      {#if agent.harnesses.length === 0}
        <p class="verdict">No harness surfaces apply to this agent.</p>
      {:else}
        <ul class="harness-list">
          {#each agent.harnesses as harness (harness.surfaceId)}
            {@const badge = statusBadge(harness.status)}
            <li class="harness-row">
              <span class="harness-name">{harness.label}</span>
              <Badge role={badge.role} title={badge.title}>{badge.label}</Badge>
              {#if harness.artifactPath}
                <span class="artifact mono">{harness.artifactPath}</span>
              {/if}
            </li>
          {/each}
        </ul>
      {/if}
    </section>
  </div>
</div>

<style>
  .body {
    display: flex;
    flex-direction: column;
    gap: var(--space-4);
    margin-top: var(--space-3);
  }

  .description {
    margin: 0;
    color: var(--default-fg-muted);
    font-size: var(--text-md);
    line-height: 1.5;
  }

  /* The two-column term/value definition grid the other detail panels share. */
  .facts {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr);
    gap: var(--space-1) var(--space-3);
    margin: 0;
    font-size: var(--text-md);
  }

  .facts dt {
    color: var(--default-fg-subdued);
  }

  .facts dd {
    margin: 0;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    color: var(--default-fg-muted);
  }

  .mono {
    font-family: var(--mono);
    font-size: var(--text-sm);
  }

  .harnesses {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
  }

  h3 {
    margin: 0;
    font-size: var(--text-md);
    font-weight: 500;
    color: var(--default-fg-emphasis);
  }

  .verdict {
    margin: 0;
    color: var(--default-fg-muted);
    font-size: var(--text-md);
  }

  .harness-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: var(--space-1);
  }

  /* Identity left, status badge, then the materialized path. The path takes the
     remaining width and ellipsizes so a long path never breaks the row rail. */
  .harness-row {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    padding: var(--space-1) 0;
  }

  .harness-name {
    flex-shrink: 0;
    font-weight: 500;
    font-size: var(--text-md);
  }

  .artifact {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--default-fg-subdued);
  }
</style>
