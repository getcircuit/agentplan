import fs from 'node:fs'
import path from 'node:path'

import { editConfig } from './config-edit.ts'
import { ownInstructionFileHarnesses } from './agents/index.ts'
import type { ConfigOp } from './config-edit.ts'
import {
  generateSkillsWorkspace,
  generateWorkspace,
} from './generate-workspace.ts'
import { skillPreferenceConflicts } from './skills/skill-preference-conflicts.ts'
import { writeAtomic } from './write-atomic.ts'
import { loadInheritedConfig } from './declared-config.ts'
import { hasErrors } from './diagnostics.ts'
import type { Diagnostic } from './diagnostics.ts'
import {
  foreignLockVersionText,
  newerLockRefusal,
  readLock,
  unreadableLockRefusal,
} from './lock.ts'
import { isHomeFolder, siblingGeneratedPath } from './paths.ts'
import { UPGRADE_GUIDE_POINTER } from './upgrade-from-1x/index.ts'
import { isLock1x } from './upgrade-from-1x/lock-1x.ts'
import { isRecord, parseJsonc } from './validation.ts'

/**
 * Why a config edit or dashboard regenerate must not run for `configPath`, or
 * null when its lock is missing or this version's.
 *
 * Only `agentplan generate` replaces a lock another version wrote: taking over
 * a 1.x lock overwrites hand edits, and that run lists the files it
 * overwrote. The edit pipeline checks this before it writes the config, so a
 * refused edit leaves agentplan.jsonc unchanged.
 */
function configEditLockRefusal(configPath: string): string | null {
  const lockPath = siblingGeneratedPath(configPath, 'lock.json')
  const read = readLock(lockPath)

  if (read.status === 'unreadable') return unreadableLockRefusal(lockPath)
  if (read.status === 'newer-version') {
    return newerLockRefusal(lockPath, read.schemaVersion)
  }
  if (read.status === 'older-version') {
    const refusal = `${lockPath} has ${foreignLockVersionText(read.schemaVersion)}. Run agentplan generate once before editing the config this way; it replaces the lock and reports what it overwrites`
    return isLock1x(read.document)
      ? `${refusal}. ${UPGRADE_GUIDE_POINTER}.`
      : `${refusal}.`
  }

  return null
}

/**
 * Pre-edit conflict warnings for the ops that set a skill preference; empty for
 * every other op. Computed from the config text as it stood before the edit, so
 * the warning reflects the overrides the new rule actually collides with. Both
 * the CLI and the UI consume this from the pipeline result instead of each
 * recomputing it, keeping the user-visible warnings identical.
 */
function skillEditConflicts(op: ConfigOp, preEditConfigText: string): string[] {
  if (op.kind === 'skill.set') {
    return skillPreferenceConflicts({
      configText: preEditConfigText,
      key: op.key,
      state: op.state,
    })
  }

  if (op.kind === 'skillset.set') {
    return skillPreferenceConflicts({
      configText: preEditConfigText,
      key: `skillset:${op.name}`,
      state: op.state,
    })
  }

  return []
}

/**
 * Whether an op can change a non-skill surface. Skill
 * preferences, skillset preferences, and skill source roots only feed the skill
 * surface, so they regenerate skills alone; a full pass would churn unrelated
 * files and lengthen the round-trip (the source of the toggle flicker). Target,
 * instruction-source, and MCP ops do touch those surfaces, so they regenerate
 * everything.
 */
function regeneratesEverything(op: ConfigOp): boolean {
  switch (op.kind) {
    case 'skill.set':
    case 'skill.unset':
    case 'skillset.set':
    case 'source.skill.add':
    case 'source.skill.remove':
      return false
    default:
      return true
  }
}

/**
 * The single config-mutation pipeline. The CLI and the web UI both call this;
 * neither edits agentplan.jsonc directly. The stages are: read, edit (validate),
 * and on a real run write then regenerate every surface so nothing drifts after
 * a toggle. A dry run stops
 * after edit and returns the would-be text so a caller can preview the change.
 *
 * Authority is narrow on purpose: writing the config and regenerating are the
 * only side effects, and they are reported separately. If the write succeeds
 * but regeneration fails, the result is still ok with runtimeStale set, never a
 * half-truth that the config did not change.
 */
