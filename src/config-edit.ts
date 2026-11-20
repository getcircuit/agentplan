import { modify, applyEdits, parse } from './vendor/jsonc-parser.mjs'
import type { JSONPath } from './vendor/jsonc-parser.mjs'
import { skillPreferenceKeyPatternSource } from './user-config-contract.ts'
import { AGENTS, isAgentId } from './agents/index.ts'
import {
  instructionPatterns,
  instructionTargets,
} from './instruction-config.ts'
import type { AgentId } from './agents/contract.ts'
import { normalizeInstructionTargets } from './declared-config.ts'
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
  | { kind: 'target.set'; agentId: string; state: 'disabled' | 'enabled' }
  | { kind: 'target.unset'; agentId: string }
  | { kind: 'source.skill.add'; exposure: Exposure; path: string }
  | { kind: 'source.skill.remove'; exposure: Exposure; path: string }
  | { kind: 'source.instruction.add'; pattern: string; targets?: AgentId[] }
  | { kind: 'source.instruction.remove'; pattern: string; targets?: AgentId[] }
  | { kind: 'mcp.set'; name: string; server: Record<string, unknown> }
  | { kind: 'mcp.edit'; name: string; changes: McpServerEdit }
  | { kind: 'mcp.remove'; name: string }
  | { kind: 'mcp.enable'; name: string; enabled: boolean }
  // Removes every user override (skills, targets, mcp, sources), reverting the
  // workspace to whatever its `extends` base resolves to. `extends` and
  // `$schema` are kept; this is the global counterpart to per-row reset.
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

const skillKeyPattern = new RegExp(skillPreferenceKeyPatternSource)
const skillsetNamePattern = /^[a-z0-9-]+$/
const mcpNamePattern = /^[A-Za-z0-9][A-Za-z0-9._-]*$/
/** The top-level config keys that hold user overrides, cleared by config.reset. */
const OVERRIDE_SECTIONS = ['skills', 'targets', 'mcp', 'sources'] as const
const AGENT_IDS = new Set<string>(AGENTS.map((agent) => agent.id))
/** Reads the array currently at a config path, or an empty array if it is missing. */
function arrayAt(configText: string, path: readonly string[]): unknown[] {
  let node: unknown = parse(configText)

  for (const key of path) {
    if (!isRecord(node)) return []
    node = node[key]
  }

  return Array.isArray(node) ? node : []
}

/** A plan made of one edit, the common case. */
function one(edit: SingleEdit): EditPlan {
  return { edits: [edit] }
}

function validInstructionTargets(targets: AgentId[]): boolean {
  return (
    targets.length > 0 &&
    new Set(targets).size === targets.length &&
    targets.every((target) => instructionTargets.includes(target))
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

function sameTargetSet(value: unknown, targets: AgentId[]): boolean {
  if (!Array.isArray(value) || !value.every(isAgentId)) return false

  return (
    normalizeInstructionTargets(value).join('\0') ===
    normalizeInstructionTargets(targets).join('\0')
  )
}

function instructionEntryMatches(
  value: unknown,
  pattern: string,
  targets: AgentId[] | undefined,
): boolean {
  if (typeof value === 'string') return !targets && value === pattern
  if (!isRecord(value) || 'exclude' in value) return false

  const sameAudience = targets
    ? sameTargetSet(value.targets, targets)
    : value.targets === undefined
  return (
    sameAudience &&
    instructionPatterns(value.include)?.includes(pattern) === true
  )
}

function planInstructionAdd(
  configText: string,
  pattern: string,
  targets: AgentId[] | undefined,
): EditPlan {
  const arrayPath = ['sources', 'instructions']
  const items = arrayAt(configText, arrayPath)
  const normalizedTargets = targets
    ? normalizeInstructionTargets(targets)
    : undefined

  if (
    items.some((item) =>
      instructionEntryMatches(item, pattern, normalizedTargets),
    )
  ) {
    return { edits: [] }
  }

  return one({
    path: [...arrayPath, items.length],
    value: normalizedTargets
      ? { include: pattern, targets: normalizedTargets }
      : pattern,
    isArrayInsertion: true,
  })
}

function planInstructionRemove(
  configText: string,
  pattern: string,
  targets: AgentId[] | undefined,
): EditPlan {
  const arrayPath = ['sources', 'instructions']
  const entries = arrayAt(configText, arrayPath)
  const edits: SingleEdit[] = []

  for (const [index, entry] of entries.entries()) {
    if (!instructionEntryMatches(entry, pattern, targets)) continue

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
    case 'skill.set':
      if (!skillKeyPattern.test(op.key)) {
        return { error: `Invalid skill key: ${op.key}` }
      }

      return one({ path: ['skills', op.key], value: op.state })
    case 'skill.unset':
      if (!skillKeyPattern.test(op.key)) {
        return { error: `Invalid skill key: ${op.key}` }
      }

      // jsonc-parser removes a property when the value is undefined.
      return one({ path: ['skills', op.key], value: undefined })
    case 'skillset.set':
      if (!skillsetNamePattern.test(op.name)) {
        return { error: `Invalid skillset name: ${op.name}` }
      }

      return one({ path: ['skills', `skillset:${op.name}`], value: op.state })
    case 'target.set':
      if (!AGENT_IDS.has(op.agentId)) {
        return { error: `Unknown agent: ${op.agentId}` }
      }

      return one({ path: ['targets', op.agentId], value: op.state })
    case 'target.unset':
      if (!AGENT_IDS.has(op.agentId)) {
        return { error: `Unknown agent: ${op.agentId}` }
      }

      // Removing the key reverts the gate to inherit (default detection).
      return one({ path: ['targets', op.agentId], value: undefined })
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
      if (op.targets && !validInstructionTargets(op.targets)) {
        return {
          error: 'Targets must be unique dedicated instruction-bridge agents',
        }
      }
      return planInstructionAdd(configText, op.pattern, op.targets)
    case 'source.instruction.remove':
      return planInstructionRemove(configText, op.pattern, op.targets)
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
      // Drop each override section; `extends`, `$schema`, and comments survive.
      return {
        edits: OVERRIDE_SECTIONS.map((section) => ({
          path: [section],
          value: undefined,
        })),
      }
  }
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
