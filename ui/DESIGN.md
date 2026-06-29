---
description: Design system for the agentplan dashboard UI: tokens, control heights, form rows, button roles, badges, provenance display, and the row/table chassis. Read before changing any visual styling in features/agentplan/ui.
---

# Agentplan Dashboard Design System

This document defines the visual contract for the agentplan dashboard, the loopback editor served by [ui.ts](../src/ui.ts) and built from the Svelte 5 sources in [features/agentplan/ui/src](src). Every token, control height, button role, and badge described here is canonical: a component should consume these rules rather than reinvent a value inline. The goal is that a control's appearance follows from its role and context, not from which pane a developer happened to be editing.

All tokens live in the `:root` block of [app.css](src/app.css). That file is the single source of truth; this document explains the rules those tokens encode and the conventions components must follow when they compose them.

## Contents

- [Rules at a Glance](#rules-at-a-glance)
- [Design Principles](#design-principles)
- [Token Source and the Scale Knob](#token-source-and-the-scale-knob)
- [Color Tokens](#color-tokens)
- [Spacing and Radius](#spacing-and-radius)
- [Control Heights and Form Rows](#control-heights-and-form-rows)
- [The Button: Prominence x Tone](#the-button-prominence-x-tone)
- [Type Scale](#type-scale)
- [Badge Roles](#badge-roles)
- [Provenance Display](#provenance-display)
- [The Sources Table and Row Chassis](#the-sources-table-and-row-chassis)
- [The Control Language](#the-control-language)
- [Current Deviations](#current-deviations)
- [Shared Primitives and Utilities](#shared-primitives-and-utilities)
- [See Also](#see-also)

## Rules at a Glance

- **One scale knob.** `:root { font-size }` in [app.css](src/app.css) sizes the whole dashboard. Every spacing, radius-relative, and control measurement is expressed in `rem` (anchored to the root) or `em` (anchored to local text). Do not hardcode pixel sizes for layout.
- **Every single-line input and select is exactly `--control-height`.** This is a guarantee, not a floor: the global rule sets a definite `height`, never a `min-height`, so line-height can never grow one control taller than another. A `min-height` on a single-line control is a bug. Only a multi-line `<textarea>` floors at the control height and grows. This rule is enforced by a rendered-height test in [mcp.browser.test.ts](src/mcp.browser.test.ts).
- **A button beside an input goes in a `.field-row`.** Inputs and selects are already full height globally; `.field-row` only bumps the compact `.btn.normal` buttons up to `--control-height` so they stand level with the input. Never place a bare compact button next to an input without it.
- **Button height is contextual, not a property of the cell.** A button is `.btn` plus a prominence (`.lead`, `.normal`, `.quiet`) and an optional `.danger` tone; the cell sets color and weight. `.lead` is full height; `.normal` defaults to the compact height and rises to full inside a `.field-row`; `.quiet` is text with no box height. The small chip controls (`.copy`, `.chip`) and the dense table-row delete are deliberately compact and documented as such.
- **Pick exactly one button cell per action**, chosen by stakes, not by pane: `.btn.lead` for the single commit in a cluster, `.btn.normal` for the default action, `.btn.quiet` for low-stakes inline actions that read as brand links, `.btn.muted` for quiet utility toggles and secondary actions that should sit beside a heading rather than read as a link (collapse all, add source), and add `.danger` for destruction (`.btn.normal.danger` for an entity, `.btn.quiet.danger` for a single field).
- **A form never has a silent no-op, and never rejects without saying why.** The commit button (Save, Add) is disabled whenever there is nothing to commit (an unchanged edit) or a required field is invalid, so a click always does something visible; the disabled state is explained with a short hint or by the surrounding copy. A required field left blank shows an error state, not a swallowed submit: mark the control `aria-invalid` (the global rule gives it a critical border) and render the reason in a `.field-error` line below it. Revert and Cancel are disabled when there is nothing to undo. State is derived from the draft (for example, `dirty` from `buildEdit`), never tracked in a side variable.
- **Pick exactly one badge role per tag**, chosen by the axis it communicates. Color is reserved: amber means a soft issue, red means a real failure, brand outline means a pending change.
- **Inherited state is locked.** A row owned by the base config always shows a lock; it is not editable here. Where there is horizontal room the lock is paired with the word `inherited`; in a tight aligned control slot the lock alone carries it via its title. A user-owned row is removable or editable.
- **Tokens are consumed, not copied.** Reach for an existing `--space-*`, `--radius-*`, color, or control token before introducing a raw value.
- **Breathability: nothing hugs a line or an edge.** Content always has room to breathe around dividers, borders, and panel edges. A divider gets equal space on both sides (never content flush against it on one side and a gap on the other); a panel insets its content from its own border; stacked blocks are set apart by a real `--space-*` step, not crammed. When two things touch a rule with no gap, that is the bug.

## Design Principles

Three rules govern how the pieces sit together, above any single token. They are the reason the tokens and controls below take the shape they do.

**Balance.** Every row and panel distributes its weight rather than crowding one edge. A list row reads left to right: identity on the left, state on the right, and the space between does real work, with the toggle landing on a fixed right rail so a column of rows reads as one aligned stack. A detail panel reads top to bottom: identity and actions at the top, explanation below. Whitespace is structural, not leftover. If one side is dense and the other bare, the layout is unbalanced and wrong.

**Weight.** Visual weight tracks importance, carried by only three levers: size (the type scale), color (the foreground contrast steps), and font weight (400 or 500, never heavier). A name is 500 at body size; secondary text is muted; metadata is subdued and small; the one primary action is filled while quiet actions are bare text. Importance is never signalled by inventing a new size or a third font weight.

**Conversation between components.** Components answer to each other through the shared grid, they are not assembled in isolation. Every toggle aligns to the same right rail, every badge sits on the same baseline, the detail action bar lines up with the row edge it came from, and the gap between siblings is always a `--space-*` step, so rhythm stays consistent across panes. Two components that serve the same intent share a treatment; two that differ contrast on purpose. A control that does not converse with its neighbors, a one-off size, an off-rail edge, a bespoke gap, is the thing to remove.

## Token Source and the Scale Knob

The root font size is the single dial that scales the entire dashboard:

```css
:root {
  font-size: 16px;
}
```

Because spacing tokens are in `rem` and most type sizes are in `em`, changing this one value rescales spacing, control heights, and text together while preserving their proportions. A component that hardcodes `14px` or `20px` for layout breaks this guarantee and will not track the knob.

Use `rem` for measurements that should scale with the whole UI (control heights, gaps, structural widths). Use `em` for text that should scale with its local container. Use raw pixels only for hairline borders and effects that must not scale (for example the `0.5px` row dividers and the scrollbar thumb).

## Color Tokens

Colors are organized into five families, each exposing background, foreground, and border slots. All are defined with `light-dark()` so the dashboard follows the system color scheme without a theme toggle.

| Family | Meaning | Representative tokens |
| --- | --- | --- |
| `default` | Neutral surfaces and text | `--default-bg-canvas`, `--default-bg-surface`, `--default-fg-emphasis`, `--default-fg-muted`, `--default-fg-subdued`, `--default-border-neutral` |
| `brand` | Primary action and accent | `--brand-bg-emphasis`, `--brand-fg-emphasis`, `--brand-border-neutral` |
| `success` | Confirmed good state | `--success-bg-emphasis`, `--success-fg-emphasis` |
| `warning` | Soft issue, not a failure | `--warning-bg-emphasis`, `--warning-fg-emphasis` |
| `critical` | Real failure and destructive action | `--critical-bg-emphasis`, `--critical-fg-emphasis`, `--critical-border-neutral` |

Neutral foreground has four contrast steps: `emphasis` (primary text), `neutral`, `muted` (secondary text), and `subdued` (metadata and placeholders). Step down the contrast as information drops in importance rather than picking an arbitrary opacity. All four carry real text, so their light values are tuned to clear WCAG AA (4.5:1) on the light backgrounds; `muted` and `subdued` sit at 70% and 60% of `emphasis` for that reason. Do not lower them. The `warn` and `danger` badges paint their text with the matching `*-fg-emphasis` role, never the `*-bg-emphasis` fill color, which fails AA as text.

Color carries meaning, so spend it deliberately. Amber (`warning`) is for a soft issue the user can ignore. Red (`critical`) is for a real failure or a destructive control, and nothing else. A neutral fact gets a neutral color.

## Spacing and Radius

Spacing uses a `rem` scale. Every gap, margin, and padding that sets spacing rhythm is one of these tokens; a fractional `rem` typed directly into a rhythm property is a bug, not a choice.

| Token | Value |
| --- | --- |
| `--space-0` | 0.125rem |
| `--space-1` | 0.25rem |
| `--space-2` | 0.5rem |
| `--space-3` | 0.75rem |
| `--space-4` | 1rem |
| `--space-5` | 1.25rem |
| `--space-6` | 1.5rem |

A value off the scale snaps to the nearest step. Three categories stay as raw values on purpose, because they are not spacing rhythm: **geometry** (fixed column-track widths, alignment gutter widths, scroll-area max heights), **border widths** (the 1px and 0.5px hairlines), and the rare **structural pad larger than 1.5rem** (the empty-state placeholder). When you reach for a raw `rem` in a `gap`, `margin`, or `padding`, it belongs on the scale instead.

Corner radius uses a five-step pixel scale, intentionally not scaled by the root knob so corners stay crisp at every size:

| Token | Value | Use |
| --- | --- | --- |
| `--radius-xs` | 4px | Inline chips, code, small copy buttons |
| `--radius-sm` | 7px | Inputs, selects, buttons |
| `--radius-md` | 10px | Rows and list items |
| `--radius-lg` | 14px | Cards and placeholders |
| `--radius-pill` | 999px | Pills and the scrollbar thumb |

Elevation and focus are also tokenized: `--shadow-raised`, `--shadow-popover`, and `--focus-ring`. The focus ring is applied globally to every focusable control through `:focus-visible`; do not suppress it.

## Control Heights and Form Rows

Two tokens define control height:

| Token | Value | Use |
| --- | --- | --- |
| `--control-height` | 2.35rem | The one height for every single-line input, select, and `.btn.lead` button, and any button in a form row |
| `--control-height-sm` | 1.95rem | Compact height: the `.btn.normal` standalone default, the chip controls (`.copy`, `.chip`), and the dense table-row delete |

The governing rule: **a single-line input or select is exactly `--control-height`, by definite `height`, not `min-height`.** This is the guarantee. A `min-height` lets `line-height` grow an input past the control height, so it ends up taller than the select or button beside it; a definite `height` pins all of them to the same size. The global rule is:

```css
input,
select {
  height: var(--control-height);
}

textarea {
  min-height: var(--control-height); /* multi-line: floors here and grows */
}
```

Buttons carry their height by prominence: `.btn.lead` is `--control-height`; `.btn.normal` defaults to `--control-height-sm` because it also serves dense and standalone contexts. The moment a compact button sits beside an input, that default is wrong (a 1.95rem Browse next to a 2.35rem input is a ragged row), so the `.field-row` primitive bumps it up:

```css
.field-row {
  display: flex;
  align-items: center;
  gap: var(--space-2);
}

/* Inputs and selects are already full height globally; this only lifts the
   compact .btn.normal buttons to match. */
.field-row > button {
  height: var(--control-height);
}
```

Apply `.field-row` to any wrapper that places a button next to an input or select: the "Add root" form in [SkillSources.svelte](src/SkillSources.svelte), the "Add pattern" form in [InstructionsPane.svelte](src/InstructionsPane.svelte), and the add-server form and field editor in [McpAddForm.svelte](src/McpAddForm.svelte) and [McpServerEditor.svelte](src/McpServerEditor.svelte) all use it. Two rendered-height tests enforce this: [sources.browser.test.ts](src/sources.browser.test.ts) asserts the add-root controls share a height, and [mcp.browser.test.ts](src/mcp.browser.test.ts) asserts every single-line control in the MCP add form does. Add a like assertion for any new form rather than eyeballing it.

## The Button: Prominence x Tone

Every action button is one control on two axes. **Prominence** sets weight and chrome; **tone** sets color. The class is always `.btn` plus exactly one prominence, optionally `.danger`. A button picks its cell by stakes, not by which pane it lives in.

| Prominence | Class | Appearance | Use |
| --- | --- | --- | --- |
| Lead | `.btn.lead` | Filled brand, full control height | The one prominent commit per cluster |
| Normal | `.btn.normal` | Subtle surface and border, compact by default | The default neutral action |
| Quiet | `.btn.quiet` | Borderless text in brand color, no box height | Low-stakes inline actions that read as brand links |
| Muted | `.btn.muted` | Borderless text in muted neutral, no box height | Quiet utility toggles and secondary actions that should sit by a heading, not read as a link (collapse all, add source) |

Tone is neutral by default. Adding `.danger` to a prominence sets critical colors:

| Cell | Class | Appearance | Use |
| --- | --- | --- | --- |
| Normal + danger | `.btn.normal.danger` | Outlined critical, fills faintly on hover | Deleting a whole entity; never a red link |
| Quiet + danger | `.btn.quiet.danger` | Critical text, no chrome, kept smaller | Deleting a single field key (one env var or header) |

The quiet danger is kept visibly smaller and quieter than the normal danger so the two stakes read apart: removing one secret key is not the same act as removing the whole server.

This matrix replaces the old five-class system one cell at a time:

| Old class | New cell |
| --- | --- |
| `.primary` | `.btn.lead` |
| `.secondary` | `.btn.normal` |
| `.link` | `.btn.quiet` |
| `.danger` (entity delete) | `.btn.normal.danger` |
| `.field-delete` | `.btn.quiet.danger` |

Height is set by context, not by the cell. `.lead` is `--control-height`. `.normal` defaults to the compact `--control-height-sm` and rises to full height inside a `.field-row`. `.quiet` is text with no box height. The `.field-row > button` rule still lifts every compact button to the full height beside an input.

A cluster of actions should contain at most one `.lead`. If two actions both feel like the lead, one of them is not.

The `.copy` and `.chip` controls stay outside the matrix for now as their own quiet-family compacts: small bordered controls with a compact height (`--control-height-sm`) and a subdued treatment, used for copy actions and inline facet toggles. They are quiet-prominence neutral in spirit but keep their own look until a later increment folds them in.

## Type Scale

Type sizes come from tokens, not from a per-component judgment call. The scale is four steps below body plus one above, then a heading step and a decorative-glyph step; body is the unset `1em`. Each token is an `em` so it scales with its local context and tracks the root knob.

| Token | Value | Use |
| --- | --- | --- |
| `--text-xs` | 0.72em | Eyebrows, count pills, the smallest metadata |
| `--text-sm` | 0.8em | Tags, captions, secondary mono, help text |
| `--text-md` | 0.85em | Secondary text, labels, paths, struck source names |
| (body) | 1em | Default body text, left unset |
| `--text-title` | 0.95em | Pane titles (the `PaneHeader` `h2`) and the header's config-path title |
| `--text-lg` | 1.05em | A deliberately enlarged glyph, such as an open chevron |
| `--text-glyph` | 1.15em | The decorative `×` close glyph on the issues tray and the error toast |

A new `font-size` maps onto one of these tokens. Introducing a fresh fractional `em` value is the violation this scale exists to prevent: two pieces of text at the same level should look the same across panes.

`--text-title` is the one heading step: a pane's `h2` and the header's monospace config path (the most important orientation fact) both render at it, so titles read at one size across panes. `--text-glyph` is purely decorative `×` sizing for the two transient-surface close affordances (the issues tray and the error toast); it is icon sizing, not running text, and is the only type token above `--text-lg`.

## Badge Roles

Badges are the tag-role system defined in [Badge.svelte](src/lib/Badge.svelte). Every tag communicates exactly one axis, and each axis gets one treatment, so a row can carry several tags that still read apart. The tag text carries the within-axis distinction; the role carries the weight.

| Role | Axis | Treatment |
| --- | --- | --- |
| `quiet` | Metadata: a neutral fact about what something is | Borderless, faint, the default role |
| `count` | Resolution as a neutral count (`N files`) | Filled neutral pill, the loudest neutral |
| `warn` | A soft issue, not an error (matches nothing, stale) | Amber |
| `danger` | A real failure (file not found, drift) | Red, the only red |
| `new` | A pending addition about to be applied | Brand outline |
| `willRemove` | A pending removal about to be applied | Critical outline |
| `inherited` | Provenance: owned by the base config, not editable here | The lock glyph, subdued, optionally labeled |
| `yours` | Provenance: user-owned (overridden) | The accent pip |

Metadata is the default and the most common role: transport (`local`/`remote`), materialization, detection, OAuth, and the `covered` resolution are all `quiet`. Red is reserved strictly for failures, and the brand and critical outlines (`new`/`willRemove`) are reserved strictly for previews of a change that has not yet been applied. A settled fact never gets an outline.

Provenance is a badge too, so status reads as one family. `inherited` renders the lock glyph (subdued, with the word `inherited` paired in where there is room, or icon-only in a tight slot) and `yours` renders the accent pip. The `Provenance` primitive composes these two roles; see Provenance Display.

## Provenance Display

Every editable entity carries its provenance, because the dashboard edits one user config that extends a shared base, and the user can only change what they own. Provenance is part of the status family: it is two Badge roles, not a separate marker. The [Provenance.svelte](src/lib/Provenance.svelte) primitive maps an entity's ownership onto the `inherited` and `yours` roles of [Badge.svelte](src/lib/Badge.svelte), so the rule is applied once rather than re-derived per pane.

- **Inherited** entities come from the base config. They render the `inherited` Badge role (the lock glyph), and they expose no edit or remove control. Whether the lock is paired with the word `inherited` depends on the context:
  - In a context with horizontal room (a table action cell, a row's trailing controls) the lock is paired with the word `inherited` (`Provenance` with `label`, which passes the word as the badge's children). The word makes the state legible where a bare icon would not.
  - In a tight aligned control slot (the toggle column, where the marker sits in the fixed-width `.provenance-slot` so the toggle lands at the same x on every row) the lock icon alone carries the meaning through its `title`; a word would break that alignment, so `label` stays false there.
- **User** entities come from the user config. They render their edit affordance: a Remove button for a source, an editable field for a value, a toggle for a preference. A row the user has overridden shows the `yours` Badge role instead of the lock: a bare accent pip in a tight row, paired with the word `yours` where there is room (a detail header, via `Provenance` with `label`), mirroring how the inherited lock pairs with `inherited`.

A user preference that overrides an inherited default is still user-owned and editable; its winning rule is surfaced through the reason chip rather than through the lock. Reserve the lock strictly for entities the user cannot change here.

## The Sources Table and Row Chassis

The skill Sources block in [SkillSources.svelte](src/SkillSources.svelte) is a fixed-layout table, and the layout choice is load-bearing. With `table-layout: fixed` and an explicit `<colgroup>`, every row's path, tag, count, and action land on the same rails no matter how wide the content is. An auto-layout table reflows column widths per row and produces the ragged columns this design exists to prevent.

The column tracks are: a chevron gutter (1.5rem), the path column (takes the remaining width and ellipsizes), an exposure tag column (4.75rem), a count column (7rem), and an action column (6.5rem). Counts sit on a clean left rail with their text left edges aligned. The inherited label and the Remove button share a right rail so the action edge is stable. Column alignment across rows of differing widths is verified by a rendered-position measurement test in [sources.browser.test.ts](src/sources.browser.test.ts).

Expandable rows use the [Accordion.svelte](src/lib/Accordion.svelte) primitive, which reserves fixed gutters for its lead slot and chevron so a row with a disclosure control and a row without one still align their content. A non-expandable row mirrors the same chrome minus the caret, padding its body into the chevron gutter so the two row types line up.

## The Control Language

Every control answers exactly one question, and each question binds to one primitive. This is the canonical vocabulary; the button-role and badge-role sections above are its current expression, mid-consolidation toward it.

**State, set it: the Switch.** Binary: on or off. One skill, server, or harness is either active or not. A group master can be partially on, so it is a Checkbox (checked, unchecked, or indeterminate), not a Switch; the Switch never carries a mixed state. See [Switch.svelte](src/lib/Switch.svelte) and [Checkbox.svelte](src/lib/Checkbox.svelte).

**Action, do it: the Button.** One control on two axes: prominence (`lead`, `normal`, `quiet`) and tone (`neutral`, `danger`). That matrix is every action: a commit is `lead`, a default action is `normal`, an inline action like reset or change is `quiet`, a destructive action adds `danger`, and copy is `quiet` neutral with an icon. This is now built: `.btn` plus a prominence and optional `.danger`, replacing the old `.primary` / `.secondary` / `.link` / `.danger` / `.field-delete` classes (see The Button). The `.copy` and `.chip` compacts are the last cells still outside the matrix.

**Status, read it: the Badge.** One family where the role is the single axis the tag encodes: a neutral fact, a resolution count, a soft warning, a hard failure, or a pending change. Provenance is a badge too (`inherited` with a lock, `yours` with a pip), not a separate marker.

**Show more: Disclosure.** A chevron expands a group; selecting a row opens its detail. Two patterns, no third.

### The grammar

Each surface speaks only its allowed parts, so structure is identical across panes:

- A **list row**: a provenance badge, the name, a status badge, and the Switch. Identity, state, status. No editing control, no destructive control.
- The **detail action bar**, at the top of the detail panel. Actions sit high because the reader scans top down: what is this, then what can I do to it, then why. This is realized by [DetailHeader.svelte](src/lib/DetailHeader.svelte): an identity row (the selection's name at weight 500 body size, an optional eyebrow for small tags, and the `Provenance` lock or pip inline right after them, part of the identity, not a far rail) over the action bar, separated from the body by a bottom rule. The action bar reads left to right: the status line (the Switch plus its on/off label) leads as the entity's primary state and most-reached-for control, the benign action Buttons follow, then a flexible gap isolates the `danger` action on the far right so a destructive verb is never adjacent to a benign one. The component lays the controls out; the consumer hands in the real Buttons, badges, and Switch.
- The **detail body**: read-only badges and prose that explain the selection. Controls do not scatter here.

### Layout direction: master-detail

The layout is master-detail: the section rail, a scannable selectable list, and a detail panel that opens for the selected item. The list is for finding; the detail is for doing and for explaining. This makes a row a selectable item rather than a button wrapping buttons, which removes the nested-control and inline-clutter problems at the source. This is now built across all five panes (Skills, Custom Agents, MCP, Instructions, Harnesses), not just a direction.

The Custom Agents pane ([CustomAgentsPane.svelte](src/CustomAgentsPane.svelte)) is read-only: the engine resolves canonical agents from the declared source roots and writes per-harness artifacts; the dashboard only shows the result. Its list ([CustomAgentRow.svelte](src/CustomAgentRow.svelte)) shows each agent's name and provenance. Selecting a row opens [CustomAgentDetail.svelte](src/CustomAgentDetail.svelte), which shows the source file path and a per-harness status table. Source roots (inherited and user-owned) are managed in [CustomAgentSources.svelte](src/CustomAgentSources.svelte) and [CustomAgentSourceDetail.svelte](src/CustomAgentSourceDetail.svelte), following the same sources-table chassis as the Skills pane.

The chassis is [MasterDetail.svelte](src/lib/MasterDetail.svelte): the two-column layout shell that takes a `list` snippet, an optional `detail` snippet shown only when something is selected, and an optional educative `empty` placeholder shown when nothing is. When there is room the two sit side by side: the list takes the free space (`minmax(0, 1fr)`) so long paths and names stay readable, and the detail starts at `25rem` (the default, loaded from or persisted to localStorage) and can be dragged narrower or wider within the `[18rem, 34rem]` clamp.

The detail width is user-adjustable: the single divider between the columns IS a drag handle (`role="separator"`, focusable, Left/Right arrows nudge it by 1rem), and the chosen width is one preference for the whole dashboard, persisted to localStorage under `agentplan:detail-width` and clamped to `[18rem, 34rem]`. The drag updates only a `--detail-width` custom property, so a resize reflows the grid without per-frame JS layout reads; `dragging` is cleared from pointerup, pointercancel, AND lostpointercapture so the resize cursor can never stick. There is exactly ONE divider line (the handle's own hairline, brand on hover/focus/drag); the detail carries no separate `border-left`, so the columns never show two parallel rules.

The shell responds to its OWN width, not the viewport: an outer `.md-shell` carries `container-type: inline-size`, and the grid is a descendant of it (a container query cannot restyle the container element itself, so the grid MUST be a child of the element that declares the container — styling `.master-detail` from a query on `.master-detail` silently does nothing). Below `42rem` (where a readable list and the detail can no longer coexist) it collapses to one column: the list fills it when nothing is selected, and the detail takes over (inset dropped, drag handle hidden) when something is, carrying a "Back to list" affordance revealed only in this collapsed state. The collapse is container-query driven; there is no JS width measurement.

Selection lives in the store as per-section `selected` state, independent across sections, with `selectItem(section, id)` (re-selecting the open id clears it), `selectedId(section)`, and `clearSelection(section)` (the unconditional deselect the Back affordance calls via each pane's `onBack`). The detail's top action bar is realized by [DetailHeader.svelte](src/lib/DetailHeader.svelte) (identity row over the status line, benign actions, and an isolated danger action; see The Control Language).

The panes render engine-projected data, not browser-derived conclusions. Diagnostics (`ResolvedState.issues`, a flat array of `ProjectedIssue` values with section, severity, entity, and message already set), gate verdicts (`Target.effectiveEnabled`, the authoritative on/off decision the engine gate computed), and drift flags (`DiskMcp.driftedServers`, the names of MCP servers whose materialized artifact diverged from the plan) all arrive pre-decided on `/state`. The UI reads and renders these fields; it never re-derives them from lower-level facts. See [types.ts](src/types.ts) for the exact shapes.

## Current Deviations

These are known gaps between the canonical rules above and the current code. They are recorded here so the spec reads as the target and the gaps stay visible.

- **Compact-height defaults live on the prominence.** `.btn.normal` carries `--control-height-sm` as its default height. This is correct for dense and standalone contexts and is overridden in form rows by `.field-row`, but it means height is still partly coupled to the cell. A future cleanup could decouple height entirely and set it purely from context.
- **`.copy` and `.chip` stay outside the matrix.** They remain their own compact controls (quiet-family neutrals) until a later increment folds them into `.btn.quiet`. They are documented under The Button as the current exception.

## Shared Primitives and Utilities

The visual rules above are applied once, in shared code, rather than re-derived per pane. The reusable pieces a component should reach for:

- [Provenance.svelte](src/lib/Provenance.svelte): the inherited-lock / overridden-pip marker, with the `label` switch for the labeled-vs-tight contexts described under Provenance Display. It composes the `inherited` and `yours` roles of [Badge.svelte](src/lib/Badge.svelte); the lock glyph lives in Badge and there is no standalone lock or pip component.
- [DetailHeader.svelte](src/lib/DetailHeader.svelte): the reusable top of a detail panel, realizing the detail action bar described under The Control Language. It takes a `title` plus optional `eyebrow`, `provenance`, `actions`, `dangerAction`, and `status` snippets and lays them out; the consumer passes the actual Buttons, badges, and Switch. Groundwork the pane migrations adopt, unused by panes today.
- `.provenance-slot` (in [app.css](src/app.css)): the fixed-width gutter that holds the provenance marker so the toggle following it lands at the same x on every row.
- `.form-card` (in [app.css](src/app.css)): the bordered card frame and column-stacked field labels the inline editor forms share ([McpAddForm.svelte](src/McpAddForm.svelte), [McpServerEditor.svelte](src/McpServerEditor.svelte)). A form keeps its own row, footer, and fieldset specifics local.
- `.facts` (in [app.css](src/app.css)): the two-column term/value definition grid the expanded skill and MCP rows share. A component may override the type size locally.
- `.field-row` (in [app.css](src/app.css)): the form row that lifts compact `.btn.normal` buttons to the full control height beside an input, per Control Heights and Form Rows.
- `popoverDismiss` (in [lib/attachments.ts](src/lib/attachments.ts)): the keyboard-accessibility wiring for a transient popover opened from a trigger. The issues tray in [Header.svelte](src/Header.svelte) is a `role="dialog"` toggled open by an `{#if}` and applies this via `{@attach}`. On mount it records the focused trigger, moves focus into the popover (the dialog is `tabindex="-1"` so it can receive focus), and listens for Escape; Escape closes the popover, and on cleanup focus returns to the trigger. This keeps the dialog dismissable and non-trapping without an effect: mount/cleanup map to open/close because the node only exists while open. A browser test asserts Escape closes the tray.

## See Also

- [app.css](src/app.css): the token definitions, shared utilities, and global element styling this document describes.
- [Badge.svelte](src/lib/Badge.svelte): the badge-role implementation and inline axis documentation.
- [mcp.browser.test.ts](src/mcp.browser.test.ts), [sources.browser.test.ts](src/sources.browser.test.ts): the rendered-measurement tests that protect control-height and column alignment.
