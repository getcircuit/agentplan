import fs from 'node:fs'
import path from 'node:path'

import type { Diagnostic } from './diagnostics.ts'
import { warning as diagWarning } from './diagnostics.ts'
import { isRecord, parseJsonc } from './validation.ts'

// The single reader of what an agentplan config declares. Generation (strict,
// throws on invalid) and the UI read-state (tolerant, adds provenance) both
// build on this instead of each re-reading and re-merging the `extends` chain.
// It only parses and shapes declarations; validation stays with the callers.

/**
 * The normalized shape of one source family's declared roots. Skills use both
 * buckets (global links directly, scoped namespaces per repo); custom agents are
 * global-only with no scoped concept, so they are a flat `string[]` (the same
 * shape as `instructions`), not a bucket.
 */
type SourceBucket = { global: string[]; scoped: string[] }

/** The declared sections of one config layer, normalized to plain shapes. */
type ConfigLayer = {
  instructions: string[]
  skillSources: SourceBucket
  customAgentSources: string[]
  /** Raw skill preference map (key -> "enabled"|"disabled"|"file:..."). */
  skills: Record<string, unknown>
  /** Raw server map; validation/merge is the caller's (resolveMcpConfig). */
  mcp: Record<string, unknown>
  /** Raw gate map; validation/merge is the caller's (resolveRootTargets). */
  targets: Record<string, unknown>
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === 'string')
    : []
}

function recordAt(value: unknown, key: string): Record<string, unknown> {
  if (!isRecord(value)) return {}
  const nested = value[key]

  return isRecord(nested) ? nested : {}
}

function emptyLayer(): ConfigLayer {
  return {
    instructions: [],
    skillSources: { global: [], scoped: [] },
    customAgentSources: [],
    skills: {},
    mcp: {},
    targets: {},
  }
}

/** Extracts the declared sections from one parsed agentplan config object. */
function configLayer(raw: unknown): ConfigLayer {
  const sources = recordAt(raw, 'sources')
  const skillSources = recordAt(sources, 'skills')

  return {
    instructions: stringArray(sources.instructions),
    skillSources: {
      global: stringArray(skillSources.global),
      scoped: stringArray(skillSources.scoped),
    },
    customAgentSources: stringArray(sources.customAgents),
    skills: recordAt(raw, 'skills'),
    mcp: recordAt(raw, 'mcp'),
    targets: recordAt(raw, 'targets'),
  }
}

/** Concatenates two layers; the caller decides the precedence order. */
function mergeLayers(base: ConfigLayer, next: ConfigLayer): ConfigLayer {
  return {
    instructions: [...base.instructions, ...next.instructions],
    skillSources: {
      global: [...base.skillSources.global, ...next.skillSources.global],
      scoped: [...base.skillSources.scoped, ...next.skillSources.scoped],
    },
    customAgentSources: [
      ...base.customAgentSources,
      ...next.customAgentSources,
    ],
    skills: { ...base.skills, ...next.skills },
    mcp: { ...base.mcp, ...next.mcp },
    targets: { ...base.targets, ...next.targets },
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
 * parse error). Either way the returned layer is empty, so the caller reports
 * the inherited content as dropped instead of shipping a config that silently
 * lost it. `diagnostics` is an optional sink; tolerant readers (UI/state) omit
 * it and keep the old best-effort behavior.
 */
function readConfigFile(
  absolute: string,
  displayPath: string,
  diagnostics?: Diagnostic[],
): unknown {
  if (!fs.existsSync(absolute)) {
    diagnostics?.push(
      diagWarning(
        'config-base-not-found',
        `extends base not found: ${displayPath}`,
        {
          source: displayPath,
          detail:
            'The base is declared in extends but does not exist on disk; its inherited instructions, MCP servers, and skills were dropped.',
        },
      ),
    )

    return null
  }

  try {
    const parsed = parseJsonc(fs.readFileSync(absolute, 'utf8'))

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
      diagWarning(
        'config-base-malformed-json',
        `extends base failed to parse: ${displayPath}`,
        {
          source: displayPath,
          detail: `${parseMessage}. Its inherited instructions, MCP servers, and skills were dropped.`,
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
    const absolute = path.isAbsolute(relative)
      ? relative
      : path.resolve(rootDir, relative)

    merged = mergeLayers(
      merged,
      configLayer(readConfigFile(absolute, relative, diagnostics)),
    )
  }

  return merged
}

export {
  type ConfigLayer,
  type SourceBucket,
  configLayer,
  emptyLayer,
  loadInheritedConfig,
  normalizeExtends,
}