type ConfigEditOutcome =
  | { ok: true; dryRun: true; changed: boolean; preview: string }
  | {
      ok: true
      dryRun: false
      changed: boolean
      runtimeStale: boolean
      runtimeError?: string
      /**
       * Pre-edit skill-preference conflict warnings (empty for non-skill ops),
       * then any update the regeneration could not make.
       * Owned here so frontends consume one computation instead of each
       * recomputing it. Does not include the runtime-stale notice; a frontend
       * appends that from `runtimeStale`/`runtimeError` as it always has.
       */
      warnings: string[]
    }
  | { ok: false; status: number; error: string }

type ConfigEditOptions = {
  configPath: string
  op: ConfigOp
  dryRun?: boolean
}

function applyConfigEdit({
  configPath,
  op,
  dryRun = false,
}: ConfigEditOptions): ConfigEditOutcome {
  const resolved = path.resolve(configPath)

  if (!fs.existsSync(resolved)) {
    return { ok: false, status: 400, error: 'No project config found.' }
  }

  // The edit itself cannot see where the config lives, so check here that a
  // scoped source names only harnesses with their own file at this location.
  if (op.kind === 'source.instruction.add' && op.harnesses) {
    const allowed = ownInstructionFileHarnesses(
      isHomeFolder(path.dirname(resolved)),
    )
    const refused = op.harnesses.filter(
      (harnessId) => !allowed.includes(harnessId),
    )

    if (refused.length > 0) {
      return {
        ok: false,
        status: 400,
        error: `${refused.join(', ')} has no instruction file of its own here, only an AGENTS.md. Harnesses you can name here: ${allowed.join(', ')}.`,
      }
    }
  }

  const configText = fs.readFileSync(resolved, 'utf8')
  const edited = editConfig(configText, op)

  if (!edited.ok) {
    return { ok: false, status: 400, error: edited.error }
  }

  if (dryRun) {
    return {
      ok: true,
      dryRun: true,
      changed: edited.changed,
      preview: edited.text,
    }
  }

  const lockRefusal = configEditLockRefusal(resolved)
  if (lockRefusal) return { ok: false, status: 409, error: lockRefusal }

  // A missing or malformed extends base would block the regeneration below, so
  // refuse the edit before writing it instead of leaving a stale runtime.
  const baseError = inheritedConfigError(path.dirname(resolved), edited.text)
  if (baseError) return { ok: false, status: 400, error: baseError }

  // Conflict warnings read the pre-edit config text (`configText`), so they
  // describe the overrides the new rule collides with, not the post-write state.
  const warnings = skillEditConflicts(op, configText)

  // The workspace mutation lock spans this config write and the regeneration
  // below. Atomic rename keeps the individual config replacement crash-safe.
  writeAtomic(resolved, edited.text)

  // Regenerate only what this op can affect. A target/instruction/MCP op rewrites
  // AGENTS.md, MCP files, and bridges; a skill or skill-source op touches the
  // skill surface alone, so scoping it keeps the common toggle fast.
  const generated = regeneratesEverything(op)
    ? generateWorkspace({ configPath: resolved })
    : generateSkillsWorkspace({ configPath: resolved })

  if (!generated.ok) {
    return {
      ok: true,
      dryRun: false,
      changed: edited.changed,
      runtimeStale: true,
      runtimeError: generated.error,
      warnings,
    }
  }

  const blockedUpdates =
    'report' in generated
      ? generated.report.blockedUpdates
      : generated.blockedUpdates

  return {
    ok: true,
    dryRun: false,
    changed: edited.changed,
    runtimeStale: false,
    warnings: [...warnings, ...blockedUpdates],
  }
}

/**
 * Returns the error that a missing or malformed extends base in the edited
 * config would cause, or null when every declared base loads.
 */
function inheritedConfigError(
  rootDir: string,
  configText: string,
): string | null {
  let parsed: unknown

  try {
    parsed = parseJsonc(configText)
  } catch {
    return null
  }
  if (!isRecord(parsed)) return null

  const diagnostics: Diagnostic[] = []
  loadInheritedConfig(rootDir, parsed.extends, diagnostics)
  if (!hasErrors(diagnostics)) return null

  return diagnostics
    .filter((diagnostic) => diagnostic.severity === 'error')
    .map((diagnostic) => diagnostic.summary)
    .join('\n')
}

export { applyConfigEdit, configEditLockRefusal, type ConfigEditOutcome }
