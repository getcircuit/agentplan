// The trait table and the single resolution pass behind every custom-agent
// renderer. A trait is one canonical axis (name, description, the one portable
// restriction `readonly`, and the `surface` surfacing intent); the body is
// structural. A surface is one harness's subagent surface. `resolveFrontmatter`
// walks the trait table in a fixed order and, per trait, decides how that
// surface expresses it: emit a field, drop it, or skip the whole agent. The serializers (markdown.ts, codex-toml.ts) consume the
// resolved result and emit YAML or TOML verbatim, carrying no field literals and
// no capability gate of their own.
//
// The capability-restriction safety rule lives here, in the resolution pass
// (format-agnostic): if the canonical manifest ACTIVELY sets a restricting trait
// (`readonly: true`) the surface cannot express, the pass returns a skip with a
// loud reason rather than emitting a more-capable agent.

import {
  primaryInvocationCommand,
  surfaceCanExpressField,
} from '../../agents/index.ts'
import type {
  CustomAgentField,
  CustomAgentsSurface,
} from '../../agents/index.ts'
import { notice as diagNotice } from '../../diagnostics.ts'
import type { Diagnostic } from '../../diagnostics.ts'
import type { CanonicalAgent } from '../parse.ts'

/**
 * One emitted frontmatter field, in the order the serializer writes it. Either a
 * scalar (`key: value`) or a one-level nested map (`key:` then indented leaf
 * pairs, e.g. opencode's `permission` fragment). Values are RAW (unescaped): the
 * resolution layer is format-neutral, so each serializer applies its own escaping
 * (YAML quoting for markdown, the TOML writer for Codex). `escape` distinguishes
 * arbitrary canonical TEXT (name, description: must be quoted when it carries
 * specials) from a surface-owned LITERAL token (a bool, `mode: subagent`: emitted
 * verbatim). Map leaves are always treated as text by the markdown serializer.
 */
type ResolvedField =
  | { kind: 'scalar'; key: string; value: string; escape: boolean }
  | { kind: 'map'; key: string; entries: Array<{ key: string; value: string }> }

/**
 * The fixed emission slots, in output order. A trait places each field it emits
 * into a slot; the resolution pass concatenates slots in this order, preserving
 * insertion order within a slot, so the byte layout is a property of the slot
 * enum rather than of trait iteration order. `identity` carries the name key;
 * `core` carries description and the native `readonly` field; `default` carries
 * the surface's `defaultFrontmatter` (injected by the pass, not a trait); and
 * `readonlyFragment` carries the alternative `readonly` expression (opencode's
 * `permission` map), which the shipped layout emits AFTER `defaultFrontmatter`.
 */
const FIELD_SLOTS = ['identity', 'core', 'default', 'readonlyFragment'] as const

type FieldSlot = (typeof FIELD_SLOTS)[number]

/** A field a trait emits, tagged with the slot that fixes its output position. */
type PlacedField = { slot: FieldSlot; field: ResolvedField }

/**
 * What a trait resolves to for one (agent, surface) pair.
 *  - `express`: the surface emits these placed fields.
 *  - `drop`: the surface omits the trait (it is inactive, or non-capability and
 *    unsupported here); nothing is emitted and the agent still renders.
 *  - `skip`: the surface cannot express an ACTIVE restriction, so the whole
 *    agent is withheld with a reason rather than emitted more-capable.
 *
 * `express` and `drop` may carry `diagnostics`: a transparency NOTICE surfaced
 * alongside the rendered file (the `surface` trait's Afford/Drop outcomes). These
 * never change what is emitted; they explain a translation the file alone cannot
 * show. `skip` carries no diagnostics: the planner already raises its own warning
 * for a withheld agent.
 */
type TraitTranslation =
  | { kind: 'express'; fields: PlacedField[]; diagnostics?: Diagnostic[] }
  | { kind: 'drop'; diagnostics?: Diagnostic[] }
  | { kind: 'skip'; reason: string }

