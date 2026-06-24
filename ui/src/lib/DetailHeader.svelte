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
  //   Identity row:  title  [eyebrow]  [provenance]
  //   Action bar:    [status]  [actions]  ............  [dangerAction]
  //
  // The status (the Switch plus its on/off label) leads the bar: it is the entity's
  // primary state and the control most reached for, so it anchors the left rather
  // than floating. Benign actions follow it. A flexible gap then isolates the
  // destructive verb on the far right, so it never sits adjacent to a benign one and
  // proximity never invites a misclick. Provenance reads inline with the name, part
  // of the identity, not orphaned on a far rail.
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
    {#if status}
      <div class="status">{@render status()}</div>
    {/if}
    {#if actions}
      <div class="actions">{@render actions()}</div>
    {/if}
    <!-- The destructive verb is pushed to the far right by flexible space, so it
         never sits adjacent to the status or a benign action. -->
    {#if dangerAction}
      <div class="danger-action">{@render dangerAction()}</div>
    {/if}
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

  /* Inline with the name and its eyebrow tags, part of the identity cluster, not
     pushed to a far rail where a bare pip reads as an orphaned artifact. */
  .provenance {
    display: flex;
    align-items: center;
    gap: var(--space-1);
    flex-shrink: 0;
  }

  /* Order left to right: status, benign actions, flexible gap, dangerAction. The
     status leads as the primary control; the destructive verb is pushed to the far
     right by the danger-action's auto margin so it is never adjacent to a benign
     one. */
  .action-bar {
    display: flex;
    align-items: center;
    gap: var(--space-2);
  }

  /* The status line (the Switch plus its on/off label) leads the bar: the entity's
     primary state and the control reached for most. */
  .status {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    color: var(--default-fg-muted);
    font-size: var(--text-md);
  }

  .actions {
    display: flex;
    align-items: center;
    gap: var(--space-2);
  }

  /* Pushed to the far right by the flexible margin, isolated from the status and
     any benign action so a destructive click is never a slip. */
  .danger-action {
    margin-left: auto;
    display: flex;
    align-items: center;
  }
</style>
