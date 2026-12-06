// Extends-resolution for the settings surface: the harness-files fold, at
// key granularity. This is the DIRECT analogue of `harness-files-resolve.ts`,
// but the ownership identity is widened from a single declared `to` to the PAIR `(to, key)`: a settings entry owns
// individual top-level keys inside a co-authored config file, so two entries can
// contribute disjoint keys to one file, a downstream layer can override a single
// inherited key, and a per-key tombstone can drop one key while its siblings
// stay. That distinction needs layer identity on every entry plus an order-aware
// fold, exactly like harnessFiles.
//
// This module also owns the SEMANTIC rules.
// `keys` and `drop` reach here RAW (`unknown`): a typo must be rejected LOUD, not
// silently normalized into a live own-all or a live tombstone, so this module
// validates their shape (a non-array, an array with a non-string member, and the
// removed `"*"` wildcard are all hard errors). `keys` is OPTIONAL and
// materialize-only on a materializing entry (absent = own every top-level key in
// the fragment, the common case; a non-empty array of strings narrows to a
// subset), while a tombstone names the keys to drop in `drop` (a non-empty array
// of strings) and must not carry `keys` (the two never coexist); `to` must
// attribute to a known settings file; a declared key that another surface
// reserves (the MCP block key, VS Code `inputs`) is a hard error; a missing
// fragment or a declared key absent from the fragment is an error. The value
// bound for each `(to, key)` is read from that entry's `from` fragment, parsed in
// the target's format. A key whose value CONTAINS an array is a valid binding: it
// is routed at plan time to the array-element merge (owning the elements
// agentplan wrote, keeping the user's), so this module does not inspect a
// value's shape.
//
// Scope is config-layer only: this resolves the effective, validated desired
// set. The settings planner and owned-entry executor own operations, hashing,
// and application. The `format` each `(to, key)` carries (from attribution)
// selects the JSON or TOML splice strategy.

import fs from 'node:fs'

import * as v from '../vendor/valibot.mjs'

import type { Diagnostic } from '../diagnostics.ts'
import { error as diagError, warning as diagWarning } from '../diagnostics.ts'
import { readNativeSource } from '../native-source.ts'
import {
  canonicalizeRootRelativePath,
  expandHome,
  resolveUserPath,
} from '../paths.ts'
import { parse as parseToml } from '../vendor/smol-toml.mjs'
import { closedObject, selectedUnion } from '../json-shapes.ts'
import { isRecord, parseJsonc } from '../validation.ts'
import {
  attributeSettingsTarget,
  SETTINGS_TARGETS,
} from './settings-targets.ts'
import type { SettingsFormat } from './settings-targets.ts'

/** A `sources.settings` entry that materializes from a source. */
const settingsSourceEntrySchema = closedObject({
  from: v.pipe(
    v.string(),
    v.description(
      'Source fragment path, resolved against the config root. Holds the keys to own; content is read at generate.',
    ),
  ),
  to: v.pipe(
    v.string(),
    v.description(
      'Root-relative destination config file (e.g. `.claude/settings.json`, `.codex/config.toml`). Its harness, format, reserved keys, and gate come from the registry.',
    ),
  ),
  // `resolveSettings` rejects an empty list with `settings-keys-required`;
  // `minLength(1)` states the same rule to the editor.
  keys: v.optional(
    v.pipe(
      v.array(v.string()),
      v.minLength(1),
      v.description(
        'Optional. The top-level keys of the source to own in the target. Omit to own every top-level key present in the fragment; list a non-empty array to own exactly that subset.',
      ),
    ),
  ),
})

/** A `sources.settings` tombstone that drops an inherited entry. */
const settingsDropEntrySchema = closedObject({
  to: v.pipe(
    v.string(),
    v.description(
      'The exact declared destination of the inherited entry whose keys to suppress.',
    ),
  ),
  drop: v.pipe(
    v.array(v.string()),
    v.minLength(1),
    v.description(
      'The inherited top-level keys of `to` to stop inheriting, keeping the sibling keys.',
    ),
  ),
})

/**
 * The `sources.settings` entries an author can write: a materializing
 * `{ from, to }` (optionally narrowed by `keys`) or a `{ to, drop: [...] }`
 * per-key tombstone. This is the editor-facing shape. The config boundary only
 * checks that each entry is an object with a string `to`; `resolveSettings`
 * judges the rest while it folds the `extends` layers, because a duplicate or a
 * drop is only meaningful in layer order.
 */
