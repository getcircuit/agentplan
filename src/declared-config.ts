import fs from 'node:fs'

import { instructionPatterns } from './instruction-config.ts'
import {
  error as diagError,
  hasErrors,
  warning as diagWarning,
} from './diagnostics.ts'
import type { Diagnostic } from './diagnostics.ts'
import type { HarnessId } from './agents/contract.ts'
import { HARNESS_IDS, isHarnessId } from './agents/index.ts'
import type { HarnessFileEntry } from './harness-files-resolve.ts'
import { resolveUserPath } from './paths.ts'
import { isRecord, parseJsonc } from './validation.ts'
import { parseUserConfig } from './config-shape.ts'
import { mergeRawServers } from './mcp/config.ts'
import { validateMcpConfig } from './mcp/validator.ts'
import { overlaySkillPreferences } from './skills/skill-helpers.ts'
import {
  checkSkillPreferences,
  skillPreferenceProblemMessage,
} from './skills/skill-preferences.ts'
import type { SkillPreferenceProblem } from './skills/skill-preferences.ts'

// The single reader of what an agentplan config declares. Generation (strict,
// throws on invalid) and the UI read-state (tolerant, adds provenance) both
// build on this instead of each re-reading and re-merging the `extends` chain.
// It shapes declarations and, when asked for diagnostics, checks each base on
// its own; validation of the merged result stays with the callers.

/**
 * The normalized shape of one source family's declared roots. Skills use both
 * buckets (global links directly, scoped prefixes each name with its folder); custom agents are
 * global-only with no scoped concept, so they are a flat `string[]`, not a
 * bucket.
 */
type SourceBucket = { global: string[]; scoped: string[] }

/**
 * One normalized instruction declaration. Strings and bridge-only objects enter
 * this shape at the config boundary so the rest of the pipeline has one source
 * model. `harnesses: null` means the source is universal.
 */
type InstructionSource = {
  pattern: string
  harnesses: HarnessId[] | null
  /** Config layer that declared the source (`self` or an extends path). */
  layer: string
}

/** An instruction pattern to exclude in the selected outputs. Null selects every output. */
type InstructionExclusion = {
  pattern: string
  harnesses: HarnessId[] | null
}

/** Canonicalizes an instruction bridge set into registry order. */
function normalizeInstructionBridges(bridges: HarnessId[]): HarnessId[] {
  const selected = new Set(bridges)

  return HARNESS_IDS.filter((harnessId) => selected.has(harnessId))
}

/** The declared sections of one config layer, normalized to plain shapes. */
type ConfigLayer = {
  instructions: InstructionSource[]
  instructionExclusions: InstructionExclusion[]
  skillSources: SourceBucket
  customAgentSources: string[]
  /** Raw skill preference map (key -> "enabled"|"disabled"|"file:..."). */
  skills: Record<string, unknown>
  /** Raw server map; validation/merge is the caller's (resolveMcpConfig). */
  mcp: Record<string, unknown>
  /** Raw gate map; validation/merge is the caller's (resolveRootHarnesses). */
  harnesses: Record<string, unknown>
  /**
   * Declared harness-file entries, each tagged with this layer's id. Unlike the
   * other sections these do NOT resolve by the blind array concat: they carry
   * layer identity so the extends-resolution fold (`resolveHarnessFiles`) can
   * tell a same-layer duplicate (a mistake) from a cross-layer override (legal)
   * and honor repoint/drop. `mergeLayers` still concatenates them, preserving
   * base…self order and the per-entry `layer` tag the fold keys on.
   */
  harnessFiles: HarnessFileEntry[]
  /**
   * Declared `sources.settings` entries, each tagged with this layer's id. Like
   * `harnessFiles` these carry layer identity for the settings extends-fold
   * to distinguish a same-layer duplicate from a cross-layer
   * override at `(to, key)` granularity. `mergeLayers` concatenates them,
   * preserving base…self order and the per-entry `layer` tag.
   */
  settings: SettingsEntry[]
}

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

function stringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === 'string')
    : []
}

