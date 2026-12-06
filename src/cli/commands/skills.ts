import { repairSkill } from '../../skills/repair-skill.ts'
import fs from 'node:fs'
import path from 'node:path'

import type { CommandSpec } from '../registry.ts'
import type { CliContext } from '../context.ts'
import { generateSkillsWorkspace } from '../../generate-workspace.ts'
import {
  UserFacingError as SkillUserFacingError,
  resolvedSourcesFromConfig,
  doctorSkills,
} from '../../skills/index.ts'
import { applyConfigEdit } from '../../config-pipeline.ts'
import { hasErrors } from '../../diagnostics.ts'
import { doctorConfig, doctorSkillsLock } from '../../doctor.ts'
import {
  emitDiagnostics,
  formatUserFacingError,
  formatVerdict,
} from '../../format/diagnostics.ts'
import { emitSkillsList } from '../format.ts'
import {
  buildSkillGeneratorOptions,
  readDoctorInputs,
  reportInvalidConfig,
} from '../inputs.ts'

/** Regenerates skill schema, lock, and runtime surfaces, or plans the work on a dry run. */
function runGenerate(ctx: CliContext): number {
  const { configPath } = ctx
  const dryRun = Boolean(ctx.flags['dry-run'])
  const result = generateSkillsWorkspace({ configPath, dryRun })

  emitDiagnostics(result.diagnostics)

  if (!result.ok) {
    // Error diagnostics were printed above; the error text repeats them.
    if (!hasErrors(result.diagnostics)) {
      console.error(formatUserFacingError(result.error))
    }

    return 1
  }

  // A preserved package is an update this run could not make. The diagnostics
  // above name each one; the run fails, as generate does.
  const blocked = result.blockedUpdates.length > 0

  if (dryRun) {
    console.log(
      blocked
        ? 'Dry run found blocked updates. No files were written.'
        : 'Dry run complete. No files were written.',
    )
  } else if (blocked) {
    console.log('Generate incomplete.')
  }

  return blocked ? 1 : 0
}

/** Verifies skill config, lock, and runtime surfaces. */
function runDoctor(ctx: CliContext): number {
  const { configPath } = ctx

  // The config is checked once, by doctor's config check, as in `doctor`.
  const diagnostics = [
    ...doctorConfig(configPath).diagnostics,
    ...doctorSkillsLock(configPath).diagnostics,
    ...doctorSkills({ configPath, ...readDoctorInputs(configPath) })
      .diagnostics,
  ]

  emitDiagnostics(diagnostics)
  console.error(formatVerdict(diagnostics, ctx.tui.style))

  return hasErrors(diagnostics) ? 1 : 0
}

/** Lists resolved skills and sync status, optionally filtered by enabled state. */
function runList(ctx: CliContext): number {
  if (ctx.flags.enabled && ctx.flags.disabled) {
    throw new Error('Use only one of --enabled or --disabled')
  }

  const filter = ctx.flags.enabled
    ? 'enabled'
    : ctx.flags.disabled
      ? 'disabled'
      : undefined

  if (reportInvalidConfig(ctx.configPath)) return 1

  return emitSkillsList(ctx.configPath, filter, ctx.format)
}

/** Prints resolved skill sources after the extends merge. */
function runSources(ctx: CliContext): number {
  const { configPath } = ctx
  const skillOptions = buildSkillGeneratorOptions(configPath)

  if (!skillOptions) {
    console.error(`Config not found: ${configPath}`)

    return 1
  }

  if (reportInvalidConfig(configPath)) return 1

  const sources = resolvedSourcesFromConfig(skillOptions)

  if (ctx.format === 'json' || (!ctx.format && !process.stdout.isTTY)) {
    console.log(JSON.stringify({ sources }, null, 2))

    return 0
  }

  for (const source of sources) {
    console.log(source)
  }

  return 0
}

/** Sets a skill preference to the given state and regenerates the runtime surface. */
function setSkillState(ctx: CliContext, state: 'enabled' | 'disabled'): number {
  const { configPath } = ctx
  const skillsKey = ctx.positionals[0]

  if (!skillsKey) {
    console.error(
      `Usage: agentplan skills ${state === 'enabled' ? 'enable' : 'disable'} <preference-key>`,
    )

    return 1
  }

  const resolvedPath = path.resolve(configPath)

  if (!fs.existsSync(resolvedPath)) {
    console.error("No agentplan config found. Run 'agentplan generate' first.")

    return 1
  }

  const result = applyConfigEdit({
    configPath: resolvedPath,
    op: { kind: 'skill.set', key: skillsKey, state },
  })

  if (!result.ok) {
    console.error(result.error)

    return 1
  }

  console.log(`${skillsKey}: ${state}`)
  // This path never dry-runs, so the result always carries the pipeline's
  // pre-edit conflict warnings and the runtime-stale signal.
  if (!result.dryRun) {
    for (const warning of result.warnings) {
      console.warn(warning)
    }

    if (result.runtimeStale) {
      console.warn(`Warning: runtime not regenerated: ${result.runtimeError}`)
    }
  }

  return 0
}

