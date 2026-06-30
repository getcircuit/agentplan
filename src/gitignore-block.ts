// The managed `.gitignore` block. Agentplan writes generated files into trees a
// repo normally tracks (`.github/` and `.acme-workspace/` are commonly
// un-ignored, so a harness file written under them is NOT covered by a blanket
// `/*`). A hand-maintained ignore line drifts the moment a harness adds a path.
// This block is computed from what the run actually owns, so the ignore set and
// the generated files can never fall out of sync.
//
// The block is bounded by stable markers and is the ONLY region this module
// touches; everything outside the markers is preserved BYTE-FOR-BYTE (the exact
// prefix and suffix, including a missing final newline and CRLF line endings).
// Writes go through writeIfChanged, so a settled tree never churns the mtime.
//
// Block detection is LINE-BASED and FAILS CLOSED. A marker counts only when a
// whole line equals the marker text (the marker string inside a user comment or
// a path line does not). The file is touched ONLY when it holds exactly one
// well-formed BEGIN..END pair. Any other marker shape (a lone BEGIN, a lone END,
// two blocks, a duplicate or stray BEGIN, END-before-BEGIN) is MALFORMED: the
// file is left untouched and the caller is told to repair it by hand. This is
// the safety property that matters most here. A `.gitignore` merge where two
// branches each added the block, or a reconcile that pairs a stray BEGIN with a
// freshly appended END, would otherwise let a substring match delete every user
// line caught between a stray marker and the real one.

import fs from 'node:fs'
import path from 'node:path'

import { customAgentsSurfaces } from './agents/index.ts'
import { writeIfChanged } from './write-atomic.ts'

const BEGIN_MARKER = '# BEGIN agentplan (managed - do not edit)'
const END_MARKER = '# END agentplan'

/**
 * The skills runtime root, root-relative. Every materialized skill package lives
 * under `<root>/<pkg>/...`, so the ~82 per-package entries collapse to this one
 * directory line. The trailing slash is added when the pattern is emitted.
 */
const SKILLS_RUNTIME_ROOT = '.agents/skills'

/** The directory a single skills-runtime collapse produces (the runtime parent). */
const SKILLS_COLLAPSED_DIR = '.agents'

/**
 * Every per-harness custom-agent directory, root-relative, derived from the
 * registry so a new harness's agent dir is covered with no parallel list. A
 * harness writes one file per canonical agent into its dir, so the per-file
 * entries collapse to the dir.
 */
function customAgentDirs(): string[] {
  return customAgentsSurfaces().map(({ surface }) => surface.dir)
}

/**
 * Whether `candidate` is `dir` itself or a path nested under it. Used to fold an
 * owned artifact onto the directory pattern that already covers it. Both inputs
 * are root-relative POSIX paths from the lock and the registry, so a plain
 * prefix test on segment boundaries is sufficient and stays platform-agnostic.
 */
function isUnderDir(candidate: string, dir: string): boolean {
  return candidate === dir || candidate.startsWith(`${dir}/`)
}

/**
 * Collapses one owned artifact path to the gitignore pattern that should cover
 * it: the skills runtime folds to the runtime parent dir, a custom-agent file
 * folds to its harness dir, and every other path (root bridges, MCP files,
 * skill bridge symlinks, the lock, the schema, AGENTS.md) stays as its own line.
 * Directory collapses gain a trailing slash so they match the directory and its
 * contents; verbatim file lines do not.
 */
function collapseOwnedPath(ownedPath: string, agentDirs: string[]): string {
  if (isUnderDir(ownedPath, SKILLS_RUNTIME_ROOT)) {
    return `${SKILLS_COLLAPSED_DIR}/`
  }

  for (const dir of agentDirs) {
    if (isUnderDir(ownedPath, dir)) {
      return `${dir}/`
    }
  }

  return ownedPath
}

/**
 * Root-anchors a collapsed pattern with a leading `/`. The owned paths are
 * root-relative and slashless at the top level (`AGENTS.md`, `.agents/`), and a
 * slashless gitignore pattern matches at ANY depth: an un-anchored `AGENTS.md`
 * would also ignore a nested `.acme-workspace/AGENTS.md`, and `.agents/` would
 * ignore every nested `.agents` dir. Anchoring pins each pattern to the repo
 * root, which is the only thing this block owns, and matches the workspace's
 * hand-maintained style (`/AGENTS.md`, `/.agents/`).
 */
