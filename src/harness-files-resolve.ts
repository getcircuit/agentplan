// Extends-resolution for the harnessFiles surface: override and suppression
// under `extends`. Every other config section rides the blind
// array concat in `mergeLayers`, which erases which layer an entry came from.
// harnessFiles cannot: a downstream config must be able to REPOINT or DROP an
// individual inherited pair, and same-layer duplicates are a mistake while
// cross-layer ones are a legal override. That distinction needs layer identity
// on every entry plus an order-aware fold, so this surface is the deliberate
// structural break from the one-merge pattern. Extraction (which tags each
// entry with its layer) lives in `declared-config.ts`; the fold lives here.
//
// Scope is config-layer only: this resolves the effective `{from, to}` list.
// Glob expansion, allowlist/reserved/containment validation, planning, and
// apply are the surface's job, not this file's. The `to` strings here are the
// EXACT declared strings (a file or a `dir/`), never expanded.

import * as v from './vendor/valibot.mjs'

import type { Diagnostic } from './diagnostics.ts'
import { error as diagError, warning as diagWarning } from './diagnostics.ts'
import { closedObject, selectedUnion } from './json-shapes.ts'
import { isRecord } from './validation.ts'

/** A `sources.harnessFiles` entry that materializes from a source. */
const harnessFileSourceEntrySchema = closedObject({
  from: v.pipe(
    v.string(),
    v.description(
      'Source path, resolved against the config root: a literal file, a glob (any `*`), or a folder (trailing `/`, copied recursively). Content is copied verbatim.',
    ),
  ),
  to: v.pipe(
    v.string(),
    v.description(
      'Root-relative destination. Trailing `/` = a directory target; otherwise a file target. Must land inside a known harness directory.',
    ),
  ),
})

/** A `sources.harnessFiles` tombstone that drops an inherited entry. */
const harnessFileDropEntrySchema = closedObject({
  to: v.pipe(
    v.string(),
    v.description(
      'The exact declared destination of an inherited entry to suppress.',
    ),
  ),
  drop: v.pipe(
    v.literal(true),
    v.description(
      'Suppress the inherited entry whose declared `to` exactly matches this one.',
    ),
  ),
})

/**
 * The `sources.harnessFiles` entries an author can write: a materializing
 * `{ from, to }` pair or a `{ to, drop: true }` tombstone that suppresses an
 * inherited destination. This is the editor-facing shape. The config boundary
 * only checks that `sources.harnessFiles` is an array; `resolveHarnessFiles` judges each
 * entry while it folds the `extends` layers, because a duplicate or a drop is
 * only meaningful in layer order.
 */
const harnessFileEntriesSchema = v.pipe(
  v.array(
    selectedUnion(
      [harnessFileSourceEntrySchema, harnessFileDropEntrySchema],
      (input) =>
        isRecord(input) && 'drop' in input
          ? harnessFileDropEntrySchema
          : harnessFileSourceEntrySchema,
    ),
  ),
  v.description(
    'Harness-native whole files to materialize verbatim, declared as source → destination pairs (the cp/rsync direction). `from` is a file, a glob, or a folder (trailing `/`); `to` is a file or a folder (trailing `/`). Targets are restricted to known harness directories. Under `extends`, a downstream entry repoints an inherited `to` (same `to`, own `from`) or drops it (`{ to, drop: true }`).',
  ),
)

/**
 * One declared `harnessFiles` entry, tagged with the id of the config layer it
 * came from (a base's path, or `"self"` for the top-level config). Exactly one
 * of `from` (a materializing source→destination pair) or `drop: true` (a
 * tombstone that suppresses an inherited `to`) is valid; both or neither is a
 * structural error the resolver reports. `to` is the declared destination — a
 * file path or a `dir/` — and is always required.
 */
type HarnessFileEntry = {
  to: string
  from?: string
  drop?: boolean
  layer: string
}

