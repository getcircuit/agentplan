import fs from 'node:fs'
import path from 'node:path'

import { editConfig, type ConfigOp } from './config-edit.ts'
import { generateWorkspace } from './generate-workspace.ts'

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
    }
  | { ok: false; status: number; error: string }

/** Writes via a temp file and rename so a reader never sees a half-written config. */
function writeAtomic(file: string, content: string): void {
  const tmp = `${file}.tmp-${process.pid}`
  fs.writeFileSync(tmp, content)
  fs.renameSync(tmp, file)
}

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

  // ponytail: atomic rename prevents a corrupt config, but two edits racing
  // across separate processes can still lose an update. A lock file is the
  // upgrade path if concurrent CLI+UI editing becomes real.
  writeAtomic(resolved, edited.text)

  // Regenerate every surface, not just skills: toggling a target gate changes
  // that harness's MCP file and bridges too, so a skills-only pass would leave
  // them stale until the next full generate.
  const generated = generateWorkspace({ configPath: resolved })
  if (!generated.ok) {
    return {
      ok: true,
      dryRun: false,
      changed: edited.changed,
      runtimeStale: true,
      runtimeError: generated.error,
    }
  }

  return {
    ok: true,
    dryRun: false,
    changed: edited.changed,
    runtimeStale: false,
  }
}

export { applyConfigEdit, type ConfigEditOutcome }
