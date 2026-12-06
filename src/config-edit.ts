import { modify, applyEdits, parse } from './vendor/jsonc-parser.mjs'
import type { JSONPath } from './vendor/jsonc-parser.mjs'
import {
  hasUnknownPrefix,
  unknownPrefixKeyMessage,
  skillPreferenceKeyPattern,
} from './skills/skill-preferences.ts'
import { HARNESSES, isHarnessId } from './agents/index.ts'
import {
  instructionPatterns,
  instructionBridgeHarnesses,
} from './instruction-config.ts'
import type { HarnessId } from './agents/contract.ts'
import { normalizeInstructionBridges } from './declared-config.ts'
import { preferenceKeyIdentity } from './skills/skill-helpers.ts'
import { isRecord } from './validation.ts'

/**
 * A single typed mutation of agentplan.jsonc. Every config edit the CLI and UI
 * make flows through one of these, so the surface that can change the config is
 * a closed, reviewable set rather than ad-hoc string surgery.
 *
 * `skill.unset` removes a preference key entirely (back to whatever a wildcard
 * or the base config resolves it to); it is deliberately distinct from setting
 * it to "disabled", which writes an explicit override.
 */
type Exposure = 'global' | 'scoped'

/**
 * `mcp.set` writes a whole server definition (add; a `{ enabled: false }` stub
 * suppresses an inherited server). `mcp.edit` patches individual fields of an
 * existing server and is the only safe way to edit one with secrets: it touches
 * only the named paths, so env/header values the UI never saw are preserved
 * (a whole-def rewrite would clear them). `mcp.enable` flips just the enabled
 * flag. Source ops edit the `sources` arrays in place.
 */
type ConfigOp =
  | { kind: 'skill.set'; key: string; state: 'disabled' | 'enabled' }
  | { kind: 'skill.unset'; key: string }
  | { kind: 'skillset.set'; name: string; state: 'disabled' | 'enabled' }
  | { kind: 'harness.set'; harnessId: string; state: 'disabled' | 'enabled' }
  | { kind: 'harness.unset'; harnessId: string }
  | { kind: 'source.skill.add'; exposure: Exposure; path: string }
  | { kind: 'source.skill.remove'; exposure: Exposure; path: string }
  | { kind: 'source.instruction.add'; pattern: string; harnesses?: HarnessId[] }
  | {
      kind: 'source.instruction.remove'
      pattern: string
      harnesses?: HarnessId[]
    }
  | { kind: 'mcp.set'; name: string; server: Record<string, unknown> }
  | { kind: 'mcp.edit'; name: string; changes: McpServerEdit }
  | { kind: 'mcp.remove'; name: string }
  | { kind: 'mcp.enable'; name: string; enabled: boolean }
  // Removes every override the dashboard shows (skills, harnesses, mcp, skill
  // and instruction sources), reverting those surfaces to the `extends` base.
  // `extends`, `$schema` and the other `sources` keys are kept; this is the
  // global counterpart to per-row reset.
  | { kind: 'config.reset' }

/**
 * A field-level patch of an MCP server. Each present key is written at its own
 * path; absent keys are left untouched. A scalar set to `null` clears that
 * field. For `env`/`headers`, each entry is applied per key: a value sets or
 * adds it, `null` removes just that key. Values for keys not listed survive, so
 * editing a server's command never drops its secrets.
 */
type McpServerEdit = {
  command?: string | null
  args?: string[] | null
  cwd?: string | null
  url?: string | null
  env?: Record<string, string | null>
  headers?: Record<string, string | null>
}

type ConfigEditResult =
  | { ok: true; text: string; changed: boolean }
  | { ok: false; error: string }

/** One JSONC modification. A list of these applies as a single logical edit. */
type SingleEdit = { path: JSONPath; value: unknown; isArrayInsertion?: boolean }

type EditPlan = { edits: SingleEdit[] } | { error: string }

