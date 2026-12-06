---
description: Design rules for the agentplan dashboard UI: tokens, control heights, button roles, badge roles, provenance, layout, and shared primitives. Read before changing any visual styling in ui.
---

# Agentplan Dashboard Design Guide

[src/ui.ts](../src/ui.ts) serves the dashboard, built from the Svelte 5 sources in [ui/src](src). This guide lists the rules components follow when they compose the shared styles. The values live in [ui/src/app.css](src/app.css): read the `:root` block there for every color, spacing, radius, type, and control token.

## Tokens

- Use an existing token before you type a raw value. Every `gap`, `margin`, and `padding` that sets spacing is a `--space-*` step, and every `font-size` is a `--text-*` step.
- The root `font-size` in `app.css` scales the whole dashboard. Measure layout in `rem` and local text in `em`. Raw pixels are for hairlines, radii, and fixed geometry.
- Colors use `light-dark()`, so the dashboard follows the system color scheme. Amber (`warning`) marks a soft issue, red (`critical`) marks a real failure or a destructive control, and a neutral fact gets a neutral color.
- The four neutral text steps (`emphasis`, `neutral`, `muted`, `subdued`) all carry real text and are tuned to pass WCAG AA on light backgrounds. Do not lower their contrast. Colored text uses the `*-fg-emphasis` token; the `*-bg-emphasis` fill fails AA as text.
- Every focusable control gets the global `:focus-visible` ring. Do not suppress it.

## Control Heights and Form Rows

Every single-line `input` and `select` is exactly `--control-height`. The global rule sets a definite `height`, so line-height cannot make one control taller than its neighbor. A `min-height` on a single-line control is a bug. A `textarea` is the one exception: it starts at `--control-height` and grows.

Buttons take their height from their prominence:

- `.btn.lead` is `--control-height`.
- `.btn.normal` starts at the compact `--control-height-sm`, because it also serves dense and standalone spots.
- `.btn.quiet` and `.btn.muted` are text with no box height.
- `.copy`, `.chip`, and dense table-row deletes stay compact on purpose.

When a button sits beside an input or select, wrap them in `.field-row`. That class lifts its direct child buttons to `--control-height`, so a compact Browse button stands level with the input next to it. The add forms in [SkillSourceAddForm.svelte](src/SkillSourceAddForm.svelte), [InstructionsPane.svelte](src/InstructionsPane.svelte), [McpAddForm.svelte](src/McpAddForm.svelte), and [McpServerEditor.svelte](src/McpServerEditor.svelte) use it.

Rendered-height tests in [mcp.browser.test.ts](src/mcp.browser.test.ts) and [sources.browser.test.ts](src/sources.browser.test.ts) protect this rule. Add a similar assertion for any new form.

## The Button: Prominence x Tone

An action button is `.btn` plus exactly one prominence, plus `.danger` when the action destroys something. Pick the cell by the action's stakes, wherever the button lives.

| Prominence | Class         | Appearance                                    | Use                                                                    |
| ---------- | ------------- | --------------------------------------------- | ---------------------------------------------------------------------- |
| Lead       | `.btn.lead`   | Filled brand, full control height             | The one commit in a cluster of actions                                 |
| Normal     | `.btn.normal` | Subtle surface and border, compact by default | The default neutral action                                             |
| Quiet      | `.btn.quiet`  | Borderless brand text                         | Low-stakes inline actions that read as links (reset, change)           |
| Muted      | `.btn.muted`  | Borderless muted neutral text                 | Utility toggles and secondary actions beside a heading (collapse all) |

| Cell            | Class                | Appearance                                 | Use                                            |
| --------------- | -------------------- | ------------------------------------------ | ---------------------------------------------- |
| Normal + danger | `.btn.normal.danger` | Outlined critical, faint fill on hover     | Deleting a whole entity, such as an MCP server |
| Quiet + danger  | `.btn.quiet.danger`  | Critical text, no chrome, smaller type     | Deleting one field, such as an env var or header |

A cluster holds at most one `.lead`. The quiet danger stays smaller than the normal danger, so removing one key reads differently from removing the whole server.

`.copy` and `.chip` are separate compact controls with a subtle border: `.copy` for copy actions and `.chip` for inline filter toggles. [CopyButton.svelte](src/lib/CopyButton.svelte) wraps `.copy`.

## Forms

- Disable the commit button (Save, Add) when there is nothing to commit or a required field is invalid, and explain why with a short hint or the surrounding copy.
- Disable Revert and Cancel when there is nothing to undo.
- Show an invalid field with `aria-invalid="true"`, which gives it a critical border, and put the reason in a `.field-error` line below it. A submit never fails silently.
- Derive these states from the draft, for example `dirty` from `buildEdit`. Do not track them in a separate variable.

## Badge Roles

[Badge.svelte](src/lib/Badge.svelte) implements the tag roles. Each tag shows exactly one axis, and each axis has one treatment, so several tags on a row still read apart. The tag text names the value; the role sets its weight.

