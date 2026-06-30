/**
 * Defense-in-depth validation of an npm-style release tarball's entry list.
 *
 * agentplan verifies a tarball's sha256 BEFORE extracting it, so a tampered
 * archive is already rejected at the trust boundary. This guard is a second
 * layer: it inspects the `tar -tzf` entry listing and refuses any path that
 * could escape the extraction directory or is not a plain member of the
 * published `package/` tree. It must only ever run on the listing, never as a
 * substitute for the sha verification or ahead of it.
 *
 * Rejects:
 * - absolute paths (a leading `/`)
 * - any `..` path segment (directory traversal)
 * - any entry not rooted under `package/`
 *
 * The npm `tar -tzf` listing is bytes only: it carries no type bits, so a
 * hardlink or device entry is not detectable here. The `package/`-rooted,
 * traversal-free invariant still contains where any such entry could land. The
 * shell side (install.sh) mirrors these same three textual checks.
 */

/** Outcome of validating a tarball entry listing. */
type TarEntryCheck = { ok: true } | { ok: false; entry: string; reason: string }

/**
 * Validate the entries of an npm-style release tarball.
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
 * Throw when a tarball entry listing contains an unsafe entry.
 *
 * `entries` is the raw `tar -tzf` output split into lines. The error names the
 * offending entry and why it was rejected. `makeError` lets a caller wrap the
 * failure in its own error type (e.g. a structured `UpdateError`); it defaults
 * to a plain `Error`.
 */
function assertSafeTarEntries(
  entries: readonly string[],
  makeError: (message: string) => Error = (message) => new Error(message),
): void {
  const check = checkTarEntries(entries)
  if (check.ok) return
  const where = check.entry ? `: ${check.entry}` : ''
  throw makeError(
    `refusing to extract unsafe tarball entry (${check.reason})${where}`,
  )
}

export { assertSafeTarEntries, checkTarEntries, type TarEntryCheck }
