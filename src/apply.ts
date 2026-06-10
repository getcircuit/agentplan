// The write transaction for a generate run. The engine owns the ordering,
// the ownership-proven artifact writes, and the single ledger write at the
// end; the CLI's job ends at argv parsing and report formatting. Keeping the
// sequencing here means a second frontend cannot get it wrong.

import fs from 'node:fs'
import path from 'node:path'

import { materializeMcpArtifacts } from './mcp/materialize.ts'
import {
  materializeArtifacts,
  type ArtifactOutcome,
} from './artifacts/materialize.ts'
import {
  removeLegacySkillPackages,
  type SkillRuntimePlan,
} from './skills/runtime-artifacts.ts'
import { siblingGeneratedPath } from './paths.ts'
import { type GenerateResult } from './generate.ts'
import { type OwnedArtifact } from './artifacts/ledger.ts'
import { isRecord } from './validation.ts'

/**
 * The slice of a skills generation result the transaction needs. Structural
 * on purpose: apply consumes outputs, it does not depend on how the skills
 * generator produces them.
 */
type SkillOutputs = {
  lock: unknown[]
  schema: { skillsProperty: Record<string, unknown> } | null
  runtime: SkillRuntimePlan
  dryRun?: boolean
}

type ApplyResult = {
  /** Per-operation MCP outcomes, for reports that describe what happened. */
  mcpOutcomes: ArtifactOutcome[]
  /** Outcomes for harness surfaces (instruction copies, bridge symlinks). */
  harnessOutcomes: ArtifactOutcome[]
  /** Outcomes for the skills runtime (package symlinks, proxies, cleanup). */
  skillOutcomes: ArtifactOutcome[]
  /**
   * What happened to AGENTS.md: 'updated' when written or rewritten,
   * 'unchanged' when the desired content was already on disk, null when this
   * run produced no AGENTS.md content. AGENTS.md is not ledger-owned, so this
   * is a plain discriminated value rather than an ArtifactOutcome.
   */
  agentsOutcome: 'updated' | 'unchanged' | null
}

/**
 * Applies a successful generate run to disk, in this order: the user config
 * (only when it was just created), AGENTS.md, the MCP artifacts, the harness
 * surfaces (instruction copies, bridge symlinks), the unified lock, the
 * schema, and the skills runtime. The lock write follows the artifact writes
 * so a crash in between leaves artifacts whose byte-identical content the
 * next run re-adopts, never a ledger that claims files that were not written.
 */
function applyGenerateOutputs({
  configPath,
  result,
  skillOutputs,
}: {
  configPath: string
  result: GenerateResult
  skillOutputs: SkillOutputs | null
}): ApplyResult {
  if (result.dryRun) {
    throw new Error('applyGenerateOutputs requires a non-dry-run result')
  }

  const rootDir = path.dirname(path.resolve(configPath))

  if (result.configCreated && result.defaultConfigContent) {
    fs.mkdirSync(path.dirname(configPath), { recursive: true })
    fs.writeFileSync(configPath, result.defaultConfigContent)
  }

  let agentsOutcome: 'updated' | 'unchanged' | null = null
  if (result.agentsContent !== null) {
    const agentsPath = path.join(rootDir, 'AGENTS.md')
    const previousContent = fs.existsSync(agentsPath)
      ? fs.readFileSync(agentsPath, 'utf8')
      : null
    // Write only when the content actually changed so the reported outcome and
    // the file's mtime both stay truthful.
    if (previousContent === result.agentsContent) {
      agentsOutcome = 'unchanged'
    } else {
      fs.writeFileSync(agentsPath, result.agentsContent)
      agentsOutcome = 'updated'
    }
  }

  const mcpOutcomes = materializeMcpArtifacts({
    rootDir,
    artifacts: result.mcpArtifacts,
    plan: result.mcpPlan,
  })

  const harnessOutcomes = materializeArtifacts({
    operations: result.harnessOperations,
    rootDir,
  })

  if (result.lock !== null) {
    const lockPath = siblingGeneratedPath(configPath, 'lock.json')
    // The unified artifacts ledger holds every surface's ownership records:
    // harness entries from the instructions engine, skill entries from the
    // skills planner.
    const lock = skillOutputs
      ? {
          ...result.lock,
          artifacts: [...result.lock.artifacts, ...skillOutputs.runtime.ledger],
          skills: skillOutputs.lock,
        }
      : result.lock
    fs.writeFileSync(lockPath, `${JSON.stringify(lock, null, 2)}\n`)
  }

  if (result.schema !== null) {
    const schemaPath = siblingGeneratedPath(configPath, 'schema.json')
    fs.writeFileSync(
      schemaPath,
      `${JSON.stringify(
        withSkillsSchemaProperty(result.schema, skillOutputs),
        null,
        2,
      )}\n`,
    )
  }

  const skillOutcomes =
    skillOutputs && !skillOutputs.dryRun
      ? applySkillRuntime(rootDir, skillOutputs.runtime)
      : []

  return { mcpOutcomes, harnessOutcomes, skillOutcomes, agentsOutcome }
}

/**
 * The skills-only transaction, used by `agentplan skills generate`: execute
 * the runtime plans, then merge the skill outputs into the already-written
 * lock and schema files without disturbing the rest of the generated files.
 */