const skillsetNamePattern = /^[a-z0-9-]+$/
const mcpNamePattern = /^[A-Za-z0-9][A-Za-z0-9._-]*$/
/** The top-level config keys that hold user overrides, cleared by config.reset. */
const OVERRIDE_SECTIONS = ['skills', 'harnesses', 'mcp'] as const
/**
 * The `sources` keys the dashboard edits and counts as overrides, cleared by
 * config.reset. Other `sources` keys (harness files, settings, custom agents)
 * have no dashboard control, so reset keeps them.
 */
const OVERRIDE_SOURCES = ['skills', 'instructions'] as const
const HARNESS_IDS = new Set<string>(HARNESSES.map((harness) => harness.id))
/** Reads the array currently at a config path, or an empty array if it is missing. */
function arrayAt(configText: string, path: readonly string[]): unknown[] {
  let node: unknown = parse(configText)

  for (const key of path) {
    if (!isRecord(node)) return []
    node = node[key]
  }

  return Array.isArray(node) ? node : []
}

/**
 * The `skills` keys already in the config that name the same rule as `key`,
 * in file order. `./x` and `x` are one path key, so editing either spelling
 * updates the key the file already has.
 */
function sameSkillKeys(configText: string, key: string): string[] {
  const config: unknown = parse(configText)
  const skills = isRecord(config) ? config.skills : undefined

  if (!isRecord(skills)) return []

  const identity = preferenceKeyIdentity(key)

  return Object.keys(skills).filter(
    (existing) => preferenceKeyIdentity(existing) === identity,
  )
}

/** A plan made of one edit, the common case. */
function one(edit: SingleEdit): EditPlan {
  return { edits: [edit] }
}

function validInstructionBridges(bridges: HarnessId[]): boolean {
  return (
    bridges.length > 0 &&
    new Set(bridges).size === bridges.length &&
    bridges.every((bridge) => instructionBridgeHarnesses.includes(bridge))
  )
}

/** Plans an append into a config array (idempotent: a value already present is a no-op). */
function planArrayAdd(
  configText: string,
  arrayPath: string[],
  value: string,
): EditPlan {
  const items = arrayAt(configText, arrayPath)

  if (items.includes(value)) return one({ path: arrayPath, value: items })
  return one({
    path: [...arrayPath, items.length],
    value,
    isArrayInsertion: true,
  })
}

/** Plans removal of a value from a config array, or an error when it is absent. */
function planArrayRemove(
  configText: string,
  arrayPath: string[],
  value: string,
): EditPlan {
  const index = arrayAt(configText, arrayPath).indexOf(value)

  if (index === -1) return { error: `Not found: ${value}` }
  return one({ path: [...arrayPath, index], value: undefined })
}

function sameBridgeSet(value: unknown, bridges: HarnessId[]): boolean {
  if (!Array.isArray(value) || !value.every(isHarnessId)) return false

  return (
    normalizeInstructionBridges(value).join('\0') ===
    normalizeInstructionBridges(bridges).join('\0')
  )
}

function instructionEntryMatches(
  value: unknown,
  pattern: string,
  bridges: HarnessId[] | undefined,
): boolean {
  if (typeof value === 'string') return !bridges && value === pattern
  if (!isRecord(value) || 'exclude' in value) return false

  const sameAudience = bridges
    ? sameBridgeSet(value.harnesses, bridges)
    : value.harnesses === undefined
  return (
    sameAudience &&
    instructionPatterns(value.include)?.includes(pattern) === true
  )
}

function planInstructionAdd(
  configText: string,
  pattern: string,
  bridges: HarnessId[] | undefined,
): EditPlan {
  const arrayPath = ['sources', 'instructions']
  const items = arrayAt(configText, arrayPath)
  const normalizedBridges = bridges
    ? normalizeInstructionBridges(bridges)
    : undefined

  if (
    items.some((item) =>
      instructionEntryMatches(item, pattern, normalizedBridges),
    )
  ) {
    return { edits: [] }
  }

  return one({
    path: [...arrayPath, items.length],
    value: normalizedBridges
      ? { include: pattern, harnesses: normalizedBridges }
      : pattern,
    isArrayInsertion: true,
  })
}

