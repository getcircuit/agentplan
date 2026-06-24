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
  //   inherited   Provenance: this entity comes from the base config and is not
  //               editable here. Renders the lock glyph, subdued; pass children
  //               (the word "inherited") where there is horizontal room, or none
  //               for an icon-only marker that carries meaning through `title`.
  //   yours       Provenance: this entity is user-owned (overridden). Renders the
  //               accent pip, no text.
  //
  // `new`/`willRemove` are the only place an accent survives among status tags,
  // and they now mean exactly one thing: a pending change preview, distinct from
  // settled metadata. Provenance is a badge too: `inherited` is the lock,
  // `yours` is the pip, so status is one family rather than a separate marker.
  // `title` carries a hover definition (e.g. what `linked` vs `proxied` means, or
  // why a row is locked).
  import type { Snippet } from 'svelte'

  type Role =
    | 'quiet'
    | 'count'
    | 'warn'
    | 'danger'
    | 'new'
    | 'willRemove'
    | 'inherited'
    | 'yours'

  let {
    role = 'quiet',
    title,
    children,
  }: { role?: Role; title?: string; children?: Snippet } = $props()
</script>

{#if role === 'inherited'}
  <span class="badge inherited" {title}>
    <svg
      class="lock"
      viewBox="0 0 16 16"
      width="11"
      height="11"
      aria-hidden="true"
      focusable="false"
      role="img"
      aria-label={title}
    >
      <title>{title}</title>
      <path
        fill="currentColor"
        d="M8 1a3.2 3.2 0 0 0-3.2 3.2V6h-.3A1.5 1.5 0 0 0 3 7.5v5A1.5 1.5 0 0 0 4.5 14h7a1.5 1.5 0 0 0 1.5-1.5v-5A1.5 1.5 0 0 0 11.5 6h-.3V4.2A3.2 3.2 0 0 0 8 1Zm1.9 5H6.1V4.2a1.9 1.9 0 0 1 3.8 0V6Z"
      />
    </svg>
    {#if children}{@render children()}{/if}
  </span>
{:else if role === 'yours'}
  <span class="badge yours" {title} aria-label={children ? undefined : title}>
    <span class="pip" aria-hidden="true"></span>
    {#if children}{@render children()}{/if}
  </span>
{:else}
  <span
    class="badge"
    class:count={role === 'count'}
    class:warn={role === 'warn'}
    class:danger={role === 'danger'}
    class:new={role === 'new'}
    class:will-remove={role === 'willRemove'}
    {title}
  >
    {@render children?.()}
  </span>
{/if}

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

  /* Inherited provenance: the lock glyph, subdued. Provenance is too important to
     be near-invisible, so the gap and label sit at the same subdued contrast as
     the lock. When children are present (the word "inherited") they pair with the
     lock; an icon-only marker carries meaning through its title. */
  .badge.inherited {
    gap: var(--space-1);
    padding: 0;
    color: var(--default-fg-subdued);
  }

  .lock {
    flex-shrink: 0;
    /* Provenance is too important to be near-invisible: muted, not faint. */
    color: var(--default-fg-muted);
  }

  /* User-owned provenance: a filled accent pip, distinct from the inherited lock.
     Bare in a tight list row; paired with the word "yours" where there is room (a
     detail header), mirroring how the inherited lock pairs with "inherited". */
  .badge.yours {
    gap: var(--space-1);
    padding: 0;
    color: var(--default-fg-muted);
  }

  .badge.yours .pip {
    flex-shrink: 0;
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--brand-bg-emphasis);
  }
</style>
