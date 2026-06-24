<script lang="ts">
  // The top of a master-detail detail panel, encoding the grammar "identity,
  // then what you can do, then why": an identity row names the selection, and an
  // action bar directly below it carries the things you can do to it. A bottom
  // rule separates the header from the body, so the reader scans top down.
  //
  // This lays out the controls the caller passes; it never invents buttons. The
  // consumer hands in real `.btn` / Badge / Switch elements through the snippets,
  // and this component only decides where they sit:
  //
  //   Identity row:  title  [eyebrow]  ............................  [provenance]
  //   Action bar:    [actions]  ............  [dangerAction]  [status]
  //
  // The flexible gap before `dangerAction` keeps a destructive verb from ever
  // sitting adjacent to a benign one, so proximity never invites a misclick. The
  // status snippet (the Switch plus its on/off label) reads last, on the far
  // right, because it is state to read rather than an action to take.
  import type { Snippet } from 'svelte'

  let {
    title,
    eyebrow,
    provenance,
    actions,
    dangerAction,
    status,
  }: {
    title: string
    eyebrow?: Snippet
    provenance?: Snippet
    actions?: Snippet
    dangerAction?: Snippet
    status?: Snippet
  } = $props()
</script>

<header class="detail-header">
  <div class="identity">
    <span class="title">{title}</span>
    {#if eyebrow}
      <span class="eyebrow">{@render eyebrow()}</span>
    {/if}
    {#if provenance}
      <span class="provenance">{@render provenance()}</span>
    {/if}
  </div>

  <div class="action-bar">
    {#if actions}
      <div class="actions">{@render actions()}</div>
    {/if}
    <!-- The right cluster: a destructive verb and the status line, pushed off
         the benign actions by flexible space so the two never sit adjacent. -->
    <div class="right">
      {#if dangerAction}
        <div class="danger-action">{@render dangerAction()}</div>
      {/if}
      {#if status}
        <div class="status">{@render status()}</div>
      {/if}
    </div>
  </div>
</header>

<style>
  .detail-header {
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
    padding-bottom: var(--space-3);
    /* The rule that splits header from body: the neutral hairline, the standard
       inner separator the rest of the dashboard uses for structural division. */
    border-bottom: 1px solid var(--default-border-neutral);
  }

  /* Identity reads left to right: name and its eyebrow tags on the left,
     provenance pushed to the right rail so the lock/pip lands consistently. */
  .identity {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    min-width: 0;
  }

  .title {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    /* A name is 500 at body size, per the Weight principle. */
    font-weight: 500;
    color: var(--default-fg-emphasis);
  }

  .eyebrow {
    display: flex;
    align-items: center;
    gap: var(--space-1);
    flex-shrink: 0;
  }

  /* Pushed to the right rail; the flexible margin is the structural whitespace
     between identity-left and provenance-right. */
  .provenance {
    margin-left: auto;
    display: flex;
    align-items: center;
    gap: var(--space-1);
    flex-shrink: 0;
  }

  /* Order left to right: actions, flexible gap, dangerAction, status. The benign
     actions own the left; the right cluster takes the flexible margin so a
     destructive verb is never adjacent to a benign one. */
  .action-bar {
    display: flex;
    align-items: center;
    gap: var(--space-2);
  }

  .actions {
    display: flex;
    align-items: center;
    gap: var(--space-2);
  }

  /* margin-left: auto is the flexible gap that sets the right cluster apart from
     the benign actions; with no actions present it simply pins the cluster
     right. The dangerAction precedes the status here, so a destructive verb
     reads before the status line and away from the benign actions. */
  .right {
    margin-left: auto;
    display: flex;
    align-items: center;
    gap: var(--space-2);
  }

  .danger-action {
    display: flex;
    align-items: center;
  }

  /* The status line (the Switch plus its on/off label) sits last, on the far
     right: state to read, not an action to take. */
  .status {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    color: var(--default-fg-muted);
    font-size: var(--text-md);
  }
</style>