| Role         | Axis                                                  | Treatment                                   |
| ------------ | ----------------------------------------------------- | ------------------------------------------- |
| `quiet`      | Metadata: a neutral fact about what something is      | Borderless, faint; the default role         |
| `count`      | Resolution as a neutral count (`N files`)             | Filled neutral pill, the loudest neutral    |
| `warn`       | A soft issue (matches nothing, stale)                 | Amber                                       |
| `danger`     | A real failure (file not found, drift)                | Red; the only red                           |
| `new`        | A pending addition that has not been applied yet      | Brand outline                               |
| `willRemove` | A pending removal that has not been applied yet       | Critical outline                            |
| `inherited`  | Provenance: owned by the base config                  | Lock glyph, subdued, with an optional label |
| `yours`      | Provenance: owned or overridden by the user           | Accent pip, with an optional label          |

Transport (`local`, `remote`), materialization, detection, OAuth, and the `covered` resolution are all `quiet`. Outlines belong only to pending changes, so a settled fact never gets one.

## Provenance Display

The dashboard edits one user config that extends a shared base, and the user can change only what they own. Every editable entity shows where it comes from through [Provenance.svelte](src/lib/Provenance.svelte), which maps ownership onto the `inherited` and `yours` badge roles.

- An inherited entity comes from the base config. It shows the lock and offers no edit or remove control.
- A user-owned entity offers its edit controls: Remove for a source, an editable field for a value, a Switch for a preference. An overridden entity shows the `yours` pip.
- Where there is horizontal room, such as a detail header or a table action cell, pass `label` so the lock or pip is paired with the word `inherited` or `yours`.
- In a tight aligned slot, leave `label` off and let the glyph's `title` carry the meaning. Put the marker in `.provenance-slot`, a fixed-width gutter that keeps the following toggle at the same x on every row.

A user preference that overrides an inherited default is still user-owned and editable. Its winning rule appears in the reason text. The lock is only for entities the user cannot change here.

## Engine Verdicts

The UI renders engine verdicts and never re-derives them. The `/state` response already carries the decisions: diagnostics in `ResolvedState.issues`, the on/off decision in `Harness.effectiveEnabled`, and MCP drift in `DiskMcp.driftedServers`. Read and render those fields; do not compute them again from lower-level facts. [types.ts](src/types.ts) defines the shapes.

## Layout

Every pane uses [MasterDetail.svelte](src/lib/MasterDetail.svelte): a scannable list on the left and a detail panel for the selected item on the right.

- A list row shows provenance, the name, status badges, and the Switch. It holds no editing or destructive control.
- A detail panel opens with [DetailHeader.svelte](src/lib/DetailHeader.svelte): the identity row, then an action bar with the status Switch first, benign actions next, and the danger action alone on the far right.
- The detail body holds read-only badges and prose. Controls stay in the action bar.

The layout collapses to one column when its own width drops below `42rem`, using a container query. A container query cannot restyle the element that declares the container, so `.md-shell` declares `container-type: inline-size` and the grid is its child. A query on the container element itself silently matches nothing. Apply the same structure to any new container query.

Give every divider equal space on both sides, and inset panel content from the panel's border. Content that touches a rule or an edge is a bug.

## Shared Primitives

Reach for these before writing a new control.

- [Switch.svelte](src/lib/Switch.svelte): the binary on/off control for one skill, server, or harness. It never shows a mixed state.
- [Checkbox.svelte](src/lib/Checkbox.svelte): the three-state master control for a group that can be partly on.
- [Badge.svelte](src/lib/Badge.svelte): every status tag, by role.
- [Provenance.svelte](src/lib/Provenance.svelte): the inherited lock or the `yours` pip for one entity. There is no separate lock or pip component.
- [Dot.svelte](src/lib/Dot.svelte): the health dot on a section, colored by the worst issue severity.
- [MasterDetail.svelte](src/lib/MasterDetail.svelte): the list and detail layout shell, with a resizable detail column.
- [DetailHeader.svelte](src/lib/DetailHeader.svelte): the identity row and action bar at the top of every detail panel.
- [PaneHeader.svelte](src/lib/PaneHeader.svelte): the title, one-line description, and optional action at the top of a pane.
- [Accordion.svelte](src/lib/Accordion.svelte): a row whose body expands beneath it, with fixed gutters so expandable and plain rows align.
- [CollapseGroup.svelte](src/lib/CollapseGroup.svelte): a collapsible group header with a count.
- [CopyButton.svelte](src/lib/CopyButton.svelte): copies a string to the clipboard and confirms briefly.
- [attachments.ts](src/lib/attachments.ts): Svelte attachments, including `popoverDismiss` for a popover that closes on Escape and returns focus to its trigger.
- In `app.css`: `.field-row` for a button beside an input, `.provenance-slot` for the aligned provenance gutter, `.form-card` for the inline editor form frame, `.facts` for a two-column term and value grid, and `.field-error` for a field's error message.