/** The `skills enable <key>` subcommand. */
function runEnable(ctx: CliContext): number {
  return setSkillState(ctx, 'enabled')
}

/** The `skills disable <key>` subcommand. */
function runDisable(ctx: CliContext): number {
  return setSkillState(ctx, 'disabled')
}

/** Repairs one preserved skill while keeping its original files in a backup. */
function runRepair(ctx: CliContext): number {
  if (ctx.positionals.length !== 1) {
    console.error('Usage: agentplan skills repair <name> [--dry-run]')

    return 1
  }

  const name = ctx.positionals[0]

  try {
    const result = repairSkill({
      configPath: ctx.configPath,
      name,
      dryRun: Boolean(ctx.flags['dry-run']),
    })

    if (result.dryRun) {
      console.log(
        `Would back up .agents/skills/${name} under .agentplan/skill-backups and regenerate skills. No files were changed.`,
      )
    } else {
      console.log(`Repaired ${name} from its configured source.
Backup: ${result.backupPath}
Local edits and installed dependencies remain in the backup; they are not copied into the managed runtime.`)
    }

    return 0
  } catch (error) {
    if (!(error instanceof SkillUserFacingError)) throw error
    console.error(formatUserFacingError(error.message))

    return 1
  }
}

/** The skills subcommand specs, in the order the help renders them. */
const SKILLS_SUBCOMMANDS: CommandSpec[] = [
  {
    name: 'repair',
    group: 'skills-runtime',
    summary: 'Back up a preserved runtime skill and regenerate from source',
    usage: 'agentplan skills repair <name> [--dry-run]',
    flags: {
      'dry-run': {
        type: 'boolean',
        describe: 'Preview the repair without changing files',
      },
    },
    run: runRepair,
  },
  {
    name: 'generate',
    group: 'skills-runtime',
    summary: 'Regenerate skill schema, lock, and runtime surfaces',
    usage: 'agentplan skills generate [options]',
    flags: {
      'dry-run': {
        type: 'boolean',
        describe: 'Report the plan without writing files',
      },
    },
    run: runGenerate,
  },
  {
    name: 'doctor',
    group: 'skills-runtime',
    summary: 'Verify skill config, lock, and runtime surfaces',
    usage: 'agentplan skills doctor',
    run: runDoctor,
  },
  {
    name: 'list',
    group: 'skills-runtime',
    summary: 'List resolved skills and sync status',
    usage: 'agentplan skills list [options]',
    flags: {
      enabled: { type: 'boolean', describe: 'Show only enabled skills' },
      disabled: { type: 'boolean', describe: 'Show only disabled skills' },
      json: { type: 'boolean', describe: 'Print JSON output' },
      text: { type: 'boolean', describe: 'Force text output' },
    },
    run: runList,
  },
  {
    name: 'sources',
    group: 'skills-runtime',
    summary: 'Print resolved skill sources after extends merge',
    usage: 'agentplan skills sources [options]',
    flags: {
      json: { type: 'boolean', describe: 'Print JSON output' },
      text: { type: 'boolean', describe: 'Force text output' },
    },
    run: runSources,
  },
  {
    name: 'enable',
    group: 'skills-runtime',
    summary: 'Set a skill preference to enabled',
    usage: 'agentplan skills enable <key>',
    run: runEnable,
  },
  {
    name: 'disable',
    group: 'skills-runtime',
    summary: 'Set a skill preference to disabled',
    usage: 'agentplan skills disable <key>',
    run: runDisable,
  },
]

/**
 * The `skills` command spec. It owns no leaf `run`: the dispatcher resolves the
 * next positional against {@link SKILLS_SUBCOMMANDS} and invokes that sub-spec.
 */
export const skillsCommand: CommandSpec = {
  name: 'skills',
  group: 'skills-runtime',
  summary: 'Manage project skill packages',
  usage: 'agentplan skills <subcommand> [options]',
  subcommands: SKILLS_SUBCOMMANDS,
}
