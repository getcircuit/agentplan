import { modify, applyEdits, type JSONPath } from './vendor/jsonc-parser.mjs'
import { skillPreferenceKeyPatternSource } from './user-config-contract.ts'
import { AGENTS } from './agents/index.ts'

/**
 * A single typed mutation of agentplan.jsonc. Every config edit the CLI and UI
 * make flows through one of these, so the surface that can change the config is
 * a closed, reviewable set rather than ad-hoc string surgery.
 *
 * `skill.unset` removes a preference key entirely (back to whatever a wildcard
 * or the base config resolves it to); it is deliberately distinct from setting
 * it to "disabled", which writes an explicit override.
 */
type ConfigOp =
  | { kind: 'skill.set'; key: string; state: 'disabled' | 'enabled' }
  | { kind: 'skill.unset'; key: string }
  | { kind: 'skillset.set'; name: string; state: 'disabled' | 'enabled' }
  | { kind: 'target.set'; agentId: string; state: 'disabled' | 'enabled' }

type ConfigEditResult =
  | { ok: true; text: string; changed: boolean }
  | { ok: false; error: string }

type EditPlan = { path: JSONPath; value: unknown } | { error: string }

const skillKeyPattern = new RegExp(skillPreferenceKeyPatternSource)
const skillsetNamePattern = /^[a-z0-9-]+$/
const AGENT_IDS = new Set<string>(AGENTS.map((agent) => agent.id))

/** Maps an op to the JSON path and value to write, or an error if the op is invalid. */
function planEdit(op: ConfigOp): EditPlan {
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
  const plan = planEdit(op)
  if ('error' in plan) {
    return { ok: false, error: plan.error }
  }

  try {
    const edits = modify(configText, plan.path, plan.value, {
      formattingOptions: detectFormatting(configText),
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