/**
 * One row of the trait table: a canonical axis plus how it is detected and
 * translated. `whenUnexpressible` is the trait's failure mode when a surface
 * cannot express it: `skip` for capability-restricting traits (emitting anyway
 * broadens capability), `drop` for non-capability traits. `isActive` is
 * value-aware: a trait present at its permissive default is inactive (e.g.
 * `readonly: false`), so it never forces a skip. `translate` runs only the
 * per-surface expression decision; the pass owns the skip/drop fallback using
 * `whenUnexpressible` when a trait is active but `translate` returns `drop`.
 */
type Trait = {
  /** The canonical field name. Identifies the trait in the registry's allowlist. */
  field: CustomAgentField
  /** Safe outcome when an ACTIVE trait cannot be expressed by a surface. */
  whenUnexpressible: 'drop' | 'skip'
  /**
   * Whether the agent sets this trait to a value that actually carries intent.
   * Presence is not enough: the permissive default is inactive. An inactive
   * trait never skips and never forces an alternative expression.
   */
  isActive: (agent: CanonicalAgent) => boolean
  /**
   * How this surface expresses the trait for this agent. Returns the placed
   * fields to emit, or `drop` to signal "not expressed here" (the pass then
   * applies `whenUnexpressible` only when the trait is active). Never returns
   * `skip` directly for the unexpressible-active case; that is the pass's job,
   * so the skip reason stays in one place.
   */
  translate: (
    agent: CanonicalAgent,
    surface: CustomAgentsSurface,
  ) => TraitTranslation
}

/** Emits a field on a slot when the surface allowlists the trait, else drops. */
function expressWhenAllowed(
  surface: CustomAgentsSurface,
  field: CustomAgentField,
  slot: FieldSlot,
  resolved: ResolvedField,
): TraitTranslation {
  if (!surface.allowedFields.includes(field)) return { kind: 'drop' }
  return { kind: 'express', fields: [{ slot, field: resolved }] }
}

/**
 * The trait table, walked in this fixed order by `resolveFrontmatter`. The
 * shipped portable core: identity (`name`), matching (`description`), the one
 * capability restriction (`readonly`), and the surfacing intent (`surface`). The
 * body is structural and handled directly by the pass, not a row here. Adding a
 * trait is one row.
 */
const TRAITS: Trait[] = [
  {
    field: 'name',
    whenUnexpressible: 'drop',
    // Identity is required, but it is only emitted as frontmatter on name-based
    // harnesses; filename-based harnesses derive it from the basename. So the
    // active test is the identity rule, not mere presence.
    isActive: () => true,
    translate: (agent, surface) => {
      // Filename-identity harnesses must not carry a (possibly divergent) name
      // key; they get identity from the basename instead.
      if (surface.identity !== 'frontmatter') return { kind: 'drop' }
      return expressWhenAllowed(surface, 'name', 'identity', {
        kind: 'scalar',
        key: 'name',
        value: agent.name,
        escape: true,
      })
    },
  },
  {
    field: 'description',
    whenUnexpressible: 'drop',
    isActive: () => true,
    translate: (agent, surface) =>
      expressWhenAllowed(surface, 'description', 'core', {
        kind: 'scalar',
        key: 'description',
        value: agent.description,
        escape: true,
      }),
  },
  {
    field: 'readonly',
    // The one capability-restricting trait: a surface that cannot express an
    // active (`true`) readonly must skip rather than emit a writable agent.
    whenUnexpressible: 'skip',
    // Value-aware: `readonly: false` is the permissive default and restricts
    // nothing, so only `true` is active.
    isActive: (agent) => agent.readonly === true,
    translate: (agent, surface) => {
      if (agent.readonly === undefined) return { kind: 'drop' }
      // Native field where the harness documents `readonly` (Cursor). Emitted on
      // the `core` slot, before defaultFrontmatter. Includes the inactive
      // `false` value: an allowlisting surface still records the default.
      if (surface.allowedFields.includes('readonly')) {
        return {
          kind: 'express',
          fields: [
            {
              slot: 'core',
              field: {
                kind: 'scalar',
                key: 'readonly',
                value: `${agent.readonly}`,
                escape: false,
              },
            },
          ],
        }
      }

      // Alternative expression: the readonlyFrontmatter fragment (opencode's
      // `permission` map), emitted only when the restriction is ACTIVE and the
      // surface declares the fragment. Lands on the `readonlyFragment` slot,
      // after defaultFrontmatter.
      if (agent.readonly === true && surface.readonlyFrontmatter != null) {
        const fields: PlacedField[] = []

        for (const [outerKey, innerMap] of Object.entries(
          surface.readonlyFrontmatter,
        )) {
          fields.push({
            slot: 'readonlyFragment',
            field: {
              kind: 'map',
              key: outerKey,
              entries: Object.entries(innerMap).map(([key, value]) => ({
                key,
                value,
              })),
            },
          })
        }

        return { kind: 'express', fields }
      }

      // Inactive (`false`) on a surface without a native field: nothing to emit.
      // Active (`true`) on such a surface: drop here, and the pass turns the
      // active-unexpressible case into a skip via `whenUnexpressible`.
      return { kind: 'drop' }
    },
  },
  {
    field: 'surface',
    // Surfacing is NOT capability-restricting: a surface that cannot express it
    // simply omits it. Dropping never broadens capability, so this must never
    // skip, even when active.
    whenUnexpressible: 'drop',
    // Only `primary` carries intent: `delegate` and an omitted `surface` both
    // resolve to the harness's delegate value, which is the existing default, so
    // they are inactive.
    isActive: (agent) => agent.surface === 'primary',
    translate: translateSurface,
  },
]