function applySkillOutputs(
  configPath: string,
  skillOutputs: SkillOutputs,
): void {
  const rootDir = path.dirname(path.resolve(configPath))
  if (!skillOutputs.dryRun) {
    applySkillRuntime(rootDir, skillOutputs.runtime)
  }

  const lockPath = siblingGeneratedPath(configPath, 'lock.json')
  if (fs.existsSync(lockPath)) {
    const lock: unknown = JSON.parse(fs.readFileSync(lockPath, 'utf8'))
    if (isRecord(lock)) {
      // Replace only the skill-owned ledger entries; harness entries written
      // by the full generate stay untouched.
      const keptArtifacts = (
        Array.isArray(lock.artifacts) ? lock.artifacts : []
      ).filter(
        (entry) =>
          !isRecord(entry) ||
          typeof entry.id !== 'string' ||
          !entry.id.startsWith('skill:'),
      )
      fs.writeFileSync(
        lockPath,
        `${JSON.stringify(
          {
            ...lock,
            artifacts: [...keptArtifacts, ...skillOutputs.runtime.ledger],
            skills: skillOutputs.lock,
          },
          null,
          2,
        )}\n`,
      )
    }
  }

  const schemaPath = siblingGeneratedPath(configPath, 'schema.json')
  if (skillOutputs.schema && fs.existsSync(schemaPath)) {
    const schema: unknown = JSON.parse(fs.readFileSync(schemaPath, 'utf8'))
    if (isRecord(schema)) {
      fs.writeFileSync(
        schemaPath,
        `${JSON.stringify(
          withSkillsSchemaProperty(schema, { schema: skillOutputs.schema }),
          null,
          2,
        )}\n`,
      )
    }
  }
}

/**
 * Reads the previous lock's skill entries so the skills generator can see
 * which managed runtime directories existed before this run. Best-effort by
 * design: a missing or unreadable lock means no prior knowledge, not an error.
 */
function readLockSkills(
  configPath: string,
): Array<{ enabled?: boolean; name?: unknown }> | undefined {
  const lockPath = siblingGeneratedPath(configPath, 'lock.json')
  if (!fs.existsSync(lockPath)) return undefined
  try {
    const lock: unknown = JSON.parse(fs.readFileSync(lockPath, 'utf8'))
    if (!isRecord(lock) || !Array.isArray(lock.skills)) return undefined
    return lock.skills
  } catch {
    return undefined
  }
}

/** Returns the schema with the skills property merged in, when there is one. */
function withSkillsSchemaProperty(
  schema: Record<string, unknown>,
  skillOutputs: { schema: SkillOutputs['schema'] } | null,
): Record<string, unknown> {
  if (!skillOutputs?.schema || !isRecord(schema.properties)) {
    return schema
  }
  return {
    ...schema,
    properties: {
      ...schema.properties,
      skills: skillOutputs.schema.skillsProperty,
    },
  }
}

/**
 * Executes the skills runtime plan: legacy package cleanup, then the ops.
 * Returns one outcome per change so the generate report can describe the
 * skills runtime symmetrically with the other surfaces. Legacy package
 * removals are surfaced as applied 'remove' outcomes.
 */
function applySkillRuntime(
  rootDir: string,
  runtime: SkillRuntimePlan,
): ArtifactOutcome[] {
  const legacyRemoved = removeLegacySkillPackages(
    rootDir,
    runtime.legacyRemovals,
  )
  const legacyOutcomes: ArtifactOutcome[] = legacyRemoved.map((path) => ({
    rootRelativePath: path,
    operation: 'remove',
    result: 'applied',
  }))
  const runtimeOutcomes = materializeArtifacts({
    operations: runtime.operations,
    rootDir,
  })
  return [...legacyOutcomes, ...runtimeOutcomes]
}

/**
 * Reads the previous ownership ledger from the lock's artifacts section, for
 * callers outside the instructions engine (the skills generator). Entries
 * missing their proof field are reporting residue and are dropped.
 */
function readLockOwnedArtifacts(configPath: string): OwnedArtifact[] {
  const lockPath = siblingGeneratedPath(configPath, 'lock.json')
  if (!fs.existsSync(lockPath)) return []
  try {
    const lock: unknown = JSON.parse(fs.readFileSync(lockPath, 'utf8'))
    if (!isRecord(lock) || !Array.isArray(lock.artifacts)) return []
    const entries: OwnedArtifact[] = []
    for (const entry of lock.artifacts) {
      if (!isRecord(entry)) continue
      if (typeof entry.id !== 'string') continue
      if (typeof entry.path !== 'string') continue
      if (entry.kind === 'file' && typeof entry.contentHash === 'string') {
        entries.push({
          id: entry.id,
          path: entry.path,
          kind: 'file',
          contentHash: entry.contentHash,
        })
      } else if (
        entry.kind === 'symlink' &&
        typeof entry.linkTarget === 'string'
      ) {
        entries.push({
          id: entry.id,
          path: entry.path,
          kind: 'symlink',
          linkTarget: entry.linkTarget,
        })
      }
    }
    return entries
  } catch {
    return []
  }
}

export {
  applyGenerateOutputs,
  applySkillOutputs,
  readLockOwnedArtifacts,
  readLockSkills,
}
export type { ApplyResult, SkillOutputs }