/** Normalizes valid instruction declarations; shape validation owns errors. */
function instructionEntries(
  raw: unknown,
  layer: string,
): Pick<ConfigLayer, 'instructions' | 'instructionExclusions'> {
  const entries = recordAt(raw, 'sources').instructions
  const instructions: InstructionSource[] = []
  const instructionExclusions: InstructionExclusion[] = []

  if (!Array.isArray(entries)) return { instructions, instructionExclusions }

  for (const entry of entries) {
    if (typeof entry === 'string') {
      if (entry.length > 0) {
        instructions.push({ pattern: entry, harnesses: null, layer })
      }
      continue
    }

    if (!isRecord(entry)) continue

    const bridges =
      Array.isArray(entry.harnesses) && entry.harnesses.every(isHarnessId)
        ? normalizeInstructionBridges(entry.harnesses)
        : null

    if (entry.harnesses !== undefined && bridges === null) continue

    if ('exclude' in entry) {
      for (const pattern of instructionPatterns(entry.exclude) ?? []) {
        instructionExclusions.push({ pattern, harnesses: bridges })
      }
    } else {
      for (const pattern of instructionPatterns(entry.include) ?? []) {
        instructions.push({ pattern, harnesses: bridges, layer })
      }
    }
  }

  return { instructions, instructionExclusions }
}

function recordAt(value: unknown, key: string): Record<string, unknown> {
  if (!isRecord(value)) return {}
  const nested = value[key]

  return isRecord(nested) ? nested : {}
}

/**
 * Extracts the declared `sources.harnessFiles` entries from one parsed config, tagging
 * each with `layer` so the extends fold can attribute it. Tolerant like the other
 * section extractors: a non-array `sources.harnessFiles` yields `[]`, and an entry
 * that is not an object or has no string `to` is skipped (it cannot be keyed in
 * the fold). Structural validation of `from`-xor-`drop` is deliberately left to
 * `resolveHarnessFiles`, so both fields pass through as declared.
 */
function harnessFileEntries(raw: unknown, layer: string): HarnessFileEntry[] {
  const files = recordAt(raw, 'sources').harnessFiles

  if (!Array.isArray(files)) return []

  const entries: HarnessFileEntry[] = []

  for (const item of files) {
    if (!isRecord(item) || typeof item.to !== 'string') continue

    const entry: HarnessFileEntry = { to: item.to, layer }

    if (typeof item.from === 'string') entry.from = item.from
    if (item.drop === true) entry.drop = true

    entries.push(entry)
  }

  return entries
}

/**
 * Extracts the declared `sources.settings` entries from one parsed config,
 * tagging each with `layer` so the extends fold can attribute it. Tolerant like
 * `harnessFileEntries`: a non-array `sources.settings` yields `[]`, and an entry
 * that is not an object or has no string `to` is skipped (it cannot be keyed).
 * `from` is captured only when a string; `keys` and `drop` pass through RAW (ANY
 * type) whenever present, so a non-array `keys`/`drop` (a bare `true`, a number,
 * the removed `"*"` wildcard) is preserved, NOT dropped. This is deliberate: a
 * malformed `keys`/`drop` carries the ownership/drop identity, so it must reach
 * the resolver to be rejected loud rather than silently normalize into a live
 * own-all or a live tombstone. The reserved / non-scalar / keys-xor-drop / shape
 * validation is left to the resolver.
 */
function settingsEntries(raw: unknown, layer: string): SettingsEntry[] {
  const settings = recordAt(raw, 'sources').settings

  if (!Array.isArray(settings)) return []

  const entries: SettingsEntry[] = []

  for (const item of settings) {
    if (!isRecord(item) || typeof item.to !== 'string') continue

    const entry: SettingsEntry = { to: item.to, layer }

    if (typeof item.from === 'string') entry.from = item.from
    if (item.keys !== undefined) entry.keys = item.keys
    if (item.drop !== undefined) entry.drop = item.drop

    entries.push(entry)
  }

  return entries
}

function emptyLayer(): ConfigLayer {
  return {
    instructions: [],
    instructionExclusions: [],
    skillSources: { global: [], scoped: [] },
    customAgentSources: [],
    skills: {},
    mcp: {},
    harnesses: {},
    harnessFiles: [],
    settings: [],
  }
}

/**
 * Extracts the declared sections from one parsed agentplan config object.
 * `layer` is the id stamped on every `harnessFiles` entry so the extends fold
 * can attribute it — a base's declared path, or the default `"self"` for the
 * top-level config.
 */