function planInstructionRemove(
  configText: string,
  pattern: string,
  bridges: HarnessId[] | undefined,
): EditPlan {
  const arrayPath = ['sources', 'instructions']
  const entries = arrayAt(configText, arrayPath)
  const edits: SingleEdit[] = []

  for (const [index, entry] of entries.entries()) {
    if (!instructionEntryMatches(entry, pattern, bridges)) continue

    const entryPath = [...arrayPath, index]
    const include = isRecord(entry) ? entry.include : undefined

    if (Array.isArray(include) && include.some((item) => item !== pattern)) {
      for (const [patternIndex, item] of include.entries()) {
        if (item === pattern) {
          edits.push({
            path: [...entryPath, 'include', patternIndex],
            value: undefined,
          })
        }
      }
    } else {
      edits.push({ path: entryPath, value: undefined })
    }
  }

  if (edits.length === 0) return { error: `Not found: ${pattern}` }

  // Delete higher array indexes first so remaining edit paths stay valid.
  return { edits: edits.reverse() }
}

/**
 * Plans the per-path edits for an MCP field patch. Scalars (and `args`) write at
 * their own path, clearing on `null`; `env`/`headers` write one path per key so
 * unlisted keys, including unseen secrets, are preserved.
 */
function planMcpEdit(name: string, changes: McpServerEdit): EditPlan {
  const base = ['mcp', name]
  const edits: SingleEdit[] = []
  const clearable = (value: unknown) => (value === null ? undefined : value)

  for (const field of ['command', 'cwd', 'url', 'args'] as const) {
    if (field in changes) {
      edits.push({ path: [...base, field], value: clearable(changes[field]) })
    }
  }

  for (const bag of ['env', 'headers'] as const) {
    const record = changes[bag]

    if (!record) continue
    for (const [key, value] of Object.entries(record)) {
      if (key.trim() === '') return { error: `Empty ${bag} key` }
      edits.push({ path: [...base, bag, key], value: clearable(value) })
    }
  }

  return { edits }
}

/** Maps an op to the JSON path and value to write, or an error if the op is invalid. */
function planEdit(op: ConfigOp, configText: string): EditPlan {
  // eslint-disable-next-line default-case -- The return type requires every configuration operation to be handled.
  switch (op.kind) {
    case 'skill.set': {
      if (hasUnknownPrefix(op.key)) {
        return { error: unknownPrefixKeyMessage(op.key) }
      }

      if (!skillPreferenceKeyPattern.test(op.key)) {
        return { error: `Invalid skill key: ${op.key}` }
      }

      const [existingKey = op.key] = sameSkillKeys(configText, op.key)

      return one({ path: ['skills', existingKey], value: op.state })
    }
    case 'skill.unset': {
      // A namespace key can still be removed, since generate rejects it.
      if (
        !skillPreferenceKeyPattern.test(op.key) &&
        !hasUnknownPrefix(op.key)
      ) {
        return { error: `Invalid skill key: ${op.key}` }
      }

      const keys = sameSkillKeys(configText, op.key)

      // jsonc-parser removes a property when the value is undefined.
      return {
        edits: (keys.length > 0 ? keys : [op.key]).map((key) => ({
          path: ['skills', key],
          value: undefined,
        })),
      }
    }
    case 'skillset.set':
      if (!skillsetNamePattern.test(op.name)) {
        return { error: `Invalid skillset name: ${op.name}` }
      }

      return one({ path: ['skills', `skillset:${op.name}`], value: op.state })
    case 'harness.set':
      if (!HARNESS_IDS.has(op.harnessId)) {
        return { error: `Unknown harness: ${op.harnessId}` }
      }

      return one({ path: ['harnesses', op.harnessId], value: op.state })
    case 'harness.unset':
      if (!HARNESS_IDS.has(op.harnessId)) {
        return { error: `Unknown harness: ${op.harnessId}` }
      }

      // Removing the key reverts the gate to inherit (default detection).
      return one({ path: ['harnesses', op.harnessId], value: undefined })
    case 'source.skill.add':
      if (!op.path) return { error: 'Source path is required' }
      return planArrayAdd(
        configText,
        ['sources', 'skills', op.exposure],
        op.path,
      )
    case 'source.skill.remove':
      return planArrayRemove(
        configText,
        ['sources', 'skills', op.exposure],
        op.path,
      )
    case 'source.instruction.add':
      if (!op.pattern) return { error: 'Pattern is required' }
      if (op.harnesses && !validInstructionBridges(op.harnesses)) {
        return {
          error:
            'Bridges must be unique harnesses with a dedicated instruction bridge',
        }
      }
      return planInstructionAdd(configText, op.pattern, op.harnesses)
    case 'source.instruction.remove':
      return planInstructionRemove(configText, op.pattern, op.harnesses)
    case 'mcp.set':
      if (!mcpNamePattern.test(op.name)) {
        return { error: `Invalid server name: ${op.name}` }
      }

      return one({ path: ['mcp', op.name], value: op.server })
    case 'mcp.edit':
      if (!mcpNamePattern.test(op.name)) {
        return { error: `Invalid server name: ${op.name}` }
      }

      return planMcpEdit(op.name, op.changes)
    case 'mcp.remove':
      if (!mcpNamePattern.test(op.name)) {
        return { error: `Invalid server name: ${op.name}` }
      }

      return one({ path: ['mcp', op.name], value: undefined })
    case 'mcp.enable':
      if (!mcpNamePattern.test(op.name)) {
        return { error: `Invalid server name: ${op.name}` }
      }

      return one({ path: ['mcp', op.name, 'enabled'], value: op.enabled })
    case 'config.reset':
      return planReset(configText)
  }
}

