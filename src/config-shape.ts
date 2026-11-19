import { error as diagError } from './diagnostics.ts'
import type { Diagnostic } from './diagnostics.ts'
import { isAgentId } from './agents/index.ts'
import {
  instructionPatternKeys,
  instructionPatterns,
  instructionTargets,
} from './instruction-config.ts'
import { userConfigAllowedKeys } from './user-config-contract.ts'

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** `extends` may be a single base path or an array of base paths. */
function isValidExtends(value: unknown): boolean {
  return typeof value === 'string'
    ? true
    : Array.isArray(value) && value.every((entry) => typeof entry === 'string')
}

function validateNoExtraKeys(
  value: Record<string, unknown>,
  allowedKeys: readonly string[],
  label: string,
  diagnostics: Diagnostic[],
): void {
  for (const key of Object.keys(value)) {
    if (!allowedKeys.includes(key)) {
      diagnostics.push(
        diagError('config-unknown-key', `${label} has unknown key: ${key}`, {
          source: key,
        }),
      )
    }
  }
}

function validateInstructionEntry(
  item: unknown,
  index: number,
  diagnostics: Diagnostic[],
): void {
  const source = `sources.instructions[${index}]`

  if (typeof item === 'string' && instructionPatterns(item)) return
  if (!isPlainObject(item)) {
    diagnostics.push(
      diagError(
        'config-shape-sources-instructions',
        `agentplan config ${source} must be a non-empty string or an object with exactly one of include or exclude`,
      ),
    )

    return
  }

  validateNoExtraKeys(
    item,
    [...instructionPatternKeys, 'targets'],
    `agentplan config ${source}`,
    diagnostics,
  )

  const [pathKey, secondPathKey] = instructionPatternKeys.filter(
    (key) => key in item,
  )

  if (pathKey === undefined || secondPathKey !== undefined) {
    diagnostics.push(
      diagError(
        'config-shape-sources-instructions',
        `agentplan config ${source} must contain exactly one of include or exclude`,
      ),
    )

    return
  }

  const instructionPath = item[pathKey]

  if (!instructionPatterns(instructionPath)) {
    diagnostics.push(
      diagError(
        'config-shape-sources-instructions',
        `agentplan config ${source}.${pathKey} must be a non-empty string or a non-empty array of non-empty strings`,
      ),
    )
  }

  if (item.targets === undefined) return

  if (!Array.isArray(item.targets) || item.targets.length === 0) {
    diagnostics.push(
      diagError(
        'config-shape-sources-instructions',
        `agentplan config ${source}.targets must be a non-empty array`,
      ),
    )
    return
  }

  const seen = new Set<string>()

  for (const [targetIndex, target] of item.targets.entries()) {
    const targetSource = `${source}.targets[${targetIndex}]`

    if (typeof target !== 'string' || !isAgentId(target)) {
      diagnostics.push(
        diagError(
          'config-shape-sources-instructions',
          `agentplan config ${targetSource} must be a supported agent id`,
        ),
      )
      continue
    }

    if (seen.has(target)) {
      diagnostics.push(
        diagError(
          'config-shape-sources-instructions',
          `agentplan config ${source}.targets contains duplicate target: ${target}`,
        ),
      )
      continue
    }
    seen.add(target)

    if (!instructionTargets.includes(target)) {
      diagnostics.push(
        diagError(
          'config-shape-sources-instructions',
          `agentplan config ${targetSource} targets ${target}, which has no dedicated instruction bridge`,
          {
            detail:
              'Targeted instructions cannot be isolated for agents that read the canonical AGENTS.md directly.',
          },
        ),
      )
    }
  }
}

/**
 * Validates the structural rules every consumer must enforce: nested types and
 * value constraints (extends, sources, targets). Does NOT reject unknown
 * top-level keys, so generation tolerates forward/legacy keys (agentplan.jsonc
 * is per-checkout state shared across branch switches; an older version must not
 * hard-fail on a key a newer version added). Unknown-key rejection is a separate
 * concern layered on by `validateUserConfig` for the doctor surface.
 */
function validateUserConfigShape(
  config: unknown,
  diagnostics: Diagnostic[],
): void {
  if (!isPlainObject(config)) {
    diagnostics.push(
      diagError('config-shape-root', 'agentplan config must contain an object'),
    )

    return
  }

  checkShapeBody(config, diagnostics)
}

/**
 * The strict check for the doctor surface: the shape rules PLUS rejection of
 * unknown top-level keys. The key check runs first to preserve diagnostic order.
 */
function validateUserConfig(config: unknown, diagnostics: Diagnostic[]): void {
  if (!isPlainObject(config)) {
    diagnostics.push(
      diagError('config-shape-root', 'agentplan config must contain an object'),
    )

    return
  }

  validateNoExtraKeys(
    config,
    userConfigAllowedKeys,
    'agentplan config',
    diagnostics,
  )
  checkShapeBody(config, diagnostics)
}