function configLayer(raw: unknown, layer = 'self'): ConfigLayer {
  const sources = recordAt(raw, 'sources')
  const skillSources = recordAt(sources, 'skills')

  return {
    ...instructionEntries(raw, layer),
    skillSources: {
      global: stringArray(skillSources.global),
      scoped: stringArray(skillSources.scoped),
    },
    customAgentSources: stringArray(sources.customAgents),
    skills: recordAt(raw, 'skills'),
    mcp: recordAt(raw, 'mcp'),
    harnesses: recordAt(raw, 'harnesses'),
    harnessFiles: harnessFileEntries(raw, layer),
    settings: settingsEntries(raw, layer),
  }
}

/** Concatenates two layers; the caller decides the precedence order. */
function mergeLayers(base: ConfigLayer, next: ConfigLayer): ConfigLayer {
  return {
    instructions: [...base.instructions, ...next.instructions],
    instructionExclusions: [
      ...base.instructionExclusions,
      ...next.instructionExclusions,
    ],
    skillSources: {
      global: [...base.skillSources.global, ...next.skillSources.global],
      scoped: [...base.skillSources.scoped, ...next.skillSources.scoped],
    },
    customAgentSources: [
      ...base.customAgentSources,
      ...next.customAgentSources,
    ],
    skills: overlaySkillPreferences(base.skills, next.skills),
    mcp: mergeRawServers(base.mcp, next.mcp),
    harnesses: { ...base.harnesses, ...next.harnesses },
    // Concatenation preserves base…self order and the per-entry `layer` tag, so
    // the fold sees harness-file entries in resolution order without the blind
    // concat erasing which layer each came from.
    harnessFiles: [...base.harnessFiles, ...next.harnessFiles],
    // Same as harnessFiles: concatenation preserves base…self order and the
    // per-entry `layer` tag the settings fold keys on.
    settings: [...base.settings, ...next.settings],
  }
}

/**
 * Narrows an untyped `extends` value to the normalized `string[]` the loader
 * walks. A string becomes a one-element array; an array is filtered to its
 * string members; anything else is empty. The single place `extends` is parsed,
 * so callers never blind-cast it.
 */
function normalizeExtends(value: unknown): string[] {
  return typeof value === 'string' ? [value] : stringArray(value)
}

/**
 * Reads one `extends` base file, distinguishing "missing" from "declared but
 * unreadable". A base the user explicitly listed must never be dropped in
 * silence: when it is absent, emit `config-base-not-found`; when it exists but
 * fails to parse, emit `config-base-malformed-json` (carrying the path and the
 * parse error). Both are errors: mutation callers must reject incomplete
 * inheritance before planning removals. `diagnostics` is an optional sink;
 * tolerant readers (UI/state) omit it and receive the available content.
 */
function readConfigFile(
  absolute: string,
  displayPath: string,
  diagnostics?: Diagnostic[],
): unknown {
  if (!fs.existsSync(absolute)) {
    diagnostics?.push(
      diagError(
        'config-base-not-found',
        `extends base not found: ${displayPath}`,
        {
          source: displayPath,
          detail:
            'Restore the declared base or remove it from extends before generating files.',
        },
      ),
    )

    return null
  }

  try {
    const parsed = parseJsonc(fs.readFileSync(absolute, 'utf8'))

    if (diagnostics) {
      const shapeDiagnostics = parseUserConfig(parsed).diagnostics

      for (const diagnostic of shapeDiagnostics) {
        diagnostics.push({ ...diagnostic, source: displayPath })
      }

      if (hasErrors(shapeDiagnostics)) return null
    }

    // `extends` resolves one level only (see loadInheritedConfig): a base that
    // itself declares `extends` has that inner chain silently dropped. Surface
    // it so the user knows the grandparent's content was not inherited, instead
    // of debugging a mysteriously incomplete config.
    if (isRecord(parsed) && parsed.extends !== undefined) {
      diagnostics?.push(
        diagWarning(
          'config-base-truncated-extends',
          `extends base declares its own extends: ${displayPath}`,
          {
            source: displayPath,
            detail:
              'Resolution is one level deep, so the inner extends is ignored and the config it points to was not inherited. Inline the needed sources into this base or into the top-level config.',
          },
        ),
      )
    }

    return parsed
  } catch (parseError) {
    const parseMessage =
      parseError instanceof Error ? parseError.message : String(parseError)

    diagnostics?.push(
      diagError(
        'config-base-malformed-json',
        `extends base failed to parse: ${displayPath}`,
        {
          source: displayPath,
          detail: `${parseMessage}. Repair the declared base before generating files.`,
        },
      ),
    )

    return null
  }
}