function rootAnchor(pattern: string): string {
  return `/${pattern}`
}

/**
 * The sorted, de-duplicated, collapsed, root-anchored gitignore patterns for a
 * run. Input is the lock's owned artifact root-relative paths (the caller folds
 * in the always-written `AGENTS.md`, `agentplan.lock.json`, and
 * `agentplan.schema.json` before calling). The ~82 skill leaves collapse to
 * `/.agents/`, the per-harness custom-agent dirs collapse to their dir, and
 * everything else is a line of its own, yielding a stable ~20-30 entry set
 * rather than 80+. Every emitted entry is root-anchored so it ignores only the
 * repo-root path it owns, never a same-named path nested deeper.
 */
function computeManagedGitignoreEntries(ownedPaths: string[]): string[] {
  const agentDirs = customAgentDirs()
  const collapsed = new Set<string>()

  for (const ownedPath of ownedPaths) {
    collapsed.add(rootAnchor(collapseOwnedPath(ownedPath, agentDirs)))
  }

  return [...collapsed].sort()
}

/** The managed block text for a set of entries, marker-bounded, one entry per line. */
function renderBlock(entries: string[]): string {
  return [BEGIN_MARKER, ...entries, END_MARKER].join('\n')
}

/**
 * Whether a single line is the given marker. The split that produces `line`
 * already strips the `\n`; a trailing `\r` (a CRLF file read as text) is trimmed
 * here so a marker on a CRLF line still matches. Nothing else is trimmed: a
 * marker indented or embedded in other text is deliberately NOT a marker, so a
 * marker string sitting inside a user comment or a path line cannot be mistaken
 * for the managed block's boundary.
 */
function isMarkerLine(line: string, marker: string): boolean {
  return line.replace(/\r$/, '') === marker
}

/**
 * The result of scanning a `.gitignore` for the managed block. The file is only
 * ever rewritten on `present`; every other shape leaves it untouched.
 *
 *  - 'absent': no marker line at all. Reconcile appends a fresh block; strip is
 *    a no-op.
 *  - 'present': exactly one BEGIN line and one END line, BEGIN before END, and
 *    no other marker line anywhere. `prefix` is every byte up to and including
 *    the BEGIN line's terminator-preceding boundary, `suffix` is every byte from
 *    the END line's terminator onward; both are preserved verbatim, so reflowing
 *    the block never disturbs the user's surrounding bytes.
 *  - 'malformed': any other marker configuration (a lone BEGIN, a lone END, two
 *    blocks, a duplicate/stray BEGIN, an END before a BEGIN). The file is left
 *    untouched and the caller surfaces a repair-it-by-hand warning.
 */
type GitignoreBlockScan =
  | { state: 'absent' }
  | { state: 'present'; prefix: string; suffix: string }
  | { state: 'malformed' }

/**
 * Scans `content` for exactly one well-formed managed block, line by line, and
 * fails closed on anything ambiguous. Splitting on `\n` keeps each line's
 * content (a trailing `\r` rides along and is handled by isMarkerLine), and the
 * running character offset lets a `present` result carve `prefix`/`suffix` at
 * exact byte boundaries so everything outside the single block is preserved.
 */