const settingsEntriesSchema = v.pipe(
  v.array(
    selectedUnion(
      [settingsSourceEntrySchema, settingsDropEntrySchema],
      (input) =>
        isRecord(input) && 'drop' in input
          ? settingsDropEntrySchema
          : settingsSourceEntrySchema,
    ),
  ),
  v.description(
    'Co-authored settings keys to own inside a harness’s own config file, sourced from a fragment. Each entry writes keys of `from` into the user-owned `to`, owning only those keys (per-key hash, drift-preserve, removal). `keys` is optional: omitted, the entry owns every top-level key in the fragment; an array narrows to a subset. Under `extends`, a downstream entry overrides an inherited `(to, key)` (own it again) or drops it (`{ to, drop: [...] }`).',
  ),
)

/**
 * One owned `(to, key)` binding that survived the fold: the declared target
 * config file `to`, the top-level `key` it owns there, the `value` read from the
 * `from` fragment, the fragment path the value came from, and the target's
 * `format`. The settings planner consumes this list: `format` selects the JSON
 * or TOML owned-entry strategy, and `from`/`value` supply each key's value and
 * provenance. `to` retains the declared target string; the fold compares its
 * canonical path when deciding which bindings have the same identity.
 */
type ResolvedSetting = {
  to: string
  key: string
  value: unknown
  format: SettingsFormat
  from: string
}

/** The outcome of reading and parsing one `from` fragment. */
type FragmentResult =
  | { status: 'ok'; record: Record<string, unknown> }
  | { status: 'missing' }
  | { status: 'unreadable'; reason: string }

const SETTINGS_TARGET_PATHS = SETTINGS_TARGETS.map(
  (target) => target.artifactPath,
).join(', ')

/**
 * Recursively expands a leading `~` in every string value of a fragment value
 * (`~` alone or a `~/` prefix, via the shared `expandHome`), walking nested
 * objects and arrays. Fragments are shared config, but several harness settings
 * name per-machine paths (an env var pointing at a file under the user's home,
 * a statusline script); harness env maps perform no shell expansion, so a
 * literal `~` written there would reach the tool unexpanded and dangling. The
 * expansion runs at bind time, so the per-key ownership hash records the
 * expanded value and drift detection keeps comparing what is actually on disk.
 * A string not starting with `~` passes through untouched; there is no escape
 * for a literal leading `~/`, a ceiling this trades for zero config surface.
 */
function expandHomeInValue(value: unknown): unknown {
  if (typeof value === 'string') return expandHome(value)
  if (Array.isArray(value)) return value.map(expandHomeInValue)
  // A parsed TOML datetime is a Date instance; rebuilding it as a plain record
  // would flatten it into an empty table and hide it from the datetime-decline
  // path downstream. Only plain records recurse.
  if (value instanceof Date) return value
  if (isRecord(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, member]) => [
        key,
        expandHomeInValue(member),
      ]),
    )
  }
  return value
}

/**
 * Reads a `from` fragment and parses it into its top-level record, in the
 * target's format. "Missing" (the file does not exist) is distinguished from
 * "unreadable" (present but binary, malformed, or not a table/object at the
 * root) so the resolver can name the precise failure. JSON fragments parse with
 * the JSONC reader (comments/trailing commas, like every other agentplan
 * source); TOML fragments parse with the vendored smol-toml. A non-record root
 * (a bare array or scalar document) cannot supply named keys, so it is
 * unreadable, not an empty success.
 */
function readFragment(
  absolute: string,
  format: SettingsFormat,
): FragmentResult {
  if (!fs.existsSync(absolute)) return { status: 'missing' }

  let text: string
  try {
    text = readNativeSource(absolute)
  } catch (readError) {
    return {
      status: 'unreadable',
      reason:
        readError instanceof Error ? readError.message : String(readError),
    }
  }

  let parsed: unknown
  try {
    parsed = format === 'toml' ? parseToml(text) : parseJsonc(text)
  } catch (parseError) {
    return {
      status: 'unreadable',
      reason:
        parseError instanceof Error ? parseError.message : String(parseError),
    }
  }

  if (!isRecord(parsed)) {
    return {
      status: 'unreadable',
      reason: 'the fragment root is not a table/object of top-level keys',
    }
  }

  return { status: 'ok', record: parsed }
}