/**
 * Translates the `surface` trait for one (agent, surface) pair across the three
 * primary-support outcomes the invocation matrix established:
 *  - `in-file` (opencode): primacy is a frontmatter field. The `surfacing`
 *    descriptor emits the scalar (`mode: all` for primary, `mode: subagent`
 *    otherwise), so a harness that always emitted its default key stays
 *    byte-identical. No notice.
 *  - `invocation` (Claude Code, Copilot): primacy is a LAUNCH command, not a
 *    file property. For `surface: primary` the trait emits NO field and attaches
 *    an Afford notice naming the agent and the concrete `--agent` command.
 *  - `none` (Cursor, Gemini, Codex, Pi, Junie): no primary concept for custom
 *    agents. For `surface: primary` the trait emits NO field and attaches a Drop
 *    notice explaining the agent is emitted as a delegate instead.
 *
 * The Afford/Drop notices fire ONLY for `surface: primary`. A `delegate` or
 * omitted surface is inactive, so a non-in-file harness drops silently and an
 * in-file harness emits its delegate field with no notice.
 */
function translateSurface(
  agent: CanonicalAgent,
  surface: CustomAgentsSurface,
): TraitTranslation {
  const isPrimary = agent.surface === 'primary'

  if (surface.primarySupport.kind === 'in-file') {
    // The `surfacing` descriptor is the in-file expression; an in-file harness
    // must declare one. `primary` emits its primary value, `delegate` and omitted
    // emit its delegate value, on the same `default` slot the former
    // defaultFrontmatter used. The value is a surface-owned literal token, so it
    // is emitted verbatim (escape: false).
    if (surface.surfacing == null) {
      throw new Error(
        `surface ${surface.surfaceId} declares in-file primary support but no surfacing descriptor`,
      )
    }

    const value = isPrimary
      ? surface.surfacing.primary
      : surface.surfacing.delegate

    return {
      kind: 'express',
      fields: [
        {
          slot: 'default',
          field: {
            kind: 'scalar',
            key: surface.surfacing.key,
            value,
            escape: false,
          },
        },
      ],
    }
  }

  // Non-in-file harnesses never write a surfacing field. Only `surface: primary`
  // is worth a transparency notice; a delegate/omitted agent drops silently.
  if (!isPrimary) return { kind: 'drop' }

  if (surface.primarySupport.kind === 'invocation') {
    const command = primaryInvocationCommand(surface.primarySupport, agent.name)

    return {
      kind: 'drop',
      diagnostics: [
        diagNotice(
          'custom-agent-surface-afford',
          `Agent "${agent.name}" requests surface: primary; ${surface.targetId} runs it as the session primary via "${command}", not a frontmatter field`,
          {
            source: agent.sourcePath,
            detail:
              `${surface.targetId} has no in-file primary field, so no frontmatter is written. ` +
              `Launch the agent as the whole session with "${command}".`,
          },
        ),
      ],
    }
  }

  // primarySupport.kind === 'none': no primary concept for custom agents.
  return {
    kind: 'drop',
    diagnostics: [
      diagNotice(
        'custom-agent-surface-dropped',
        `Agent "${agent.name}" requests surface: primary, but ${surface.targetId} has no primary concept for custom agents; emitted as a delegate`,
        {
          source: agent.sourcePath,
          detail:
            `${surface.targetId} custom agents are always delegates, so surface: primary cannot be honored. ` +
            'The agent is still emitted as a delegate subagent.',
        },
      ),
    ],
  }
}

