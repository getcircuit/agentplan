<script lang="ts">
  // The master-detail layout shell: a scannable `list` on the left and a `detail`
  // panel on the right that opens only for the selected item. When nothing is
  // selected the detail column shows an educative `empty` placeholder instead, so
  // the reader always knows what the right column is for. The section rail (the
  // existing Sidebar) sits OUTSIDE this shell; this component owns only the two
  // inner columns.
  //
  // Selection is the caller's: it passes `selected` (read from the store's
  // per-section selection) and the snippets. This component renders structure,
  // never selection state, so it stays a pure layout primitive the panes adopt.
  //
  // Layout: side by side when there is room, the list taking the free space (so
  // long paths and names stay readable) and the detail a fixed-width column the
  // reader can drag wider or narrower. That width is one preference for the whole
  // dashboard, persisted to localStorage, so it survives reloads and pane switches.
  // The shell is its own container, so when it gets too narrow for a readable list
  // AND the detail to coexist, it collapses to ONE column: the list when nothing is
  // selected, the detail (with a Back affordance) when something is. `onBack` is the
  // deselect the Back button calls; it exists only in the collapsed layout.
  import type { Snippet } from 'svelte'

  let {
    selected,
    list,
    detail,
    empty,
    onBack,
  }: {
    selected: boolean
    list: Snippet
    detail?: Snippet
    empty?: Snippet
    onBack?: () => void
  } = $props()

  // The detail width is a user preference in rem, shared across panes and persisted
  // under one key. Clamped to a sane band so a drag can never crush the list or let
  // the detail swallow the window.
  const STORAGE_KEY = 'agentplan:detail-width'
  const MIN_REM = 18
  const MAX_REM = 34
  const DEFAULT_REM = 25

  const clamp = (rem: number) => Math.min(MAX_REM, Math.max(MIN_REM, rem))

  function loadWidth(): number {
    try {
      const stored = Number.parseFloat(localStorage.getItem(STORAGE_KEY) ?? '')
      if (Number.isFinite(stored)) return clamp(stored)
    } catch {
      // localStorage can throw in locked-down contexts; fall back to the default.
    }
    return DEFAULT_REM
  }

  function saveWidth(rem: number) {
    try {
      localStorage.setItem(STORAGE_KEY, String(rem))
    } catch {
      // Persistence is best-effort; a failure just means it is not remembered.
    }
  }

  let widthRem = $state(loadWidth())
  let dragging = $state(false)
  let shell = $state<HTMLElement>()

  // The detail is the right column, so its width is the distance from the pointer
  // to the shell's right edge. Updating only a CSS custom property keeps the drag
  // cheap (the grid reflows, but no JS reads layout per frame beyond this rect).
  function onPointerDown(event: PointerEvent) {
    dragging = true
    ;(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
    event.preventDefault()
  }

  function onPointerMove(event: PointerEvent) {
    if (!dragging || !shell) return
    const rect = shell.getBoundingClientRect()
    widthRem = clamp((rect.right - event.clientX) / 16)
  }

  // Ends a drag from any path. Kept separate so pointerup, pointercancel, and
  // lostpointercapture all route here: if dragging only cleared on pointerup, a
  // cancelled or lost pointer would leave `dragging` stuck true, freezing the
  // resize cursor across the whole pane.
  function stopDrag() {
    if (!dragging) return
    dragging = false
    saveWidth(widthRem)
  }

  function onPointerUp(event: PointerEvent) {
    try {
      ;(event.currentTarget as HTMLElement).releasePointerCapture(event.pointerId)
    } catch {
      // The pointer may already be released; ignore.
    }
    stopDrag()
  }

  // Keyboard resize: Left widens the detail (it grows leftward), Right narrows it.
  function onKeydown(event: KeyboardEvent) {
    if (event.key === 'ArrowLeft') {
      widthRem = clamp(widthRem + 1)
    } else if (event.key === 'ArrowRight') {
      widthRem = clamp(widthRem - 1)
    } else {
      return
    }
    event.preventDefault()
    saveWidth(widthRem)
  }
</script>

<!-- The shell is the query container; the grid is a descendant so the container
     query can restyle its columns (a container query cannot style the container
     element itself). -->
<div class="md-shell" bind:this={shell} style="--detail-width: {widthRem}rem">
  <div class="master-detail" class:has-selection={selected} class:dragging>
    <div class="list">{@render list()}</div>
    <div class="detail">
      {#if onBack}
        <button type="button" class="btn muted back" onclick={onBack}>
          <span aria-hidden="true">‹</span> Back to list
        </button>
      {/if}
      {#if selected}
        {@render detail?.()}
      {:else}
        <div class="placeholder">
          {#if empty}
            {@render empty()}
          {:else}
            Select an item to see details.
          {/if}
        </div>
      {/if}
    </div>
    <!-- The drag handle sits on the gap between the columns. A focusable separator
         (the standard splitter pattern): pointer drag resizes, and Left/Right
         arrows nudge it by 1rem. A focusable role="separator" with aria-valuenow IS
         interactive per the WAI-ARIA window-splitter pattern; Svelte's a11y lint
         does not list separator as interactive, so the two rules are suppressed. -->
    <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
    <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
    <div
      class="resizer"
      class:dragging
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize the detail panel"
      aria-valuemin={MIN_REM}
      aria-valuemax={MAX_REM}
      aria-valuenow={Math.round(widthRem)}
      tabindex="0"
      onpointerdown={onPointerDown}
      onpointermove={onPointerMove}
      onpointerup={onPointerUp}
      onpointercancel={onPointerUp}
      onlostpointercapture={stopDrag}
      onkeydown={onKeydown}
    ></div>
  </div>
</div>

<style>
  /* The shell carries container-type so the grid below it responds to the space
     actually available here, not the viewport. */
  .md-shell {
    container-type: inline-size;
  }

  /* Side-by-side: the list takes the free space (minmax(0, 1fr) so its long paths
     and names get the room and never push the grid past its box), and the detail
     is a user-resizable fixed-width column. position: relative anchors the drag
     handle to the gap between the two. */
  .master-detail {
    position: relative;
    display: grid;
    grid-template-columns: minmax(0, 1fr) var(--detail-width, 25rem);
    gap: var(--space-4);
    align-items: start;
  }

  .list {
    min-width: 0;
  }

  .detail {
    min-width: 0;
    padding-left: var(--space-4);
  }

  /* The single divider between the columns IS the resize handle: a wide invisible
     hit area sitting on the boundary, with one hairline drawn by ::after. The line
     is always present (it is the divider, replacing a static border, so there are
     never two parallel lines) and brightens to brand on hover, focus, or drag. */
  .resizer {
    position: absolute;
    top: 0;
    bottom: 0;
    right: var(--detail-width, 25rem);
    transform: translateX(50%);
    width: var(--space-4);
    padding: 0;
    border: none;
    background: transparent;
    cursor: col-resize;
    touch-action: none;
    z-index: 1;
  }

  .resizer::after {
    content: '';
    position: absolute;
    inset-block: 0;
    left: 50%;
    width: 1px;
    transform: translateX(-50%);
    background: var(--default-border-neutral);
    transition:
      background 0.12s ease,
      width 0.12s ease;
  }

  .resizer:hover::after,
  .resizer:focus-visible::after,
  .resizer.dragging::after {
    width: 2px;
    background: var(--brand-bg-emphasis);
  }

  .resizer:focus-visible {
    outline: none;
  }

  /* While dragging, kill text selection and force the resize cursor everywhere so
     the pointer never flickers as it crosses elements. */
  .master-detail.dragging {
    user-select: none;
    cursor: col-resize;
  }

  /* The Back affordance only exists in the collapsed single-column layout, where
     the detail covers the list; at wide widths the list already sits beside it. */
  .back {
    display: none;
    margin-bottom: var(--space-3);
  }

  /* Below the point where a readable list and the detail can no longer coexist,
     collapse to one column: the list fills it when nothing is selected, and the
     detail takes over (border and inset dropped, Back revealed, resize handle
     hidden) when something is. Container-query driven, no JS width measurement. */
  @container (max-width: 42rem) {
    .master-detail {
      grid-template-columns: minmax(0, 1fr);
    }

    .master-detail.has-selection .list {
      display: none;
    }

    .master-detail:not(.has-selection) .detail {
      display: none;
    }

    .detail {
      border-left: none;
      padding-left: 0;
    }

    .back {
      display: inline-flex;
    }

    .resizer {
      display: none;
    }
  }
</style>