/**
 * Folds the layer-ordered `settings` entries (base…self) into the effective,
 * validated set of owned `(to, key)` bindings, mirroring `resolveHarnessFiles`
 * but keyed on the PAIR `(to, key)` instead of `to` alone. The ownership
 * identity is still `(to, key)`; the key SET for a materializing entry is
 * DISCOVERED from the fragment when `keys` is omitted, and DECLARED when `keys`
 * is present. `keys` and `drop` arrive RAW (`unknown`) from the declared config,
 * so a malformed shape (a non-array, an array with a non-string member, or the
 * removed `"*"` wildcard) is rejected here rather than silently normalized: a
 * typo can never quietly become a live own-all or a live tombstone.
 *
 * A single left-to-right pass drives the fold, with the per-key rules the
 * contract deferred enforced inline:
 * - a materializing entry `{ from, to }` binds each owned key of `to` to the
 *   fragment's value for that key. `keys` is OPTIONAL and materialize-only:
 *   omitted, the entry owns every top-level key present in the fragment (the key
 *   set is DISCOVERED from the fragment); an explicit array owns exactly that
 *   subset;
 * - a `{ to, drop: [...] }` tombstone deletes each named `(to, key)` binding.
 *   `drop` carries the keys to drop (a tombstone has no fragment to discover
 *   from); there is no `drop: true` / drop-all form, and a tombstone must not
 *   also carry `keys` (`keys` narrows OWNING, only alongside `from`);
 * - a later entry supersedes an earlier one, so drop-then-readd and cross-layer
 *   override both fall out of fold order without special cases.
 *
 * Diagnostics (none stop the fold):
 * - both `from` and `drop`, or neither → `settings-entry-shape` (error);
 * - both `keys` and `drop` on one entry → `settings-entry-shape` (error);
 * - `to` is not a known settings file → `settings-target-rejected` (error);
 * - a `keys` (materialize) or `drop` (tombstone) that is not an array, or the
 *   removed `"*"` keys wildcard → `settings-keys-invalid` (error; the whole entry
 *   is rejected). The wildcard error is the migration path: omit `keys` to own
 *   the whole fragment;
 * - an empty materialize `keys` array, or an empty tombstone `drop: []` (nothing
 *   to drop) → `settings-keys-required` (error);
 * - a non-string member of `keys` (materialize) or `drop` (tombstone) →
 *   `settings-keys-invalid` (error; the whole entry is rejected);
 * - a declared key another surface reserves → `settings-reserved-key` (error);
 * - a `from` that does not exist → `settings-source-missing` (error); a `from`
 *   that is binary/malformed/not a table → `settings-source-unreadable` (error);
 * - an explicitly declared key absent from the fragment → `settings-key-missing`
 *   (error; unreachable in own-all mode, where the key set comes FROM the
 *   fragment, so every owned key is present by construction);
 * - the same `(to, key)` twice in the SAME layer → `settings-duplicate-key`
 *   (error); across DIFFERENT layers it is a legal override (no diagnostic);
 * - a tombstone `(to, key)` with no live binding → `settings-drop-no-match`
 *   (warning).
 *
 * Every bound value passes through `expandHomeInValue`, so a leading `~` in any
 * of its strings becomes the generating user's home directory (per-machine
 * output from a shared fragment).
 *
 * A value's SHAPE is not inspected here. An array-free value (a scalar or a
 * wholly-authored object) is owned whole by the planner's owned-entry path; a
 * value that CONTAINS an array is routed by the planner to the
 * array-element merge, which owns the elements agentplan wrote and keeps the
 * user's.
 *
 * Each `from` fragment is read at most once PER FORMAT (cached by the pair
 * `(resolved absolute path, target format)`), so a fragment reused by a JSON
 * target and a TOML target is parsed once in each format, never cross-fed.
 * The returned `effective` list is in the deterministic order the surviving
 * `(to, key)` pairs were first bound during the fold.
 */
/**
 * One declared `sources.settings` entry, tagged with the id of the config layer
 * it came from (a base's path, or `"self"` for the top-level config). Three
 * forms, and `keys` and `drop` never coexist:
 * - `{ from, to }` materializes and owns EVERY top-level key of the fragment;
 * - `{ from, to, keys: [...] }` narrows owning to that subset;
 * - `{ to, drop: [...] }` is a per-key tombstone: stop inheriting exactly the
 *   keys named in `drop`.
 * `keys` is materialize-only (valid only alongside `from`) and narrows what an
 * entry OWNS; `drop` carries the keys a tombstone drops. `to` is the destination
 * config file and is always required. Structural only: the reserved-key /
 * non-scalar / keys-xor-drop rules live in the resolver, so `from`, `keys`, and
 * `drop` pass through as declared. Both `keys` and `drop` are preserved RAW
 * (`unknown`, ANY type): a malformed value (a non-array, an array with a
 * non-string member, or the removed `"*"` wildcard) is NOT normalized away here,
 * because it carries the ownership/drop identity, so it must reach the resolver
 * to be rejected loud rather than silently vanish into a live own-all or a live
 * tombstone.
 */