/**
 * The merged declared sections of the config(s) reached via `extends`, read one
 * level deep. A base that itself extends another base is not chased; that
 * matches generation's single-level merge today. `extends` may be a string or
 * an array of strings. When `diagnostics` is supplied, a declared base that is
 * missing or malformed is reported (and its content dropped) rather than
 * silently ignored.
 */
function loadInheritedConfig(
  rootDir: string,
  extendsValue: unknown,
  diagnostics?: Diagnostic[],
): ConfigLayer {
  let merged = emptyLayer()

  for (const relative of normalizeExtends(extendsValue)) {
    const absolute = resolveUserPath(rootDir, relative)
    const raw = readConfigFile(absolute, relative, diagnostics)

    if (diagnostics) {
      const valueDiagnostics = baseValueDiagnostics(raw, merged.mcp, relative)

      diagnostics.push(...valueDiagnostics)
      if (hasErrors(valueDiagnostics)) continue
    }

    merged = mergeLayers(
      merged,
      // The base's declared path is its stable layer id for the harness-file
      // fold, distinguishing a same-layer duplicate from a cross-layer override.
      configLayer(raw, relative),
    )
  }

  return merged
}

/**
 * A config's `extends` bases, loaded once per command: the merged layer and
 * every problem found while loading them, each at its own severity. A command
 * reads it once and hands the layer to every surface, so the bases are read
 * once and their problems reported once.
 */
type InheritedConfig = {
  layer: ConfigLayer
  diagnostics: Diagnostic[]
}

/**
 * Loads a config's `extends` bases. A base that is missing, malformed or
 * rejected is reported in `diagnostics` and left out of the layer.
 */
function readInheritedConfig(
  rootDir: string,
  extendsValue: unknown,
): InheritedConfig {
  const diagnostics: Diagnostic[] = []
  const layer = loadInheritedConfig(rootDir, extendsValue, diagnostics)

  return { layer, diagnostics }
}

/** The diagnostic code for each problem a skill preference can have. */
const skillProblemCode: Record<SkillPreferenceProblem, Diagnostic['code']> = {
  'unknown-prefix': 'skill-preference-unknown-prefix',
  key: 'skills-policy-preference-key',
  value: 'config-shape-skills',
  'file-path-empty': 'config-shape-skills',
  'file-path-url': 'config-shape-skills',
  'file-pin-selector': 'config-shape-skills',
}

/**
 * Errors for the `skills` and `mcp` values one base declares, each naming the
 * base. A base is checked on its own before it merges, because a later layer
 * that redefines a key or sets `"*"` would hide the base's mistake. Its
 * servers are checked as they resolve over `inheritedServers` (the earlier
 * bases), so a base may turn off a server an earlier base defines.
 */
function baseValueDiagnostics(
  raw: unknown,
  inheritedServers: Record<string, unknown>,
  displayPath: string,
): Diagnostic[] {
  if (!isRecord(raw)) return []

  const diagnostics: Diagnostic[] = []

  for (const finding of checkSkillPreferences(raw.skills).findings) {
    diagnostics.push(
      diagError(
        skillProblemCode[finding.problem],
        skillPreferenceProblemMessage(finding),
        { source: displayPath },
      ),
    )
  }

  const declaredServers = raw.mcp
  const resolvedServers = isRecord(declaredServers)
    ? mergeRawServers(inheritedServers, declaredServers)
    : {}
  const mcpResult = validateMcpConfig(
    isRecord(declaredServers)
      ? Object.fromEntries(
          Object.keys(declaredServers).map((name) => [
            name,
            resolvedServers[name],
          ]),
        )
      : declaredServers,
  )

  if (!mcpResult.ok) {
    for (const issue of mcpResult.errors) {
      diagnostics.push(
        diagError('mcp-config-invalid', `${issue.path}: ${issue.message}`, {
          source: displayPath,
        }),
      )
    }
  }

  return diagnostics
}

export {
  type ConfigLayer,
  type InheritedConfig,
  type InstructionExclusion,
  type InstructionSource,
  type SettingsEntry,
  type SourceBucket,
  configLayer,
  emptyLayer,
  loadInheritedConfig,
  mergeLayers,
  normalizeExtends,
  normalizeInstructionBridges,
  readConfigFile,
  readInheritedConfig,
}