/** The shape rules shared by both validators; config is a confirmed object. */
function checkShapeBody(
  config: Record<string, unknown>,
  diagnostics: Diagnostic[],
): void {
  if (config.extends !== undefined && !isValidExtends(config.extends)) {
    diagnostics.push(
      diagError(
        'config-shape-extends',
        'agentplan config "extends" must be a string or an array of strings',
      ),
    )
  }

  if (config.sources !== undefined) {
    if (!isPlainObject(config.sources)) {
      diagnostics.push(
        diagError(
          'config-shape-sources',
          'agentplan config "sources" must be an object',
        ),
      )
    } else {
      if (config.sources.instructions !== undefined) {
        if (!Array.isArray(config.sources.instructions)) {
          diagnostics.push(
            diagError(
              'config-shape-sources-instructions',
              'agentplan config "sources.instructions" must be an array',
            ),
          )
        } else {
          for (const [index, item] of (
            config.sources.instructions as unknown[]
          ).entries()) {
            validateInstructionEntry(item, index, diagnostics)
          }
        }
      }

      if (config.sources.skills !== undefined) {
        if (!isPlainObject(config.sources.skills)) {
          diagnostics.push(
            diagError(
              'config-shape-sources-skills',
              'agentplan config "sources.skills" must be an object',
            ),
          )
        } else {
          for (const key of ['global', 'scoped'] as const) {
            const leaf = (config.sources.skills as Record<string, unknown>)[key]

            if (leaf !== undefined) {
              if (!Array.isArray(leaf)) {
                diagnostics.push(
                  diagError(
                    'config-shape-sources-skills',
                    `agentplan config "sources.skills.${key}" must be an array`,
                  ),
                )
              } else {
                for (const [index, item] of (leaf as unknown[]).entries()) {
                  if (typeof item !== 'string') {
                    diagnostics.push(
                      diagError(
                        'config-shape-sources-skills',
                        `agentplan config sources.skills.${key}[${index}] must be a string`,
                      ),
                    )
                  }
                }
              }
            }
          }
        }
      }

      if (config.sources.customAgents !== undefined) {
        if (!Array.isArray(config.sources.customAgents)) {
          diagnostics.push(
            diagError(
              'config-shape-sources-custom-agents',
              'agentplan config "sources.customAgents" must be an array',
            ),
          )
        } else {
          for (const [index, item] of (
            config.sources.customAgents as unknown[]
          ).entries()) {
            if (typeof item !== 'string') {
              diagnostics.push(
                diagError(
                  'config-shape-sources-custom-agents',
                  `agentplan config sources.customAgents[${index}] must be a string`,
                ),
              )
            }
          }
        }
      }

      // `sources.files` is the whole-file (native-file) surface: an array of
      // `{ from, to }` / `{ to, drop }` entries. Only the array-ness is checked
      // here; the per-entry `from`-xor-`drop` shape is validated later by
      // `resolveNativeFiles`, which owns the extends fold and its diagnostics.
      if (
        config.sources.files !== undefined &&
        !Array.isArray(config.sources.files)
      ) {
        diagnostics.push(
          diagError(
            'config-shape-sources-files',
            'agentplan config "sources.files" must be an array',
          ),
        )
      }

      // `sources.settings` is the per-key (co-authored) surface: an array of
      // `{ from, to }` / `{ from, to, keys }` / `{ to, drop: [...] }` entries.
      // Structural only — the array must hold objects that each carry a string
      // `to` (the only field the resolver can key an entry on). The resolver owns
      // ALL the rest: `keys`/`drop` reach it RAW, so their shape (non-array, the
      // removed `"*"` wildcard, a non-string member), the keys-xor-drop coexist
      // rule, and the reserved / non-scalar rules are validated there, not here.
      if (config.sources.settings !== undefined) {
        if (!Array.isArray(config.sources.settings)) {
          diagnostics.push(
            diagError(
              'config-shape-sources-settings',
              'agentplan config "sources.settings" must be an array',
            ),
          )
        } else {
          for (const [index, item] of (
            config.sources.settings as unknown[]
          ).entries()) {
            if (!isPlainObject(item) || typeof item.to !== 'string') {
              diagnostics.push(
                diagError(
                  'config-shape-sources-settings',
                  `agentplan config sources.settings[${index}] must be an object with a string "to"`,
                ),
              )
            }
          }
        }
      }
    }
  }

  if (config.targets !== undefined) {
    if (!isPlainObject(config.targets)) {
      diagnostics.push(
        diagError(
          'config-shape-targets',
          'agentplan config "targets" must be an object',
        ),
      )
    } else {
      for (const [key, value] of Object.entries(config.targets)) {
        if (value !== 'enabled' && value !== 'disabled') {
          diagnostics.push(
            diagError(
              'config-shape-target-value',
              `agentplan config targets.${key} must be "enabled" or "disabled"`,
              { source: key },
            ),
          )
        }
      }
    }
  }
}

export {
  isPlainObject,
  isValidExtends,
  validateNoExtraKeys,
  validateUserConfig,
  validateUserConfigShape,
}