/**
 * Plans config.reset: drops each override section and the managed `sources`
 * keys. When `sources` holds nothing else, the whole key goes so no empty
 * object is left behind. `extends`, `$schema` and comments survive.
 */
function planReset(configText: string): EditPlan {
  const edits: SingleEdit[] = OVERRIDE_SECTIONS.map((section) => ({
    path: [section],
    value: undefined,
  }))
  const parsed: unknown = parse(configText)
  const sources = isRecord(parsed) ? parsed.sources : undefined

  if (!isRecord(sources)) return { edits }

  const managed = new Set<string>(OVERRIDE_SOURCES)
  const keepsOtherSources = Object.keys(sources).some(
    (key) => !managed.has(key),
  )

  if (!keepsOtherSources) {
    return { edits: [...edits, { path: ['sources'], value: undefined }] }
  }

  for (const key of OVERRIDE_SOURCES) {
    if (key in sources) edits.push({ path: ['sources', key], value: undefined })
  }

  return { edits }
}

/** Detects formatting so inserts match the file: real newline style, two-space indent. */
function detectFormatting(text: string) {
  return {
    tabSize: 2,
    insertSpaces: true,
    eol: text.includes('\r\n') ? '\r\n' : '\n',
  }
}

/**
 * Applies one op to agentplan.jsonc text, preserving comments and formatting via
 * the vendored jsonc-parser. Pure: text in, text out, no file I/O. The single
 * editor both frontends and the pipeline build on.
 */
function editConfig(configText: string, op: ConfigOp): ConfigEditResult {
  const plan = planEdit(op, configText)

  if ('error' in plan) {
    return { ok: false, error: plan.error }
  }

  const formattingOptions = detectFormatting(configText)

  try {
    // Apply edits in sequence: each modify reads the text the previous one
    // produced, so multi-field patches (mcp.edit) compose correctly.
    let text = configText

    for (const edit of plan.edits) {
      const edits = modify(text, edit.path, edit.value, {
        formattingOptions,
        isArrayInsertion: edit.isArrayInsertion,
      })

      text = applyEdits(text, edits)
    }

    return { ok: true, text, changed: text !== configText }
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    }
  }
}

export { editConfig, type ConfigOp, type McpServerEdit }