/** The resolved frontmatter for an agent on a surface: ordered fields + body. */
type ResolvedFrontmatter = {
  kind: 'resolved'
  fields: ResolvedField[]
  body: string
  diagnostics: Diagnostic[]
}

/** The outcome of resolution: a renderable result, or a skip with a reason. */
type ResolveOutcome = ResolvedFrontmatter | { kind: 'skip'; reason: string }

/** The skip reason when a surface cannot express a restriction the agent sets. */
function unexpressibleSkipReason(
  agent: CanonicalAgent,
  surface: CustomAgentsSurface,
  field: CustomAgentField,
): string {
  return (
    `${surface.targetId} cannot express the capability-restricting field "${field}" ` +
    `that agent "${agent.name}" sets; skipped to avoid emitting a more-capable agent`
  )
}

/**
 * Resolves one canonical agent against one harness surface into the ordered
 * fields a serializer emits, or a skip. Walks the trait table in order; per
 * trait, an express adds its placed fields, a drop on an ACTIVE
 * `whenUnexpressible: 'skip'` trait skips the whole agent, and a drop otherwise
 * omits the trait. The surface's `defaultFrontmatter` is injected on the
 * `default` slot (surface data, no trait owns it). Fields are then ordered by
 * slot. The body is the canonical body, trimmed.
 */
function resolveFrontmatter(
  agent: CanonicalAgent,
  surface: CustomAgentsSurface,
): ResolveOutcome {
  const placed: PlacedField[] = []
  const diagnostics: Diagnostic[] = []

  for (const trait of TRAITS) {
    const translation = trait.translate(agent, surface)

    if (translation.kind === 'skip') return translation
    // Express and drop may both carry transparency notices (the surface trait's
    // Afford/Drop outcomes); collect them whichever branch ran.
    if (translation.diagnostics) diagnostics.push(...translation.diagnostics)
    if (translation.kind === 'express') {
      placed.push(...translation.fields)
      continue
    }

    // Dropped here. An ACTIVE restriction the surface cannot express is the one
    // case where dropping would broaden capability, so it becomes a skip. The
    // `surfaceCanExpressField` predicate is shared with the cross-read
    // reader-conflict check so the two cannot disagree.
    if (
      trait.whenUnexpressible === 'skip' &&
      trait.isActive(agent) &&
      !surfaceCanExpressField(surface, trait.field)
    ) {
      return {
        kind: 'skip',
        reason: unexpressibleSkipReason(agent, surface, trait.field),
      }
    }
  }

  // Harness-default frontmatter the surface declares (e.g. opencode's
  // `mode: subagent`): surface data emitted verbatim on the `default` slot, with
  // no harness-specific literal in the pass. Empty for harnesses that declare none.
  for (const [key, value] of Object.entries(surface.defaultFrontmatter)) {
    placed.push({
      slot: 'default',
      field: { kind: 'scalar', key, value, escape: false },
    })
  }

  const fields = orderBySlot(placed)

  return { kind: 'resolved', fields, body: agent.body.trim(), diagnostics }
}

/** Concatenates placed fields in FIELD_SLOTS order, preserving insertion order. */
function orderBySlot(placed: PlacedField[]): ResolvedField[] {
  const ordered: ResolvedField[] = []

  for (const slot of FIELD_SLOTS) {
    for (const entry of placed) {
      if (entry.slot === slot) ordered.push(entry.field)
    }
  }

  return ordered
}

export { resolveFrontmatter, TRAITS }
export type { ResolvedField, ResolvedFrontmatter, ResolveOutcome, Trait }