type SettingsEntry = {
  to: string
  from?: string
  keys?: unknown
  drop?: unknown
  layer: string
}

function resolveSettings(
  entries: SettingsEntry[],
  rootDir: string,
): { effective: ResolvedSetting[]; diagnostics: Diagnostic[] } {
  const diagnostics: Diagnostic[] = []
  const bindings = new Map<string, ResolvedSetting>()
  const seenPerLayer = new Set<string>()
  const fragmentCache = new Map<string, FragmentResult>()

  const pairKey = (canonicalTo: string, key: string): string =>
    `${canonicalTo}\0${key}`

  for (const entry of entries) {
    const attribution = attributeSettingsTarget(entry.to)

    if ('rejected' in attribution) {
      diagnostics.push(
        diagError(
          'settings-target-rejected',
          `settings entry targets "${entry.to}", which is not a settings file`,
          {
            source: entry.to,
            detail:
              `A settings entry may only own keys in a known harness config file (${SETTINGS_TARGET_PATHS}). ` +
              'Point "to" at one of those.',
          },
        ),
      )
      continue
    }

    const { format, reservedKeys } = attribution
    // Canonical identity for the fold: `./opencode.json` and `opencode.json`
    // are ONE (to, key) for override/drop. The raw `entry.to` is still stored on
    // the ResolvedSetting so the planner can flag a two-spelling ambiguity that
    // survives the fold; the write path is the canonical registry path.
    const canonicalTo = canonicalizeRootRelativePath(entry.to)
    const hasFrom = typeof entry.from === 'string'
    const hasKeys = entry.keys !== undefined
    const hasDrop = entry.drop !== undefined

    if (hasFrom && hasDrop) {
      diagnostics.push(
        diagError(
          'settings-entry-shape',
          `settings entry for "${entry.to}" has both "from" and "drop"`,
          {
            source: entry.to,
            detail:
              'An entry declares exactly one of "from" (a fragment to materialize keys from) or "drop" (the list of inherited keys to suppress), not both.',
          },
        ),
      )
      continue
    }

    if (!hasFrom && !hasDrop) {
      diagnostics.push(
        diagError(
          'settings-entry-shape',
          `settings entry for "${entry.to}" has neither "from" nor "drop"`,
          {
            source: entry.to,
            detail:
              'An entry must declare "from" (a fragment to materialize keys from) or "drop" (the list of inherited keys to suppress).',
          },
        ),
      )
      continue
    }

    // `keys` is EXCLUSIVELY a materialize-narrowing field, valid only alongside
    // `from`. A tombstone names its targets in `drop`, so carrying `keys` too is a
    // config error, not a second way to name the dropped keys. Checked BEFORE the
    // per-list shape validation so a masked `{ to, keys, drop }` (keys is now
    // preserved raw) is caught here, not swallowed by the drop path.
    if (hasKeys && hasDrop) {
      diagnostics.push(
        diagError(
          'settings-entry-shape',
          `settings entry for "${entry.to}" has both "keys" and "drop"`,
          {
            source: entry.to,
            detail:
              '"keys" narrows what a "from" entry owns; a tombstone names its keys in "drop". They never coexist.',
          },
        ),
      )
      continue
    }

    // Tombstone: suppress the listed inherited keys of `to`. `drop` arrives RAW
    // (`unknown`), so it MUST be a non-empty array of strings: it is the identity
    // of the keys to suppress, and a malformed shape (a bare `true`, a number, an
    // array with a non-string member) is a config error, not a key, so it rejects
    // the whole entry loud rather than being silently coerced away.
    if (hasDrop) {
      const rawDrop = entry.drop

      if (!Array.isArray(rawDrop)) {
        diagnostics.push(
          diagError(
            'settings-keys-invalid',
            `settings drop for "${entry.to}" is not an array`,
            {
              source: entry.to,
              detail:
                '"drop" must be an array of the top-level key names to drop. A non-array value (a bare "true", a number) is malformed config, so the whole tombstone is rejected.',
            },
          ),
        )
        continue
      }

      if (rawDrop.length === 0) {
        diagnostics.push(
          diagError(
            'settings-keys-required',
            `settings drop for "${entry.to}" declares an empty "drop" list`,
            {
              source: entry.to,
              detail:
                'A tombstone must name the inherited keys to drop; an empty "drop" list drops nothing. List the explicit inherited keys to suppress.',
            },
          ),
        )
        continue
      }

      if (!rawDrop.every((key): key is string => typeof key === 'string')) {
        diagnostics.push(
          diagError(
            'settings-keys-invalid',
            `settings drop for "${entry.to}" has a non-string "drop" member`,
            {
              source: entry.to,
              detail:
                '"drop" is the identity of the keys to suppress: every member must be a string naming an inherited top-level key. A non-string member is a malformed config, not a key, so the whole entry is rejected rather than the member silently dropped.',
            },
          ),
        )
        continue
      }

      for (const key of rawDrop) {
        const layerKey = `${entry.layer}\0${canonicalTo}\0${key}`

        if (seenPerLayer.has(layerKey)) {
          diagnostics.push(duplicateKeyDiagnostic(entry, key))
          continue
        }
        seenPerLayer.add(layerKey)

        // A reserved key is a HARD rejection regardless of operation: owning OR
        // dropping the co-hosted MCP block (or VS Code's `inputs`) is never legal,
        // even though a drop writes nothing. Without this the tombstone path would
        // bypass the reserved-key check the materializing path enforces and
        // silently "accept" the reserved key as a drop.
        if (reservedKeys.includes(key)) {
          diagnostics.push(reservedKeyDiagnostic(entry, key))
          continue
        }

        const pair = pairKey(canonicalTo, key)
        if (bindings.has(pair)) {
          bindings.delete(pair)
        } else {
          diagnostics.push(
            diagWarning(
              'settings-drop-no-match',
              `settings drop for "${entry.to}" key "${key}" matched no inherited binding`,
              {
                source: entry.to,
                detail:
                  'The tombstone suppresses a key that is not currently bound at this point in the extends chain, so it does nothing. It may be a typo or a base key that was already removed.',
              },
            ),
          )
        }
      }
      continue
    }

    // Materializing entry: read the fragment once and bind the resolved keys.
    // `hasFrom` guarantees a string `from`; re-narrow so the read runs without a
    // blind cast.
    if (typeof entry.from !== 'string') continue
    const from = entry.from

    // Narrow the raw declared `keys` (an `unknown`, absent when own-all) into the
    // validated `string[] | undefined` the materialize path works with. Absent
    // means own-all (the key set is discovered from the fragment below). When
    // present, `keys` MUST be a non-empty array of strings: it is the OWNERSHIP
    // IDENTITY, so a malformed shape (the removed `"*"` wildcard, a non-array, or
    // an array with a non-string member) is rejected loud (the whole entry binds
    // nothing) rather than silently coerced into a live own-all or a narrowed set.
    const rawKeys = entry.keys
    let keys: string[] | undefined
    if (rawKeys === undefined) {
      keys = undefined
    } else if (rawKeys === '*') {
      // The `"*"` wildcard was removed this branch. It gets a DEDICATED migration
      // error, never a silent own-all, so a config carrying the old spelling is
      // told exactly how to migrate.
      diagnostics.push(
        diagError(
          'settings-keys-invalid',
          `settings entry for "${entry.to}" uses the removed "keys" wildcard "*"`,
          {
            source: entry.to,
            detail:
              'The "*" wildcard was removed; omit "keys" to own the whole fragment. An explicit array narrows ownership to that subset of keys.',
          },
        ),
      )
      continue
    } else if (!Array.isArray(rawKeys)) {
      diagnostics.push(
        diagError(
          'settings-keys-invalid',
          `settings entry for "${entry.to}" has a non-array "keys"`,
          {
            source: entry.to,
            detail:
              '"keys" must be an array of top-level key names to own, or be omitted to own every top-level key present in the fragment. A non-array value (a number, a boolean) is malformed config, so the whole entry is rejected.',
          },
        ),
      )
      continue
    } else if (rawKeys.length === 0) {
      // The editor schema states this rule as `minItems: 1` on `keys`.
      diagnostics.push(
        diagError(
          'settings-keys-required',
          `settings entry for "${entry.to}" declares an empty "keys" list`,
          {
            source: entry.to,
            detail:
              '"keys" must name at least one top-level key to own, or be omitted to own every top-level key present in the fragment.',
          },
        ),
      )
      continue
    } else if (
      !rawKeys.every((key): key is string => typeof key === 'string')
    ) {
      diagnostics.push(
        diagError(
          'settings-keys-invalid',
          `settings entry for "${entry.to}" has a non-string "keys" member`,
          {
            source: entry.to,
            detail:
              '"keys" is the ownership identity: every member must be a string naming a top-level key to own. A non-string member is a malformed config, not a key, so the whole entry is rejected rather than the member silently dropped.',
          },
        ),
      )
      continue
    } else {
      keys = rawKeys
    }

    const absolute = resolveUserPath(rootDir, from)

    // Key the parse cache by (absolute, format), never path alone: one fragment
    // reused across a TOML target and a JSON target must be parsed in EACH
    // target's format.
    // A path-only key would hand the first parse's format to the second target,
    // accepting a malformed pair or rejecting a valid one.
    const cacheKey = `${format} ${absolute}`
    let fragment = fragmentCache.get(cacheKey)
    if (fragment === undefined) {
      fragment = readFragment(absolute, format)
      fragmentCache.set(cacheKey, fragment)
    }

    if (fragment.status === 'missing') {
      diagnostics.push(
        diagError(
          'settings-source-missing',
          `settings fragment not found: ${from}`,
          {
            source: from,
            detail: `The "from" fragment for "${entry.to}" does not exist on disk, so its keys cannot be read.`,
          },
        ),
      )
      continue
    }

    if (fragment.status === 'unreadable') {
      diagnostics.push(
        diagError(
          'settings-source-unreadable',
          `settings fragment could not be read: ${from}`,
          {
            source: from,
            detail: `${fragment.reason}. The "from" fragment for "${entry.to}" must be a ${format.toUpperCase()} table of top-level keys.`,
          },
        ),
      )
      continue
    }

    const record = fragment.record
    // Own-all when `keys` is omitted: the key set is DISCOVERED from the
    // fragment's top-level keys. An explicit list owns exactly that subset.
    const resolvedKeys = keys === undefined ? Object.keys(record) : keys

    for (const key of resolvedKeys) {
      const layerKey = `${entry.layer}\0${canonicalTo}\0${key}`

      if (seenPerLayer.has(layerKey)) {
        diagnostics.push(duplicateKeyDiagnostic(entry, key))
        continue
      }
      seenPerLayer.add(layerKey)

      if (reservedKeys.includes(key)) {
        diagnostics.push(reservedKeyDiagnostic(entry, key))
        continue
      }

      if (!Object.hasOwn(record, key)) {
        diagnostics.push(
          diagError(
            'settings-key-missing',
            `settings fragment "${from}" has no key "${key}"`,
            {
              source: from,
              detail: `The entry for "${entry.to}" declares key "${key}", but the fragment does not contain it.`,
            },
          ),
        )
        continue
      }

      const value = expandHomeInValue(record[key])

      bindings.set(pairKey(canonicalTo, key), {
        to: entry.to,
        key,
        value,
        format,
        from,
      })
    }
  }

  return { effective: [...bindings.values()], diagnostics }
}

