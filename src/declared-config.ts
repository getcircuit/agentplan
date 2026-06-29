import fs from 'node:fs'
import path from 'node:path'

import { parse } from './vendor/jsonc-parser.mjs'
import { isRecord } from './validation.ts'

// The single reader of what an agentplan config declares. Generation (strict,
// throws on invalid) and the UI read-state (tolerant, adds provenance) both
// build on this instead of each re-reading and re-merging the `extends` chain.
// It only parses and shapes declarations; validation stays with the callers.

/**
 * The normalized shape of one source family's declared roots. Skills use both
 * buckets (global links directly, scoped namespaces per repo); custom agents are
 * global-only, so their normalized shape is `Pick<SourceBucket, 'global'>` and a
 * declared `scoped` key is rejected by the custom-agents config validator.
 */
type SourceBucket = { global: string[]; scoped: string[] }

/** The declared sections of one config layer, normalized to plain shapes. */
type ConfigLayer = {
  instructions: string[]
  skillSources: SourceBucket
  customAgentSources: Pick<SourceBucket, 'global'>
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
    customAgentSources: { global: [] },
    skills: {},
    mcp: {},
    targets: {},
  }
}

/** Extracts the declared sections from one parsed agentplan config object. */
function configLayer(raw: unknown): ConfigLayer {
  const sources = recordAt(raw, 'sources')
  const skillSources = recordAt(sources, 'skills')
  const customAgentSources = recordAt(sources, 'customAgents')
  return {
    instructions: stringArray(sources.instructions),
    skillSources: {
      global: stringArray(skillSources.global),
      scoped: stringArray(skillSources.scoped),
    },
    customAgentSources: {
      global: stringArray(customAgentSources.global),
    },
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
    customAgentSources: {
      global: [
        ...base.customAgentSources.global,
        ...next.customAgentSources.global,
      ],
    },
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

/** Reads a JSON/JSONC file, tolerating absence and parse errors. */
function readConfigFile(absolute: string): unknown {
  if (!fs.existsSync(absolute)) return null
  try {
    return parse(fs.readFileSync(absolute, 'utf8'))
  } catch {
    return null
  }
}

/**
 * The merged declared sections of the config(s) reached via `extends`, read one
 * level deep. A base that itself extends another base is not chased; that
 * matches generation's single-level merge today. `extends` may be a string or
 * an array of strings.
 */
function loadInheritedConfig(
  rootDir: string,
  extendsValue: unknown,
): ConfigLayer {
  let merged = emptyLayer()
  for (const relative of normalizeExtends(extendsValue)) {
    const absolute = path.isAbsolute(relative)
      ? relative
      : path.resolve(rootDir, relative)
    merged = mergeLayers(merged, configLayer(readConfigFile(absolute)))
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