function scanManagedBlock(content: string): GitignoreBlockScan {
  const lines = content.split('\n')
  let beginLineIndex = -1
  let endLineIndex = -1
  let beginCount = 0
  let endCount = 0
  // Byte offset of the first character of the line at each index, so prefix and
  // suffix can be sliced without rebuilding the surrounding text from `lines`
  // (which would lose the original terminators).
  const lineStartOffsets: number[] = []
  let offset = 0

  for (let index = 0; index < lines.length; index += 1) {
    lineStartOffsets.push(offset)
    const line = lines[index]

    if (isMarkerLine(line, BEGIN_MARKER)) {
      beginCount += 1
      if (beginLineIndex === -1) beginLineIndex = index
    } else if (isMarkerLine(line, END_MARKER)) {
      endCount += 1
      if (endLineIndex === -1) endLineIndex = index
    }

    // Advance past this line's content plus the `\n` that split consumed (every
    // line except the last had a `\n` after it in the original string).
    offset += line.length + 1
  }

  if (beginCount === 0 && endCount === 0) {
    return { state: 'absent' }
  }

  // Exactly one of each, in order, and nothing else: the only writable shape.
  const wellFormed =
    beginCount === 1 &&
    endCount === 1 &&
    beginLineIndex !== -1 &&
    endLineIndex !== -1 &&
    beginLineIndex < endLineIndex

  if (!wellFormed) {
    return { state: 'malformed' }
  }

  // The managed region is the whole BEGIN..END span INCLUDING the END line's own
  // terminating newline, so removing it never leaves that newline behind as a
  // stray blank line where the block used to be.
  //
  // prefix: every byte before the BEGIN line starts. This includes the newline
  // that terminated the line above BEGIN, so a blank line above the block is
  // preserved exactly.
  const prefix = content.slice(0, lineStartOffsets[beginLineIndex])
  // suffix: every byte strictly AFTER the END line's terminator. The END line
  // spans [endStart, endStart + endLineLength); when it is not the last line a
  // single `\n` follows (the `\r` of a CRLF pair already rode along as part of
  // the line content, so the terminator is exactly that one `\n`). The slice
  // skips that terminator. When END is the last line there is no terminator and
  // the suffix is empty, preserving a file that ended without a final newline.
  const endStart = lineStartOffsets[endLineIndex]
  const endLineLength = lines[endLineIndex].length
  const isLastLine = endLineIndex === lines.length - 1
  const terminatorLength = isLastLine ? 0 : 1
  const suffix = content.slice(endStart + endLineLength + terminatorLength)

  return { state: 'present', prefix, suffix }
}

/**
 * Joins the verbatim prefix and suffix around a freshly rendered block. The
 * prefix and suffix are sliced at exact line boundaries by the scanner, so the
 * only normalization here is keeping the block on its own lines: a single `\n`
 * is ensured between the prefix and the block and between the block and the
 * suffix, and nothing else about the surrounding bytes is altered.
 */
function spliceBlockIn(prefix: string, block: string, suffix: string): string {
  const head =
    prefix.length > 0 && !prefix.endsWith('\n') ? `${prefix}\n` : prefix

  const tail =
    suffix.length > 0 && !suffix.startsWith('\n') ? `\n${suffix}` : suffix

  return `${head}${block}${tail}`
}

/**
 * Appends a fresh block to a file that has no managed block yet. An empty file
 * becomes just the block. Non-empty existing content is separated from the block
 * by exactly one blank line for readability (matching the workspace's
 * hand-maintained `.gitignore` style), with the existing content kept verbatim
 * apart from the single newline needed to terminate its last line. This is the
 * one place a blank line is inserted; replacing an existing block preserves
 * whatever separation the user has, so re-reconciling never accumulates blanks.
 */
function appendBlock(existing: string, block: string): string {
  if (existing.length === 0) return block
  const terminated = existing.endsWith('\n') ? existing : `${existing}\n`

  return `${terminated}\n${block}`
}

/**
 * Joins the verbatim prefix and suffix after the block is removed. The scanner
 * folds the END line's own terminator into the removed region, so the prefix
 * already carries the trailing newline of the line above BEGIN and the suffix
 * begins with the first user byte after the block. A plain concatenation thus
 * reproduces the user's exact bytes minus the block (no stray blank line where
 * the block sat). When the block was at the very top (prefix empty), a single
 * leading newline left by the separator blank line below it is dropped so the
 * file does not begin with a stray blank line.
 */
function spliceBlockOut(prefix: string, suffix: string): string {
  if (prefix.length === 0) {
    return suffix.replace(/^\n/, '')
  }

  return `${prefix}${suffix}`
}

/**
 * Mirrors the original file's final-newline state onto a reconcile result whose
 * block landed at EOF. When the block is appended to (or replaces a block at) the
 * end of the file, the rendered block ends exactly at the END marker with no
 * trailing newline. A `.gitignore` that ended in a newline (the overwhelmingly
 * common case, and what every editor produces) should keep ending in one, so the
 * managed block does not strip the file's final newline and churn the diff;
 * conversely a file the user deliberately left without a final newline keeps that
 * property. A freshly created file (original empty) gets the conventional
 * trailing newline. This only ever touches the byte right after the END marker,
 * never the user's lines, and is idempotent: re-scanning a block followed by a
 * lone trailing newline yields an empty suffix, so the same newline is re-added.
 */
