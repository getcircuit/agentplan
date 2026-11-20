import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'

/**
 * Writes `content` to `file` via a sibling temp file plus `renameSync`,
 * providing PROCESS-LEVEL atomicity: a concurrent reader always sees either the
 * old bytes or the new bytes, never a torn file. This is not a power-loss or
 * fsync durability guarantee.
 *
 * The rename replaces the target with a fresh regular file. If `file` currently
 * exists as a symlink it is replaced (not followed), which is the intended
 * behaviour for agentplan-owned generated files.
 *
 * Existing regular files retain their POSIX permissions and ownership unless
 * `opts.mode` explicitly supplies a different mode. New files use the process
 * default (umask-masked 0o666). Temporary files start private and exclusive;
 * metadata is applied before the rename publishes the replacement. A process
 * that may not set the ownership follows the rule in `retainOwnership`.
 *
 * A failed write or metadata update leaves the destination intact and removes
 * the temporary file.
 */
function writeAtomic(
  file: string,
  content: string,
  opts?: { mode?: number },
): void {
  let existing: fs.Stats | undefined
  try {
    const stat = fs.lstatSync(file)
    if (stat.isFile()) existing = stat
  } catch (error) {
    if (
      !(error instanceof Error && 'code' in error && error.code === 'ENOENT')
    ) {
      throw error
    }
  }
  const mode =
    opts?.mode ?? (existing ? existing.mode & 0o777 : 0o666 & ~process.umask())
  // The temp file must be a sibling of the target so renameSync stays on one
  // filesystem and is therefore atomic; a temp file elsewhere could land on a
  // different mount and degrade to a non-atomic copy.
  const tmp = path.join(
    path.dirname(file),
    `${path.basename(file)}.tmp-${process.pid}-${randomUUID()}`,
  )

  const fd = fs.openSync(tmp, 'wx', 0o600)
  try {
    try {
      fs.writeFileSync(fd, content)
      if (existing) retainOwnership({ fd, file, existing, mode })
      fs.fchmodSync(fd, mode)
    } finally {
      fs.closeSync(fd)
    }
    fs.renameSync(tmp, file)
  } catch (error) {
    try {
      fs.unlinkSync(tmp)
    } catch {
      // Best-effort cleanup; swallow the unlink error and rethrow the original.
    }

    throw error
  }
}

/**
 * Gives the temporary file the owner and group of the file it replaces.
 *
 * An unprivileged process cannot hand a file to another owner, and can set
 * only a group it belongs to. When the owner cannot be kept, the replacement
 * belongs to the user who wrote it and still gets the original group. When the
 * group cannot be kept either, the write continues only if `mode` gives the
 * group and everyone else the same permissions, because then nobody's access
 * changes. Otherwise it stops: members of one of the two groups would gain
 * access the original file did not give them.
 */
function retainOwnership({
  fd,
  file,
  existing,
  mode,
}: {
  fd: number
  file: string
  existing: fs.Stats
  mode: number
}): void {
  const temporary = fs.fstatSync(fd)
  if (temporary.uid === existing.uid && temporary.gid === existing.gid) return
  if (changeOwnership(fd, existing.uid, existing.gid)) return
  if (temporary.gid === existing.gid) return

  const ownerDiffers = temporary.uid !== existing.uid
  if (ownerDiffers && changeOwnership(fd, temporary.uid, existing.gid)) return

  const groupPermissions = (mode >> 3) & 0o7
  const otherPermissions = mode & 0o7
  if (groupPermissions === otherPermissions) return

  throw new Error(
    `Cannot replace ${file}: this user cannot keep the file's group, and mode ${mode.toString(8).padStart(3, '0')} gives that group different permissions from everyone else, so the replacement would change who can access the file. Change the file's group or mode with chgrp or chmod, then run again.`,
  )
}

/**
 * Error codes meaning the ownership change is not allowed or not supported,
 * such as on network and FUSE mounts. The caller then applies its fallback
 * rule instead of failing the write.
 */
const OWNERSHIP_CHANGE_REFUSALS = new Set([
  'EPERM',
  'EINVAL',
  'ENOTSUP',
  'ENOSYS',
])

/** Returns false when the file system does not permit or support the change. */
function changeOwnership(fd: number, uid: number, gid: number): boolean {
  try {
    fs.fchownSync(fd, uid, gid)

    return true
  } catch (error) {
    if (
      error instanceof Error &&
      'code' in error &&
      typeof error.code === 'string' &&
      OWNERSHIP_CHANGE_REFUSALS.has(error.code)
    ) {
      return false
    }

    throw error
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
