import fs from 'node:fs'
import path from 'node:path'

import { editConfig } from './config-edit.ts'
import type { ConfigOp } from './config-edit.ts'
import {
  generateSkillsWorkspace,
  generateWorkspace,
} from './generate-workspace.ts'
import { skillPreferenceConflicts } from './skills/skill-preference-conflicts.ts'
import { writeAtomic } from './write-atomic.ts'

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
 * Whether an op can change AGENTS.md, an MCP file, or a harness bridge. Skill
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
 * and on a real run write then regenerate every surface (AGENTS.md, MCP,
 * harness bridges, skills) so nothing drifts after a toggle. A dry run stops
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
       * Pre-edit skill-preference conflict warnings (empty for non-skill ops).
       * Owned here so frontends consume one computation instead of each
       * recomputing it. Does not include the runtime-stale notice; a frontend
       * appends that from `runtimeStale`/`runtimeError` as it always has.
       */
      warnings: string[]
    }
  | { ok: false; status: number; error: string }

function applyConfigEdit({
  configPath,
  op,
  dryRun = false,
}: {
  configPath: string
  op: ConfigOp
  dryRun?: boolean
}): ConfigEditOutcome {
  const resolved = path.resolve(configPath)

  if (!fs.existsSync(resolved)) {
    return { ok: false, status: 400, error: 'No workspace config found.' }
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

  // Conflict warnings read the pre-edit config text (`configText`), so they
  // describe the overrides the new rule collides with, not the post-write state.
  const warnings = skillEditConflicts(op, configText)

  // ponytail: atomic rename prevents a corrupt config, but two edits racing
  // across separate processes can still lose an update. A lock file is the
  // upgrade path if concurrent CLI+UI editing becomes real.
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

  return {
    ok: true,
    dryRun: false,
    changed: edited.changed,
    runtimeStale: false,
    warnings,
  }
}

export { applyConfigEdit, type ConfigEditOutcome }
