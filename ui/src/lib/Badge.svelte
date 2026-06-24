<script lang="ts">
  // The tag-role system. Every tag communicates exactly ONE axis, and each axis
  // gets ONE treatment, so a row can carry several tags that read apart at a
  // glance. The TEXT carries the within-axis distinction; the role carries the
  // weight. Roles, and the axis each serves:
  //
  //   quiet       Metadata: a neutral fact about what something IS. Borderless,
  //               faint, never competes. Materialization (linked/proxied/not
  //               built), transport (local/remote), detection (detected/not
  //               detected), OAuth, the no-rule/default fallback, the "covered"
  //               resolution, suppressed, and the skillset-member relationship
  //               states (via this set / your override / more specific) are all
  //               this one weight. This is the default role.
  //   count       Resolution: how a declaration resolved, as a neutral count
  //               pill ("N files"). A filled neutral chip, not loud, not red.
  //   warn        Soft issue: a warning, not an error (matches nothing, stale).
  //               Amber.
  //   danger      Failure: the ONLY red. A real failure (file not found, drift,
  //               not found). Reserved strictly for failures.
  //   new         Pending preview, addition: a pending change about to be applied
  //               (an MCP secret being added). A brand-outlined tag.
  //   willRemove  Pending preview, removal: a pending deletion about to be
  //               applied (an MCP secret being removed). A danger-outlined tag.
  //
  // `new`/`willRemove` are the only place an accent survives, and they now mean
  // exactly one thing: a pending change preview, distinct from settled metadata.
  // `title` carries a hover definition (e.g. what `linked` vs `proxied` means).
  import type { Snippet } from 'svelte'

  type Role = 'quiet' | 'count' | 'warn' | 'danger' | 'new' | 'willRemove'

  let {
    role = 'quiet',
    title,
    children,
  }: { role?: Role; title?: string; children: Snippet } = $props()
</script>

<span
  class="badge"
  class:count={role === 'count'}
  class:warn={role === 'warn'}
  class:danger={role === 'danger'}
  class:new={role === 'new'}
  class:will-remove={role === 'willRemove'}
  {title}
>
  {@render children()}
</span>

<style>
  /* Metadata (the default): no fill, no border, low contrast, so it reads as a
     quiet aside rather than a state. Every metadata tag is exactly this weight. */
  .badge {
    display: inline-flex;
    align-items: center;
    padding: var(--space-0) var(--space-0);
    border-radius: var(--radius-xs);
    background: transparent;
    color: var(--default-fg-subdued);
    font-size: var(--text-sm);
    font-weight: 400;
    letter-spacing: 0.01em;
    white-space: nowrap;
  }

  /* Resolution count: a neutral filled pill, the loudest neutral, but still not a
     state and never colored. */
  .badge.count {
    padding-inline: var(--space-2);
    background: color-mix(in srgb, var(--default-fg-emphasis) 8%, transparent);
    color: var(--default-fg-muted);
    font-weight: 500;
  }

  /* Text uses the fg-emphasis role (tuned for legibility on the pale fill), not
     the bg-emphasis fill color, which fails AA as text. */
  .badge.warn {
    padding-inline: var(--space-2);
    background: color-mix(in srgb, var(--warning-bg-emphasis) 18%, transparent);
    color: var(--warning-fg-emphasis);
    font-weight: 500;
  }

  .badge.danger {
    padding-inline: var(--space-2);
    background: color-mix(in srgb, var(--critical-bg-emphasis) 16%, transparent);
    color: var(--critical-fg-emphasis);
    font-weight: 500;
  }

  /* Pending addition: a brand outline, so it reads as an incoming change rather
     than a settled fact. */
  .badge.new {
    padding-inline: var(--space-2);
    border: 1px solid var(--brand-border-neutral);
    color: var(--brand-fg-emphasis);
    font-weight: 500;
  }

  /* Pending removal: a danger outline, the mirror of `new`. Outlined, not filled,
     so it stays a preview and never reads as a hard failure. */
  .badge.will-remove {
    padding-inline: var(--space-2);
    border: 1px solid var(--critical-border-neutral);
    color: var(--critical-fg-emphasis);
    font-weight: 500;
  }
</style>
