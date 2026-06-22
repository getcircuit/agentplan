import {
  modify,
  applyEdits,
  parse,
  type JSONPath,
} from './vendor/jsonc-parser.mjs'
import { skillPreferenceKeyPatternSource } from './user-config-contract.ts'
import { AGENTS } from './agents/index.ts'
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
 * `mcp.set` writes a whole server definition (add or edit; a `{ enabled: false }`
 * stub suppresses an inherited server). `mcp.enable` flips just the enabled flag,
 * creating that suppress stub when the server is inherited. Source ops edit the
 * `sources` arrays in place.
 */
type ConfigOp =
  | { kind: 'skill.set'; key: string; state: 'disabled' | 'enabled' }
  | { kind: 'skill.unset'; key: string }
  | { kind: 'skillset.set'; name: string; state: 'disabled' | 'enabled' }
  | { kind: 'target.set'; agentId: string; state: 'disabled' | 'enabled' }
  | { kind: 'source.skill.add'; exposure: Exposure; path: string }
  | { kind: 'source.skill.remove'; exposure: Exposure; path: string }
  | { kind: 'source.instruction.add'; pattern: string }
  | { kind: 'source.instruction.remove'; pattern: string }
  | { kind: 'mcp.set'; name: string; server: Record<string, unknown> }
  | { kind: 'mcp.remove'; name: string }
  | { kind: 'mcp.enable'; name: string; enabled: boolean }

type ConfigEditResult =
  | { ok: true; text: string; changed: boolean }
  | { ok: false; error: string }

type EditPlan =
  | { path: JSONPath; value: unknown; isArrayInsertion?: boolean }
  | { error: string }

const skillKeyPattern = new RegExp(skillPreferenceKeyPatternSource)
const skillsetNamePattern = /^[a-z0-9-]+$/
const mcpNamePattern = /^[A-Za-z0-9][A-Za-z0-9._-]*$/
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

/** Plans an append into a config array (idempotent: a value already present is a no-op). */
function planArrayAdd(
  configText: string,
  arrayPath: string[],
  value: string,
): EditPlan {
  const items = arrayAt(configText, arrayPath)
  if (items.includes(value)) return { path: arrayPath, value: items }
  return { path: [...arrayPath, items.length], value, isArrayInsertion: true }
}

/** Plans removal of a value from a config array, or an error when it is absent. */
function planArrayRemove(
  configText: string,
  arrayPath: string[],
  value: string,
): EditPlan {
  const index = arrayAt(configText, arrayPath).indexOf(value)
  if (index === -1) return { error: `Not found: ${value}` }
  return { path: [...arrayPath, index], value: undefined }
}

/** Maps an op to the JSON path and value to write, or an error if the op is invalid. */
function planEdit(op: ConfigOp, configText: string): EditPlan {
  switch (op.kind) {
    case 'skill.set':
      if (!skillKeyPattern.test(op.key)) {
        return { error: `Invalid skill key: ${op.key}` }
      }
      return { path: ['skills', op.key], value: op.state }
    case 'skill.unset':
      if (!skillKeyPattern.test(op.key)) {
        return { error: `Invalid skill key: ${op.key}` }
      }
      // jsonc-parser removes a property when the value is undefined.
      return { path: ['skills', op.key], value: undefined }
    case 'skillset.set':
      if (!skillsetNamePattern.test(op.name)) {
        return { error: `Invalid skillset name: ${op.name}` }
      }
      return { path: ['skills', `skillset:${op.name}`], value: op.state }
    case 'target.set':
      if (!AGENT_IDS.has(op.agentId)) {
        return { error: `Unknown agent: ${op.agentId}` }
      }
      return { path: ['targets', op.agentId], value: op.state }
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
      return planArrayAdd(configText, ['sources', 'instructions'], op.pattern)
    case 'source.instruction.remove':
      return planArrayRemove(
        configText,
        ['sources', 'instructions'],
        op.pattern,
      )
    case 'mcp.set':
      if (!mcpNamePattern.test(op.name)) {
        return { error: `Invalid server name: ${op.name}` }
      }
      return { path: ['mcp', op.name], value: op.server }
    case 'mcp.remove':
      if (!mcpNamePattern.test(op.name)) {
        return { error: `Invalid server name: ${op.name}` }
      }
      return { path: ['mcp', op.name], value: undefined }
    case 'mcp.enable':
      if (!mcpNamePattern.test(op.name)) {
        return { error: `Invalid server name: ${op.name}` }
      }
      return { path: ['mcp', op.name, 'enabled'], value: op.enabled }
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

  try {
    const edits = modify(configText, plan.path, plan.value, {
      formattingOptions: detectFormatting(configText),
      isArrayInsertion: plan.isArrayInsertion,
    })
    const text = applyEdits(configText, edits)
    return { ok: true, text, changed: text !== configText }
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    }
  }
}

export { editConfig, type ConfigOp }
