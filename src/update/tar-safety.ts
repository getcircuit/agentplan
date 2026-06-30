/**
 * Defense-in-depth validation of an npm-style release tarball's entry list.
 *
 * agentplan verifies a tarball's sha256 BEFORE extracting it, so a tampered
 * archive is already rejected at the trust boundary. This guard is a second
 * layer: it inspects the tar entry listing and refuses any path that could
 * escape the extraction directory, any entry that is not a plain member of the
 * published `package/` tree, and any entry that is not a regular file or a
 * directory. It must only ever run on the listing, never as a substitute for the
 * sha verification or ahead of it.
 *
 * Two complementary checks run on two listings of the same archive:
 *
 * - Names ({@link checkTarEntries}, from `tar -tzf`): reject absolute paths, any
 *   `..` segment, and any entry not rooted under `package/`.
 * - Types ({@link checkTarEntryTypes}, from `tar -tvf`): reject any entry whose
 *   tar mode-string leading character is not `-` (regular file) or `d`
 *   (directory). This rejects symlinks (`l`), hardlinks (`h`), block/char
 *   devices (`b`/`c`), fifos (`p`), and sockets (`s`). A name-only check misses
 *   these: `package/link -> /outside` passes the name check, then a later
 *   `package/link/file` entry writes outside the extraction dir on extraction.
 *
 * The mode-string leading character is the one stable signal across both tar
 * flavors this runs on (macOS bsdtar and Linux GNU tar): both print the symbolic
 * mode as the first column of a verbose line. The shell side (install.sh) mirrors
 * the same name and type rejections.
 */

/** Outcome of validating a tarball entry listing. */
type TarEntryCheck = { ok: true } | { ok: false; entry: string; reason: string }

/**
 * Validate the names of an npm-style release tarball.
 *
 * `entries` is the raw `tar -tzf` output split into lines (blank lines and
 * surrounding whitespace are tolerated). Returns the first offending entry, or
 * `{ ok: true }` when every entry is a safe member of `package/`.
 */
function checkTarEntries(entries: readonly string[]): TarEntryCheck {
  let sawPackageEntry = false

  for (const raw of entries) {
    const entry = raw.trim()

    if (entry.length === 0) continue

    if (entry.startsWith('/')) {
      return {
        ok: false,
        entry,
        reason: 'absolute path',
      }
    }

    // Split on both separators so a `..` segment is caught regardless of how
    // the archive spelled it. A bare `..` or any `../`, `/../`, or `/..` is
    // traversal.
    const segments = entry.split(/[\\/]/)

    if (segments.includes('..')) {
      return {
        ok: false,
        entry,
        reason: 'path traversal segment (..)',
      }
    }

    if (
      entry !== 'package' &&
      entry !== 'package/' &&
      segments[0] !== 'package'
    ) {
      return {
        ok: false,
        entry,
        reason: 'entry is not under package/',
      }
    }

    sawPackageEntry = true
  }

  if (!sawPackageEntry) {
    return {
      ok: false,
      entry: '',
      reason: 'tarball listing contained no package/ entries',
    }
  }

  return { ok: true }
}

/**
 * Validate the entry TYPES of an npm-style release tarball from a verbose
 * listing.
 *
 * `verboseLines` is the raw `tar -tvf` output split into lines. Each non-blank
 * line begins (after optional leading whitespace) with the symbolic mode string,
 * whose first character is the entry type. Only `-` (regular file) and `d`
 * (directory) are accepted; every other type can escape the extraction dir or is
 * not something the published package ever contains. Returns the first offending
 * line, or `{ ok: true }` when every entry is a regular file or directory.
 */
function checkTarEntryTypes(verboseLines: readonly string[]): TarEntryCheck {
  for (const raw of verboseLines) {
    const line = raw.trim()

    if (line.length === 0) continue

    const typeChar = line[0]

    // bsdtar and GNU tar both lead a verbose line with the symbolic mode, so the
    // first character is the type bit. A line that does not start with a known
    // mode character is itself suspicious and rejected.
    if (typeChar === '-' || typeChar === 'd') continue

    const reason = describeTarType(typeChar)

    return { ok: false, entry: line, reason }
  }

  return { ok: true }
}

/** Human-readable reason for a rejected tar entry type. */
function describeTarType(typeChar: string | undefined): string {
  switch (typeChar) {
    case 'l':
      return 'symlink entry'
    case 'h':
      return 'hardlink entry'
    case 'b':
    case 'c':
      return 'device entry'
    case 'p':
      return 'fifo entry'
    case 's':
      return 'socket entry'
    default:
      return 'non-regular, non-directory entry'
  }
}

/**
 * Throw when a tarball's name listing OR its verbose type listing contains an
 * unsafe entry.
 *
 * `nameLines` is the raw `tar -tzf` output split into lines; `verboseLines` is
 * the raw `tar -tvf` output split into lines. The error names the offending
 * entry and why it was rejected. `makeError` lets a caller wrap the failure in
 * its own error type (e.g. a structured `UpdateError`); it defaults to a plain
 * `Error`.
 */
function assertSafeTarEntries(
  nameLines: readonly string[],
  verboseLines: readonly string[],
  makeError: (message: string) => Error = (message) => new Error(message),
): void {
  for (const check of [
    checkTarEntries(nameLines),
    checkTarEntryTypes(verboseLines),
  ]) {
    if (check.ok) continue
    const where = check.entry ? `: ${check.entry}` : ''

    throw makeError(
      `refusing to extract unsafe tarball entry (${check.reason})${where}`,
    )
  }
}

export {
  assertSafeTarEntries,
  checkTarEntries,
  checkTarEntryTypes,
  type TarEntryCheck,
}
