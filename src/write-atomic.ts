import fs from 'node:fs'
import path from 'node:path'

/**
 * Writes `content` to `file` via a sibling temp file plus `renameSync`,
 * providing PROCESS-LEVEL atomicity: a concurrent reader always sees either the
 * old bytes or the new bytes, never a torn file. This is not a power-loss or
 * fsync durability guarantee.
 *
 * The rename replaces the target with a fresh regular file. If `file` currently
 * exists as a symlink it is replaced (not followed), which is the intended
 * behaviour for agentplan-owned generated files. File mode is the process
 * default (umask-masked 0o666).
 *
 * The temp file is cleaned up on rename failure so it does not accumulate as a
 * leftover sibling.
 */
function writeAtomic(file: string, content: string): void {
  // The temp file must be a sibling of the target so renameSync stays on one
  // filesystem and is therefore atomic; a temp file elsewhere could land on a
  // different mount and degrade to a non-atomic copy.
  const tmp = path.join(
    path.dirname(file),
    `${path.basename(file)}.tmp-${process.pid}`,
  )

  fs.writeFileSync(tmp, content)
  try {
    fs.renameSync(tmp, file)
  } catch (renameError) {
    try {
      fs.unlinkSync(tmp)
    } catch {
      // Best-effort cleanup; swallow the unlink error and rethrow the original.
    }

    throw renameError
  }
}

/**
 * Writes `content` to `file` only when its bytes differ from what is already on
 * disk (or the file is absent), reusing writeAtomic for the actual write so the
 * temp-file-plus-rename atomicity is preserved. A byte-identical write is
 * skipped, so the file's mtime is left untouched. Use this for derived files
 * whose content is stable across no-op runs (the lock and schema) to avoid
 * mtime churn that would otherwise contradict a "No changes" report.
 */
function writeIfChanged(file: string, content: string): void {
  if (fs.existsSync(file) && fs.readFileSync(file, 'utf8') === content) {
    return
  }

  writeAtomic(file, content)
}

export { writeAtomic, writeIfChanged }