/** A source→destination pair that survived the fold. */
type ResolvedHarnessFile = { from: string; to: string }

/**
 * Folds the layer-ordered `harnessFiles` entries (base…self) into the effective
 * source→destination list, keyed on the EXACT declared `to` string.
 *
 * A single left-to-right pass over the entries drives every rule:
 * - a `from` entry sets (or repoints) the binding for its `to`;
 * - a `{to, drop:true}` tombstone deletes the binding for its `to`;
 * - a later entry supersedes an earlier one, so drop-then-readd and
 *   cross-layer repoint both fall out of order without special cases.
 *
 * Diagnostics, none of which stop the fold:
 * - both `from` and `drop`, or neither → `harness-file-entry-shape` (error);
 * - the same `to` twice in the SAME layer → `harness-file-duplicate-to` (error);
 *   the same `to` across DIFFERENT layers is a legal override (no diagnostic);
 * - a tombstone whose `to` has no live binding → `harness-file-drop-no-match`
 *   (warning: a no-op drop, likely a typo or already-removed base entry).
 *
 * The returned `effective` list is in the deterministic order the surviving
 * `to` keys were last bound during the fold.
 */
function resolveHarnessFiles(entries: HarnessFileEntry[]): {
  effective: ResolvedHarnessFile[]
  diagnostics: Diagnostic[]
} {
  const diagnostics: Diagnostic[] = []
  const bindings = new Map<string, ResolvedHarnessFile>()
  const seenPerLayer = new Set<string>()

  for (const entry of entries) {
    const layerKey = `${entry.layer}\0${entry.to}`

    if (seenPerLayer.has(layerKey)) {
      diagnostics.push(
        diagError(
          'harness-file-duplicate-to',
          `harnessFiles declares "${entry.to}" twice in the same config`,
          {
            source: entry.to,
            detail: `The layer "${entry.layer}" declares two entries for the same destination. A same-layer duplicate is a mistake; to override an inherited destination, declare it once in the downstream config (a cross-layer override is legal).`,
          },
        ),
      )
      continue
    }
    seenPerLayer.add(layerKey)

    const hasFrom = typeof entry.from === 'string'
    const hasDrop = entry.drop === true

    if (hasFrom && hasDrop) {
      diagnostics.push(
        diagError(
          'harness-file-entry-shape',
          `harnessFiles entry for "${entry.to}" has both "from" and "drop"`,
          {
            source: entry.to,
            detail:
              'An entry declares exactly one of "from" (a source to materialize) or "drop": true (suppress an inherited destination), not both.',
          },
        ),
      )
      continue
    }

    if (!hasFrom && !hasDrop) {
      diagnostics.push(
        diagError(
          'harness-file-entry-shape',
          `harnessFiles entry for "${entry.to}" has neither "from" nor "drop"`,
          {
            source: entry.to,
            detail:
              'An entry must declare "from" (a source to materialize) or "drop": true (suppress an inherited destination).',
          },
        ),
      )
      continue
    }

    if (hasDrop) {
      if (bindings.has(entry.to)) {
        bindings.delete(entry.to)
      } else {
        diagnostics.push(
          diagWarning(
            'harness-file-drop-no-match',
            `harnessFiles drop for "${entry.to}" matched no inherited entry`,
            {
              source: entry.to,
              detail:
                'The tombstone suppresses a destination that is not currently bound at this point in the extends chain, so it does nothing. It may be a typo or a base entry that was already removed.',
            },
          ),
        )
      }
      continue
    }

    // Reaching here means the entry has a `from` and no `drop`; re-narrow the
    // string so the binding is set without a blind cast.
    if (typeof entry.from === 'string') {
      bindings.set(entry.to, { from: entry.from, to: entry.to })
    }
  }

  return { effective: [...bindings.values()], diagnostics }
}

export { harnessFileEntriesSchema, resolveHarnessFiles }
export type { HarnessFileEntry, ResolvedHarnessFile }