function matchTrailingNewline(result: string, original: string): string {
  // Only the at-EOF block needs this; a block with content after it already ends
  // in that content's bytes, which were preserved verbatim.
  if (result.endsWith('\n')) return result
  const originalEndedWithNewline = original === '' || original.endsWith('\n')

  return originalEndedWithNewline ? `${result}\n` : result
}

function gitignorePath(rootDir: string): string {
  return path.join(rootDir, '.gitignore')
}

function readGitignore(rootDir: string): string | null {
  try {
    return fs.readFileSync(gitignorePath(rootDir), 'utf8')
  } catch {
    return null
  }
}

/**
 * The outcome of a reconcile or strip, so the caller can surface the one case a
 * user must act on. 'reconciled'/'stripped' mean the block was written/removed;
 * 'unchanged' means there was nothing to do (no block to strip, or the file was
 * already byte-identical); 'malformed' means the markers were ambiguous and the
 * file was deliberately left untouched.
 */
type GitignoreWriteResult =
  | 'reconciled'
  | 'stripped'
  | 'unchanged'
  | 'malformed'

/**
 * Reconciles `<rootDir>/.gitignore` so the managed block holds exactly `entries`
 * (sorted, one per line), replacing an existing well-formed block and preserving
 * every byte outside it. An empty `entries` removes the block. Creates the file
 * with just the block when it is absent. FAILS CLOSED: when the existing markers
 * are malformed (a stray or duplicate marker, a lone marker, two blocks, or an
 * out-of-order pair) the file is NOT modified and 'malformed' is returned, so a
 * `.gitignore` whose markers a merge left ambiguous is never silently rewritten.
 * Idempotent on a well-formed file: writeIfChanged skips a byte-identical write.
 */
function reconcileManagedGitignore(
  rootDir: string,
  entries: string[],
): GitignoreWriteResult {
  if (entries.length === 0) {
    return stripManagedGitignore(rootDir)
  }

  const current = readGitignore(rootDir) ?? ''
  const scan = scanManagedBlock(current)

  if (scan.state === 'malformed') {
    return 'malformed'
  }

  const block = renderBlock(entries)
  const spliced =
    scan.state === 'present'
      ? // Replace the existing block in place, preserving the exact bytes around
        // it (including the user's chosen separation above and below).
        spliceBlockIn(scan.prefix, block, scan.suffix)
      : // Absent: append the block after the existing content.
        appendBlock(current, block)

  const next = matchTrailingNewline(spliced, current)

  writeIfChanged(gitignorePath(rootDir), next)

  return 'reconciled'
}

/**
 * Removes the managed block and its markers from `<rootDir>/.gitignore`,
 * preserving every other byte. A no-op when there is no block. FAILS CLOSED on
 * malformed markers exactly like reconcile: the file is left untouched and
 * 'malformed' is returned. If the file becomes empty after removal it is left in
 * place (emptied) rather than deleted: clean owns file lifecycle, and a user may
 * keep an empty `.gitignore` on purpose.
 */
function stripManagedGitignore(rootDir: string): GitignoreWriteResult {
  const current = readGitignore(rootDir)

  if (current === null) return 'unchanged'
  const scan = scanManagedBlock(current)

  if (scan.state === 'malformed') {
    return 'malformed'
  }

  if (scan.state === 'absent') {
    return 'unchanged'
  }

  const next = spliceBlockOut(scan.prefix, scan.suffix)

  writeIfChanged(gitignorePath(rootDir), next)

  return 'stripped'
}

/**
 * Whether `<rootDir>/.gitignore` currently carries a managed block, sharing the
 * one scanner so detection can never disagree with what reconcile/strip act on:
 * 'present' is a well-formed block, 'absent' is none, and 'malformed' is an
 * ambiguous marker shape the writers refuse to touch. Callers use this to report
 * an accurate state and to raise the same repair-it warning the writers raise.
 */
function scanGitignoreBlock(rootDir: string): GitignoreBlockScan['state'] {
  const current = readGitignore(rootDir)

  if (current === null) return 'absent'
  return scanManagedBlock(current).state
}

export {
  BEGIN_MARKER,
  END_MARKER,
  computeManagedGitignoreEntries,
  reconcileManagedGitignore,
  stripManagedGitignore,
  scanGitignoreBlock,
}
export type { GitignoreWriteResult }
