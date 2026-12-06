import fs from 'node:fs'
import path from 'node:path'

import { UserFacingError } from './user-facing-error.ts'
import type { UserConfig } from './user-config-contract.ts'
import { parseUserConfig } from './config-shape.ts'
import { readInheritedConfig } from './declared-config.ts'
import type { InheritedConfig } from './declared-config.ts'
import type { SkillGeneratorOptions } from './skills/generate-skills.ts'
import { readLockOwnedArtifacts } from './lock.ts'
import type { OwnedArtifact } from './artifacts/ledger.ts'
import { parseJsonc } from './validation.ts'

/**
 * The single place that marshals a parsed agentplan config into the typed inputs
 * every surface generator consumes. Both the CLI and the dashboard route through
 * here, so there is exactly one reader of `sources.skills`,
 * `sources.customAgents`, `extends`, `skills`, and the prior lock state. Returns
 * null when there is no config; the generators never touch the filesystem for
 * config themselves.
 */
type SurfaceInputs = {
  rootDir: string
  config: UserConfig
  /** The `extends` bases, loaded once for every surface. */
  inherited: InheritedConfig
  skillOptions: SkillGeneratorOptions
  customAgentsSources: string[] | undefined
  previousArtifacts: OwnedArtifact[]
}

/**
 * Reads + validates the user config file. The fallback for direct callers
 * (the skills-only fast path) that do not thread a shared snapshot; the full
 * generate path reads once in `generateWorkspace` and passes the parsed config
 * in instead. Returns null when the file is absent and throws a
 * `UserFacingError` for an unreadable file, malformed JSONC or an invalid shape, so read-only
 * callers can degrade on one error type.
 */
function readUserConfigForSurfaces(resolvedPath: string): UserConfig | null {
  if (!fs.existsSync(resolvedPath)) return null
  let text: string
  let raw: unknown

  try {
    text = fs.readFileSync(resolvedPath, 'utf8')
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)

    throw new UserFacingError(
      `cannot read agentplan config ${resolvedPath}\n${reason}`,
    )
  }

  try {
    raw = parseJsonc<unknown>(text)
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error
    throw new UserFacingError(
      `invalid agentplan config in ${resolvedPath}\n${error.message}`,
    )
  }

  const { config, diagnostics } = parseUserConfig(raw)

  if (config === null) {
    const summary = diagnostics.map((d) => d.summary).join('\n')

    throw new UserFacingError(
      `invalid agentplan config in ${resolvedPath}\n${summary}`,
    )
  }

  return config
}

/**
 * Marshals surface inputs from a config. When `config` is provided it is used
 * verbatim (the shared single-read snapshot from `generateWorkspace`); when
 * omitted, the file is read here. `previousArtifacts`, when provided, are the
 * prior ownership records `generate` already planned against; when omitted,
 * the records of a current sibling lock are read here.
 */
function buildSurfaceInputs(
  configPath: string,
  overrides?: {
    dryRun?: boolean
    config?: UserConfig
    inherited?: InheritedConfig
    previousArtifacts?: OwnedArtifact[]
  },
): SurfaceInputs | null {
  const resolved = path.resolve(configPath)
  const config =
    overrides?.config ?? readUserConfigForSurfaces(resolved) ?? undefined

  if (!config) return null
  const rootDir = path.dirname(resolved)
  const inherited =
    overrides?.inherited ?? readInheritedConfig(rootDir, config.extends)
  const previousArtifacts =
    overrides?.previousArtifacts ?? readLockOwnedArtifacts(resolved)

  return {
    rootDir,
    config,
    inherited,
    skillOptions: {
      rootDir,
      sources: config.sources?.skills,
      skills: config.skills ?? {},
      inherited: inherited.layer,
      previousArtifacts,
      dryRun: overrides?.dryRun,
    },
    customAgentsSources: config.sources?.customAgents,
    previousArtifacts,
  }
}

export { buildSurfaceInputs, readUserConfigForSurfaces }
export type { SurfaceInputs }