/**
 * The reserved-key error, shared by the materializing and tombstone paths: a key
 * another surface of the file owns (the co-hosted MCP block key, or VS Code's
 * `inputs`) is a HARD rejection whether it is being OWNED or DROPPED — no double
 * owner, and a tombstone of a reserved key is never a legal drop.
 */
function reservedKeyDiagnostic(entry: SettingsEntry, key: string): Diagnostic {
  return diagError(
    'settings-reserved-key',
    `settings entry for "${entry.to}" targets reserved key "${key}"`,
    {
      source: entry.to,
      detail: `"${key}" is owned by another surface of this file (the MCP block key, or VS Code's "inputs"); settings must not double-own it. Remove it from this entry.`,
    },
  )
}

/**
 * The same-layer duplicate `(to, key)` error, shared by the materializing and
 * tombstone paths: two entries in ONE config layer claiming the same key of the
 * same file is a mistake, while the same pair across DIFFERENT layers is a legal
 * cross-layer override.
 */
function duplicateKeyDiagnostic(entry: SettingsEntry, key: string): Diagnostic {
  return diagError(
    'settings-duplicate-key',
    `settings declares key "${key}" of "${entry.to}" twice in the same config`,
    {
      source: entry.to,
      detail: `The layer "${entry.layer}" claims key "${key}" of the same file twice. A same-layer duplicate is a mistake; to override an inherited key, declare it once in the downstream config (a cross-layer override is legal).`,
    },
  )
}

export { resolveSettings, settingsEntriesSchema }
export type { ResolvedSetting, SettingsEntry }
